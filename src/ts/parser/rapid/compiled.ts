// RapidCBS 2.0. Only split expressions with known dependencies and bounded
// expansion. Dynamic control flow stays in one WASM call with one budget.
import type { RCBSHost } from '@panpka/rapidcbs'
import type { RapidCbsRenderArgs } from '../rapidCbs'
import { WeightedCache } from '../../weightedCache'
import { isLiteralMediaTag } from '../cbsSyntax'
import { DisplayWorker, displayInputs, NEEDS_LIVE_HOST, type WasmSource } from './display'

type Args = RapidCbsRenderArgs
type Host = RCBSHost<Args>
export type Binding = 'charName' | 'userName' | 'chat' | 'global'
export type Read = { kind: Binding, key: string, value: string | undefined }
export type Snapshot = { reads: Read[], output: string }
type Field = { kind: Binding, key: string }
type Part = { tag: string, field: number, operation: 'read' | 'evaluate' | 'each' }
type Program = {
    fields: Field[]
    nodes: (string | Part)[]
    references: number[]
    lists: number[]
    bytes: number
}
type Cached = Snapshot & { flags: number, values?: string[], bytes: number }
const MAX_SOURCE = 128 * 1024
const MAX_FIELDS = 128
const MAX_OUTPUT = 256 * 1024

