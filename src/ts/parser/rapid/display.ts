import type { Read } from './compiled'

export type WasmSource = string | URL | WebAssembly.Module | BufferSource
export type Job = { id: number, text: string, reads: Read[], wasm?: WasmSource }
export const NEEDS_LIVE_HOST = Symbol('needs live host')
type Reply = string | null | typeof NEEDS_LIVE_HOST
type Task = {
    job: Job
    resolve: (output: Reply) => void
    signal?: AbortSignal
    abort: () => void
}

// Only expensive, read-only display candidates merit a trip to a worker.
// Never transfer a conversation, application state, or an unused variable.
export function displayInputs(text: string, read: (kind: Read['kind'], key: string) => string | undefined) {
    if (text.length > 256 * 1024 || text.length < 256 ||
        !/\{\{(?:#each\b|arrayelement::|dictelement::)/.test(text) ||
        (text.length < 8192 && !text.includes('{{#each')) ||
        /\{\{(?:[^\w#/:?]|set|addvar|history|[a-z]*time|[a-z]*date|pick|random|roll|dice|risu|call|#func)/i.test(text)) return
    const reads: Read[] = []
    let units = text.length
    const seen = new Set<string>()
    const matches = text.matchAll(/\{\{(?:(getvar|getglobalvar)::([^{}:]{1,256})|(char|user|bot))\}\}/g)
    for (const [, op, field, name] of matches) {
        const kind = op === 'getvar' ? 'chat' : op ? 'global' : name === 'user' ? 'userName' : 'charName'
        const key = field ?? ''
        const id = kind + ':' + key
        if (seen.has(id)) continue
        if (seen.size >= 64) return
        seen.add(id)
        const value = read(kind, key)
        units += value?.length ?? 0
        if (units > 384 * 1024) return
        reads.push({ kind, key, value })
    }
    return reads
}

// One worker, one active request and a short bounded queue. Termination
// interrupts synchronous WASM even when it cannot process a cancel message.
export class DisplayWorker {
    private worker?: Worker
    private active?: Task
    private queue: Task[] = []
    private seq = 0
    private timeout?: ReturnType<typeof setTimeout>
    private retryAfter = 0

    constructor(private readonly wasm: WasmSource, private readonly idleMs = 30_000) {}

    run(text: string, reads: Read[], signal?: AbortSignal): Promise<Reply> | undefined {
        if (typeof Worker === 'undefined' || signal?.aborted || this.queue.length >= 4 || Date.now() < this.retryAfter) return
        return new Promise(resolve => {
            const task: Task = {
                job: { id: ++this.seq, text, reads }, signal, resolve,
                abort: () => {
                    if (this.active === task) {
                        this.stop()
                        this.finish(task, null)
                    } else {
                        this.queue = this.queue.filter(t => t !== task)
                        resolve(null)
                    }
                }
            }
            signal?.addEventListener('abort', task.abort, { once: true })
            this.queue.push(task)
            this.next()
        })
    }

    clear() {
        this.stop()
        const waiting = this.queue.splice(0)
        if (this.active) waiting.push(this.active)
        this.active = undefined
        for (const task of waiting) {
            task.signal?.removeEventListener('abort', task.abort)
            task.resolve(null)
        }
    }

    private stop() {
        clearTimeout(this.timeout)
        this.worker?.terminate()
        this.worker = undefined
    }

    private finish(task: Task, output: Reply) {
        if (task !== this.active) return
        task.signal?.removeEventListener('abort', task.abort)
        clearTimeout(this.timeout)
        this.active = undefined
        task.resolve(output)
        this.next()
    }

    private next() {
        if (this.active) return
        const task = this.queue.shift()
        if (!task) {
            if (this.worker) this.timeout = setTimeout(() => this.stop(), this.idleMs)
            return
        }
        this.active = task
        clearTimeout(this.timeout)
        const fail = () => {
            if (task !== this.active) return
            this.retryAfter = Date.now() + 30_000
            this.clear()
        }
        try {
            if (!this.worker) {
                this.worker = new Worker(new URL('./display.worker.ts', import.meta.url), { type: 'module' })
                // A relative asset URL is relative to the page, not the worker script.
                task.job.wasm = typeof this.wasm === 'string' ? new URL(this.wasm, document.baseURI).href
                    : this.wasm instanceof URL ? this.wasm.href : this.wasm
            }
            this.worker.onerror = fail
            this.worker.onmessageerror = fail
            this.worker.onmessage = ({ data }) => {
                if (data?.id !== task.job.id) return
                if (data.failed) return fail()
                if (data.output === null) return this.finish(task, NEEDS_LIVE_HOST)
                if (typeof data.output !== 'string') return fail()
                this.finish(task, data.output)
            }
            this.timeout = setTimeout(fail, 10_000)
            this.worker.postMessage(task.job)
        } catch {
            fail()
        }
    }
}
