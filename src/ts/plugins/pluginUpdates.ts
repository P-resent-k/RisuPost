import type { RisuPlugin } from './plugins.svelte'

type Target = Pick<RisuPlugin, 'name' | 'displayName' | 'versionOfPlugin' | 'updateURL' | 'script'>
export type PluginUpgrade = { target: Target, version: string }
export type UpdateProgress = { phase: 'checking' | 'confirming' | 'installing' | 'activating', done: number, total: number }
export type UpdateReport = {
    updated: string[]
    failed: { name: string, reason: string }[]
    skipped: string[]
    current: number
    cancelled: boolean
    deferred: boolean
    reloadFailed: string[]
}

const cache = new Map<string, { version: string, expires: number }>()
const checking = new Map<string, Promise<string>>()
const waiting: (() => void)[] = []
let checkingCount = 0
const MAX_CHECKS = 4

// Share the same limit between visible-row checks and the full list, even
// when opening a folder in the middle of an update.
async function limitedCheck<T>(read: () => Promise<T>): Promise<T> {
    if (checkingCount < MAX_CHECKS) checkingCount++
    else await new Promise<void>(resolve => waiting.push(resolve))
    try { return await read() }
    finally {
        const next = waiting.shift()
        if (next) next()
        else checkingCount--
    }
}

// The importer also accepts shorter dotted versions. Compare prereleases
// separately, so 1.2.3-beta is never offered over the installed 1.2.3.
const versionPattern = /^v?(\d+(?:\.\d+)*)(?:-([\da-z-]+(?:\.[\da-z-]+)*))?(?:\+[\da-z-]+(?:\.[\da-z-]+)*)?$/i
function numericOrder(a: string, b: string): -1 | 0 | 1 {
    a = a.replace(/^0+/, '')
    b = b.replace(/^0+/, '')
    if (a.length !== b.length) return a.length < b.length ? -1 : 1
    return a === b ? 0 : a < b ? -1 : 1
}

export function compareVersions(left: string, right: string): -1 | 0 | 1 {
    const l = versionPattern.exec(left)
    const r = versionPattern.exec(right)
    // Preserve the existing manual importer's treatment of custom labels.
    const parts = (value: string, match: RegExpExecArray | null) =>
        match ? match[1].split('.') : value.split('.').map(n => /^\d+$/.test(n) ? n : '0')
    const a = parts(left, l)
    const b = parts(right, r)
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
        const order = numericOrder(a[i] ?? '0', b[i] ?? '0')
        if (order) return order
    }
    if (l?.[2] === r?.[2]) return 0
    if (!l?.[2] || !r?.[2]) return l?.[2] ? -1 : 1
    const x = l[2].split('.')
    const y = r[2].split('.')
    for (let i = 0; i < Math.min(x.length, y.length); i++) {
        if (x[i] === y[i]) continue
        const xn = /^\d+$/.test(x[i])
        const yn = /^\d+$/.test(y[i])
        if (xn !== yn) return xn ? -1 : 1
        if (!xn) return x[i] < y[i] ? -1 : 1
        const order = numericOrder(x[i], y[i])
        if (order) return order
    }
    return x.length === y.length ? 0 : x.length < y.length ? -1 : 1
}

async function fetchPlugin(url: string, headerOnly: boolean) {
    if (new URL(url).protocol !== 'https:') throw Error('HTTPS required')
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), headerOnly ? 12_000 : 45_000)
    try {
        const response = await fetch(url, {
            headers: headerOnly ? { Range: 'bytes=0-511' } : {},
            signal: controller.signal, cache: 'no-cache', credentials: 'omit',
        })
        if (response.status !== 200 && !(headerOnly && response.status === 206)) throw Error('HTTP ' + response.status)
        if (response.url && new URL(response.url).protocol !== 'https:') throw Error('HTTPS required')
        if (!headerOnly || !response.body) return (await response.text()).replace(/^\uFEFF/, '')
        // Some servers ignore Range. Only retain the header and cancel the
        // stream before downloading a large script for an up-to-date plugin.
        const reader = response.body.getReader()
        const header = new Uint8Array(512)
        let length = 0
        try {
            while (length < header.length) {
                const { value, done } = await reader.read()
                if (done) break
                const part = value.subarray(0, header.length - length)
                header.set(part, length)
                length += part.length
            }
        } finally { void reader.cancel().catch(() => {}) }
        return new TextDecoder().decode(header.subarray(0, length))
    } finally { clearTimeout(timeout) }
}

function latestVersion(url: string, refresh: boolean): Promise<string> {
    const running = checking.get(url)
    if (running) return running
    const cached = cache.get(url)
    if (!refresh && cached && cached.expires > Date.now()) return Promise.resolve(cached.version)
    const result = limitedCheck(async () => {
        const header = await fetchPlugin(url, true)
        const version = header.match(/^\/\/@version[ \t]+([^\s]+)/m)?.[1]
        if (!version || !versionPattern.test(version)) throw Error('Invalid //@version')
        if (cache.size >= 256) cache.delete(cache.keys().next().value)
        cache.set(url, { version, expires: Date.now() + 60_000 })
        return version
    }).finally(() => checking.delete(url))
    checking.set(url, result)
    return result
}