// Deliberately exact. More exotic aliases and nested tags go through WASM.
// An escaped parameter or a second separator in a name is not a literal key.
const leaf = /^\{\{(char|user|bot|getvar::([^:{}#]+)|getglobalvar::([^:{}#]+))\}\}$/
const lookup = /^\{\{(?:arrayelement|dictelement|arraylength)::(\{\{getvar::[^:{}#]+\}\})(?:::[^:{}#]*)?\}\}$/
const constantMath = /^\{\{(?:calc::|\?) *[0-9 +*/%().^-]{1,256}\}\}$/
const condition = /^\{\{#(when::|if )\{\{equal::(\{\{getvar::[^:{}#]+\}\})::[^:{}#]*\}\}\}\}$/
const each = /^\{\{#each(?:::keep)? (\{\{getvar::[^:{}#]+\}\}) as (\w+)\}\}$/
const builtinPrototype = new Set(Object.getOwnPropertyNames(Object.prototype))

function fieldOf(source: string): Field | null {
    const m = leaf.exec(source)
    if (!m) return null
    if (m[2]) return { kind: 'chat', key: m[2] }
    if (m[3]) {
        // The compat ABI has special behaviour for inherited properties.
        if (builtinPrototype.has(m[3])) return null
        return { kind: 'global', key: m[3] }
    }
    return { kind: m[1] === 'user' ? 'userName' : 'charName', key: '' }
}

function compile(source: string): Program | null {
    if (/<(?:user|char|bot)>/i.test(source)) return null
    const nodes: Program['nodes'] = []
    const fields: Field[] = [], references: number[] = [], lists: number[] = []
    const ids = new Map<string, number>()
    // Consume '{{' first. The second brace in '{{#each' is not a legacy opener.
    const edges = /\{\{|\}\}|\{#|#\}/g
    let depth = 0, start = 0, offset = 0, calls = 0
    let edge: RegExpExecArray | null
    while ((edge = edges.exec(source))) {
        if (edge[0] === '{{') {
            if (depth++ === 0) start = edge.index
            if (depth > 3) return null
            continue
        }
        if (edge[0] !== '}}' || --depth < 0) return null
        if (depth > 0) continue
        let end = edges.lastIndex
        let tag = source.slice(start, end)
        if (isLiteralMediaTag(tag)) continue
        let input = fieldOf(tag)
        let operation: Part['operation'] = 'read'
        let weight = 1
        if (!input) {
            // Large sweeps must share one Rust collection index and budget.
            if (++calls > 8) return null
            operation = 'evaluate'
            const nested = lookup.exec(tag)
            const branch = condition.exec(tag)
            const loop = each.exec(tag)
            if (nested) input = fieldOf(nested[1])
            else if (branch || loop) {
                // Execute the complete block, including whitespace handling,
                // in the engine. A literal arm or slot cannot mutate a sibling.
                const close = loop ? '{{/each}}' : branch![1] === 'if ' ? '{{/if}}' : '{{/when}}'
                const at = source.indexOf(close, end)
                if (at < 0) return null
                const body = source.slice(end, at)
                const marker = loop ? '{{slot::' + loop[2] + '}}' : '{{:else}}'
                if (/[{}]/.test(body.replaceAll(marker, '')) || (loop && body.includes('#'))) return null
                input = fieldOf(loop ? loop[1] : branch![2])
                if (loop) {
                    operation = 'each'
                    weight = body.length + 2
                }
                end = edges.lastIndex = at + close.length
                tag = source.slice(start, end)
            } else if (!constantMath.test(tag)) return null
        }
        let index = -1
        if (input) {
            if (input.key.length > 256) return null
            const id = input.kind + ':' + input.key
            index = ids.get(id) ?? fields.length
            if (index === fields.length) {
                if (index >= MAX_FIELDS) return null
                ids.set(id, index)
                fields.push(input)
                references.push(0)
            }
            references[index] += weight
            if (operation === 'each') lists.push(index)
        }
        if (start > offset) nodes.push(source.slice(offset, start))
        nodes.push({ tag, field: index, operation })
        if (nodes.length > 2048) return null
        offset = end
    }
    if (depth !== 0) return null
    if (offset < source.length) nodes.push(source.slice(offset))
    return { fields, references, lists, nodes, bytes: nodes.length * 64 + fields.length * 80 + source.length * 2 }
}

export function readField(host: Host, args: Args, { kind, key }: Field): string | undefined {
    const value = kind === 'chat' ? host.getChatVar(key, args) :
        kind === 'global' ? host.getGlobalVar(key, args) : host.getText(kind, args)
    return typeof value === 'string' ? value : undefined
}

export function stillMatches(host: Host, args: Args, previous: Read[]) {
    return previous.every(r => readField(host, args, r) === r.value)
}

// Observe the actual dependency path of nested names, conditions, loops and
// local functions. Any other callback (writes, time, RNG, history, ...)
// disqualifies this rendering. New callbacks are non-cacheable by default.
export function observingHost(host: Host): Host {
    const observed = { ...host }
    for (const method of Object.keys(host) as (keyof Host)[]) {
        const fn = host[method] as (...params: unknown[]) => unknown
        Object.assign(observed, {
            [method](...params: unknown[]) {
                const a = params[params.length - 1] as Args
                const out = fn(...params)
                if (a?._reads) {
                    const key = params[0] as string
                    const kind: Binding | null = method === 'getChatVar' ? 'chat' :
                        method === 'getGlobalVar' ? 'global' :
                        method === 'getText' && (key === 'userName' || key === 'charName') ? key : null
                    if (kind && a._reads.length < MAX_FIELDS && key.length <= 256) {
                        a._reads.push({ kind, key: method === 'getText' ? '' : key, value: typeof out === 'string' ? out : undefined })
                    } else {
                        a._reads = undefined
                    }
                }
                return out
            }
        })
    }
    return observed
}

type Render = (text: string, args: Args) => string
export function createRuntime(host: Host, lowSpec: boolean, wasmSource: WasmSource) {
    const capacity = lowSpec ? 512 : 2048
    const programs = new WeightedCache<Program | null>(capacity * 1024, capacity, p => p?.bytes ?? 8)
    const results = new WeightedCache<Cached>(capacity * 1024, capacity, v => v.bytes)
    const display = new DisplayWorker(wasmSource, lowSpec ? 5_000 : 30_000)
    const mainOnly = new WeightedCache<number>(128 * 1024, 32, () => 8)
    // One weak owner per generation. Reopening A after a visit to B must
    // also retire A's original in-flight jobs, even for the same chat object.
    let owner = new WeakSet<object>()
    const stats = { compiles: 0, fullHits: 0, updatedParts: 0, reusedParts: 0, wasmCalls: 0, historyLengths: 0, workerRenders: 0 }
    function clear() {
        display.clear()
        mainOnly.clear()
        owner = new WeakSet()
        programs.clear()
        results.clear()
    }
    function remember(text: string, flags: number, { reads, output }: Snapshot, values?: string[]) {
        if (output.length > MAX_OUTPUT || reads.length > MAX_FIELDS) return
        const bytes = reads.reduce((n, r) => n + 64 + 2 * (r.key.length + (r.value?.length ?? 0)), 2 * output.length)
            + (values?.reduce((n, v) => n + 16 + v.length * 2, 0) ?? 0)
        results.set(text, { reads, output, flags, values, bytes })
    }
    function setScope(scope: object | undefined) {
        if (!scope || !owner.has(scope)) {
            results.clear()
            owner = new WeakSet()
            if (scope) owner.add(scope)
        }
    }
    function render(text: string, args: Args, scope: object | undefined, wasm: Render): string {
        setScope(scope)
        // A custom execution budget always belongs to a single WASM call.
        if (!scope || text.length > MAX_SOURCE || args.budget) {
            stats.wasmCalls++
            return wasm(text, args)
        }
        const flags = Number(!!args.runVar) | Number(!!args.rmVar) << 1 |
            Number(!!args.tokenizeAccurate) << 2 | Number(!!args.visualize) << 3
        const last = results.get(text)
        const old = last?.flags === flags ? last : undefined
        let plan = programs.get(text)
        if (plan === undefined) {
            stats.compiles++
            plan = compile(text)
            programs.set(text, plan)
        }
        if (!plan) {
            if (old && stillMatches(host, args, old.reads)) {
                stats.fullHits++
                return old.output
            }
            args._reads = []
            stats.wasmCalls++
            const output = wasm(text, args)
            if (args._reads) remember(text, flags, { reads: args._reads, output })
            args._reads = undefined
            return output
        }
        if (plan.nodes.length === 1 && typeof plan.nodes[0] === 'string') return text
        // Only the tags above are split. Charge a conservative upper bound
        // on total work before doing so, leaving room for JSON normalization.
        // Keep the prior records immutable. A repeat usually changes zero or
        // one field, so allocate records only for changed dependencies. The
        // record identity also tells each node if it needs to be evaluated.
        const previous = old?.values ? old.reads : undefined
        let reads = previous ?? new Array<Read>(plan.fields.length)
        let units = text.length
        for (let i = 0; i < plan.fields.length; i++) {
            const f = plan.fields[i]
            const value = readField(host, args, f)
            units += (value?.length ?? 4) * plan.references[i]
            if (previous && previous[i].value === value) continue
            if (reads === previous) reads = previous.slice()
            reads[i] = { kind: f.kind, key: f.key, value }
        }
        if (old && reads === previous) {
            stats.fullHits++
            return old.output
        }
        // #each substitutes item text back into the source. An escaped brace
        // or a replacement pattern can introduce CBS, including a write.
        if (units > 512 * 1024 || plan.lists.some(i => {
            const value = reads[i].value
            return !value?.startsWith('[') || !value.endsWith(']') || /[{}#$\\]/.test(value)
        })) {
            stats.wasmCalls++
            return wasm(text, args)
        }
        const values = plan.nodes.map((node, i) => {
            if (typeof node === 'string') return node
            if (old?.values && (node.field < 0 || old.reads[node.field] === reads[node.field])) {
                stats.reusedParts++
                return old.values[i]
            }
            stats.updatedParts++
            if (node.operation !== 'read') {
                stats.wasmCalls++
                return wasm(node.tag, args)
            }
            const { value, kind } = reads[node.field]
            return value ?? (kind === 'chat' || kind === 'global' ? 'null' : node.tag)
        })
        const output = values.join('')
        remember(text, flags, { reads, output }, values)
        return output
    }
    function renderDisplay(text: string, args: Args, scope: object, signal?: AbortSignal) {
        if (typeof Worker === 'undefined' || signal?.aborted) return
        const retry = mainOnly.get(text)
        if (retry && Date.now() < retry) return
        setScope(scope)
        const prior = results.get(text)
        if (prior?.flags === 0 && stillMatches(host, args, prior.reads)) {
            // A large worker result may be bigger than the compiler's limit.
            // Let the normal parser consume smaller compiled plans in place.
            if (text.length <= MAX_SOURCE) return
            stats.fullHits++
            return Promise.resolve({ output: prior.output, reads: prior.reads })
        }
        const reads = displayInputs(text, (kind, key) => readField(host, args, { kind, key }))
        if (!reads) return
        const task = display.run(text, reads, signal)
        if (!task) return
        const generation = owner
        return task.then(output => {
            if (signal?.aborted || owner !== generation || output === null) return null
            if (output === NEEDS_LIVE_HOST) {
                mainOnly.set(text, Date.now() + 30_000)
                return null
            }
            stats.workerRenders++
            return { output, reads }
        })
    }
    return { render, clear, stats, renderDisplay, remember }
}
