import type { SyncProgress, SyncStatus } from './deviceSyncStatus.svelte'

export const syncActivity = $state({ open: false, manual: false })
export function showSyncActivity() { syncActivity.open = true }

// Only carry the open/closed choice through the automatic reload after an
// incoming change. Names and activity are never copied into browser storage.
export function syncReloadTarget(screen: 'home' | 'sync') {
    return syncActivity.open ? screen + '-details' : screen
}

export function restoreSyncTarget(saved: string | null) {
    if (saved === 'sync-details' || saved === 'home-details') showSyncActivity()
    return saved === 'sync' || saved === 'sync-details' ? 'sync' : 'home'
}

export type TransferGroup = { kind: string, count: number, remove: boolean }
export type TransferItem = {
    kind: string, name?: string, cha?: string, chat?: string, messages?: number, bytes?: number, remove?: boolean
}
export type TransferBatch = {
    id: number
    peerId: string
    direction: 'send' | 'receive'
    state: 'fetching' | 'working' | 'applied' | 'provided' | 'interrupted' | 'skipped' | 'partial'
    count: number
    at: number
    written?: number
    bytes: number
    groups: TransferGroup[]
    items: TransferItem[]
}
const stepNames = ['compare', 'transfer', 'apply', 'files', 'fileList', 'fileCheck', 'resuming', 'verifying', 'retrying'] as const
export type TransferStep = { phase: typeof stepNames[number], at: number, peerId: string, total: number, files: number }
export type TransferOverview = {
    inventory?: { at: number, files: number, bytes: number }
    steps?: TransferStep[]
    progress?: SyncProgress | null
}
export type TransferFeed = TransferOverview & { version: number, batches: TransferBatch[] }
// A successful read with no active batch is different from a failed read.
export type ActivitySample = {
    progress: SyncProgress | null
    active?: Pick<TransferBatch, 'peerId' | 'direction'>
}

export function activeBatch(batch: TransferBatch) {
    return batch.state === 'working' || batch.state === 'fetching'
}

export function knownDevices(status: SyncStatus | null) {
    const names = new Map<string, string>()
    for (const entry of [...(status?.inbound ?? []), ...(status?.peers ?? [])]) {
        if (entry.name || !names.has(entry.id)) names.set(entry.id, entry.name ?? '')
    }
    return names
}

type Read = (signal: AbortSignal) => Promise<{ ok: boolean, status: number, data: TransferFeed }>
export type TransferError = 'offline' | 'unsupported' | null

const states = new Set<TransferBatch['state']>(['working', 'fetching', 'applied', 'provided', 'interrupted', 'skipped', 'partial'])
const count = (n: number) => Number.isSafeInteger(n) && n >= 0
const timestamp = (n: number) => count(n) && n <= 8.64e15
// Supplemental fields are optional on old hosts. A broken sample must
// never hide an otherwise valid activity log or enter the active-session API.
function overview(data: TransferFeed): TransferOverview {
    const { inventory: inv, steps, progress: p } = data
    const meter = (v: { done: number, total: number }) => v && count(v.done) && count(v.total)
    return {
        inventory: inv && timestamp(inv.at) && count(inv.files) && count(inv.bytes) ? inv : undefined,
        steps: Array.isArray(steps) ? steps.slice(0, 12).filter(s => s && timestamp(s.at) && typeof s.peerId === 'string'
            && stepNames.includes(s.phase) && count(s.total) && count(s.files)) : [],
        progress: p && typeof p.peerId === 'string' && ['compare', 'transfer', 'apply', 'files'].includes(p.phase)
            && meter(p) && count(p.percent) && p.percent <= 100 && (!p.batch || meter(p.batch)) && (!p.files || meter(p.files))
            && (!p.direction || p.direction === 'send' || p.direction === 'receive') ? p : null,
    }
}
function validFeed(data: TransferFeed) {
    if (!data || !count(data.version) || !Array.isArray(data.batches) || data.batches.length > 24) return false
    const ids = new Set<number>()
    for (const b of data.batches) {
        if (!b || !count(b.id) || ids.has(b.id) || typeof b.peerId !== 'string'
            || !['send', 'receive'].includes(b.direction) || !states.has(b.state)
            || !count(b.at) || b.at > 8.64e15 || !count(b.bytes) || !count(b.count)
            || (b.written != null && !count(b.written)) || !Array.isArray(b.groups) || !Array.isArray(b.items)
            || b.items.length > 16 || b.groups.some(g => !g || typeof g.kind !== 'string' || !count(g.count))
            || b.items.some(i => !i || typeof i.kind !== 'string' || (i.name != null && typeof i.name !== 'string')
                || (i.messages != null && !count(i.messages)) || (i.bytes != null && !count(i.bytes)))) return false
        ids.add(b.id)
    }
    return true
}