async function check(target: Target, refresh: boolean) {
    if (!target.updateURL) return
    if (target.versionOfPlugin && !versionPattern.test(target.versionOfPlugin)) throw Error('Invalid installed //@version')
    const version = await latestVersion(target.updateURL, refresh)
    if (compareVersions(version, target.versionOfPlugin || '0') > 0) return { version, updateURL: target.updateURL }
}

export function checkPluginUpdate(plugin: Target) {
    return check(plugin, false).catch(() => undefined)
}

type UpdateActions = {
    confirm: (updates: PluginUpgrade[]) => Promise<boolean>
    progress: (progress: UpdateProgress) => void
    prepare: (upgrade: PluginUpgrade, code: string) => Promise<RisuPlugin | undefined>
    commit: (target: Target, candidate: RisuPlugin) => boolean
    activate: (report: UpdateReport) => Promise<void>
}

function detail(e: unknown) { return e instanceof Error ? e.message : String(e) }

export async function runPluginUpdates(installed: readonly RisuPlugin[], actions: UpdateActions): Promise<UpdateReport> {
    const report: UpdateReport = { updated: [], failed: [], skipped: [], current: 0, cancelled: false, deferred: false, reloadFailed: [] }
    // Snapshot source fields only. Fetch the current settings and position
    // at commit, because toggles and folder moves can happen while awaiting.
    const targets: Target[] = installed.filter(p => p.updateURL).map(({ name, displayName, script, versionOfPlugin, updateURL }) =>
        ({ name, displayName, script, versionOfPlugin, updateURL }))
    const total = targets.length
    let done = 0
    actions.progress({ phase: 'checking', done, total })
    const checked = await Promise.all(targets.map(async target => {
        try {
            const info = await check(target, true)
            if (info) return { target, version: info.version }
            report.current++
        } catch (e) {
            report.failed.push({ name: target.name, reason: detail(e) })
        } finally { actions.progress({ phase: 'checking', done: ++done, total }) }
    }))
    const upgrades = checked.filter((value): value is PluginUpgrade => !!value)
    if (!upgrades.length) return report
    actions.progress({ phase: 'confirming', done: 0, total: upgrades.length })
    if (!await actions.confirm(upgrades)) {
        report.cancelled = true
        return report
    }
    // One importer at a time. Plugin safety prompts share a single dialog.
    const prepared: [Target, RisuPlugin][] = []
    done = 0
    for (const upgrade of upgrades) {
        const { target, version } = upgrade
        actions.progress({ phase: 'installing', done: ++done, total: upgrades.length })
        try {
            const code = await fetchPlugin(target.updateURL, false)
            if (!code.trim()) throw Error('Empty plugin')
            const candidate = await actions.prepare(upgrade, code)
            if (!candidate) { report.skipped.push(target.name); continue }
            if (candidate.name !== target.name || candidate.versionOfPlugin !== version) {
                cache.delete(target.updateURL)
                throw Error('Plugin name or version changed after confirmation')
            }
            prepared.push([target, candidate])
        } catch (e) { report.failed.push({ name: target.name, reason: detail(e) }) }
    }
    // No awaits between the final source checks and replacing the entries.
    for (const [target, plugin] of prepared) {
        try {
            if (actions.commit(target, plugin)) report.updated.push(target.name)
            else report.skipped.push(target.name)
        } catch (e) { report.failed.push({ name: target.name, reason: detail(e) }) }
    }
    if (report.updated.length) {
        actions.progress({ phase: 'activating', done: report.updated.length, total: report.updated.length })
        await actions.activate(report)
    }
    return report
}

// Argument declarations are 'int' | 'string' | string[] (option lists written
// by plugin managers); two option lists are the same type when they list the
// same options in the same order.
function sameArgType(a: unknown, b: unknown): boolean {
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => v === b[i])
    return a === b
}

export function keepPluginSettings(old: RisuPlugin, next: RisuPlugin, preserveEnabled: boolean) {
    next.folderId = old.folderId
    next.nodeOnlyFullStorageAccess = old.nodeOnlyFullStorageAccess
    if (preserveEnabled) next.enabled = !!old.enabled
    for (const key of Object.keys(next.arguments)) {
        if (sameArgType(old.arguments?.[key], next.arguments[key]) && old.realArg && key in old.realArg) {
            next.realArg[key] = old.realArg[key]
        }
    }
}

export function commitPluginUpdate(plugins: RisuPlugin[], target: Target, candidate: RisuPlugin): boolean {
    const i = plugins.findIndex(p => p.name === target.name)
    const old = plugins[i]
    if (!old || old.script !== target.script || old.updateURL !== target.updateURL || old.versionOfPlugin !== target.versionOfPlugin
        || candidate.name !== old.name || !candidate.versionOfPlugin || compareVersions(candidate.versionOfPlugin, old.versionOfPlugin || '0') <= 0
        || plugins.some((p, n) => n !== i && p.name === old.name)) return false
    keepPluginSettings(old, candidate, true)
    plugins[i] = candidate
    return true
}