// The dialog owns this reader. The normal status watch only carries a revision
// counter. During a long transfer there is at most one detail request at a time.
export function createActivityReader(read: Read, show: (batches: TransferBatch[] | null, error: TransferError) => void,
    observe?: (snapshot: TransferOverview) => void) {
    let closed = false
    let pending = false
    let scheduledChange = false
    let unsupported = false
    let controller: AbortController | undefined
    let timer: ReturnType<typeof setTimeout>
    let version = -1
    let previous = new Map<number, TransferBatch>()
    const schedule = (ms: number) => {
        clearTimeout(timer)
        if (!closed && !unsupported && document.visibilityState !== 'hidden') timer = setTimeout(refresh, ms)
    }
    async function refresh() {
        clearTimeout(timer)
        scheduledChange = false
        if (closed || unsupported || document.visibilityState === 'hidden') return
        if (controller) { pending = true; return }
        pending = false
        const current = controller = new AbortController()
        const { signal } = current
        const timeout = setTimeout(() => current.abort(), 8_000)
        let delay = 4_000
        try {
            const cancelled = new Promise<never>((_, reject) => {
                signal.addEventListener('abort', () => reject(Error('cancelled')), { once: true })
            })
            const result = await Promise.race([read(signal), cancelled])
            if (closed || current !== controller || signal.aborted) return
            if (result.status === 404) {
                unsupported = true
                show([], 'unsupported')
                return
            }
            if ([400, 401, 403, 423].includes(result.status)) {
                // A locked or replaced session must not keep showing the old names.
                // The native server also returns 400 for an expired or missing token.
                version = -1
                previous.clear()
                show([], 'offline')
                return
            }
            const data = result.data
            if (!result.ok || !validFeed(data)) throw Error('Invalid sync activity')
            if (observe) observe(overview(data))
            // A restarted server can reuse the same counter for a new set
            // of transfers. Check the records too before skipping a render.
            const rows = data.batches.map(b => {
                const old = previous.get(b.id)
                return old && old.at === b.at && old.peerId === b.peerId && old.state === b.state
                    && old.direction === b.direction && old.written === b.written ? old : b
            })
            if (version === data.version && rows.length === previous.size && rows.every(b => previous.get(b.id) === b)) {
                show(null, null)
            } else {
                previous = new Map(rows.map(b => [b.id, b]))
                show(rows, null)
            }
            version = data.version
            delay = data.progress || data.batches.some(activeBatch) ? 1_500 : 15_000
        } catch {
            if (!closed && current === controller) show(null, 'offline')
        } finally {
            clearTimeout(timeout)
            if (current === controller) {
                controller = undefined
                scheduledChange = pending
                schedule(pending ? 150 : delay)
            }
        }
    }
    function stop() {
        clearTimeout(timer)
        scheduledChange = false
        const old = controller
        controller = undefined
        old?.abort()
    }
    function visibility() {
        if (document.visibilityState === 'hidden') stop()
        else void refresh()
    }
    document.addEventListener('visibilitychange', visibility)
    void refresh()
    return {
        changed() {
            if (closed || unsupported || document.visibilityState === 'hidden') return
            if (controller) pending = true
            else if (!scheduledChange) {
                // Do not postpone the first refresh indefinitely during bursts.
                scheduledChange = true
                schedule(100)
            }
        },
        retry: refresh,
        close() {
            closed = true
            previous.clear()
            document.removeEventListener('visibilitychange', visibility)
            stop()
        },
    }
}
