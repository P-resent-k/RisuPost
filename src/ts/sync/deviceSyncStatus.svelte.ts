import { standaloneWeb } from '../web/standalone'
import { webHostInfo, webSession } from '../web/personal.svelte'
// One shared reader of /api/sync/status for the whole page: the sidebar icon,
// the device sync settings page and the "changes arrived" handling in
// globalApi all read from here instead of polling on their own.
import { dataEpoch } from './dataEpoch'
import { forageStorage } from "../globalApi.svelte"

// Where a device's screens are (automatic sync): ready = every screen on the
// home or sync screen, busy = one is elsewhere (a chat...), none = no screen open.
export type ScreenState = 'ready' | 'busy' | 'none'

export type SyncPeer = {
    id: string, name: string, url: string, urls?: string[],
    // Paused is an explicit stop. A resting screen still exchanges data.
    // standby: automatic sync waits for a checkpoint on one of the devices.
    state: 'idle' | 'offline' | 'error' | 'paused' | 'waiting' | 'standby',
    reconnecting?: boolean,
    resting?: boolean,
    retryAttempt?: number,
    retryAt?: number,
    stoppedAt?: SyncProgress,
    pendingFirstSync?: 'adopt-remote' | 'adopt-local' | 'merge-local' | 'merge-remote' | null,
    screens?: { here: ScreenState, there: ScreenState },
    lastSyncAt?: number, lastError?: string | null,
    lastReport?: { conflictCount: number, diverged: number, pulled?: number, rowsPulled?: number, skipped?: string[] },
}

export type SyncStatus = {
    deviceId?: string,
    activeDevice?: { id: string, counter: number, from?: string } | null,
    activationPending?: boolean,
    eventRevision?: number,
    handoffReady?: boolean,
    draftTransfer?: number,
    incomingDraft?: import('./handoffDraft').DraftNotice,
    canSync?: boolean,
    activeScreen?: string | null,
    name: string,
    syncing?: boolean,
    offlineHalted?: boolean,
    peers: SyncPeer[],
    // Newer servers only; absent fields hide the features that need them.
    dataEpoch?: number,
    // Other devices' "what I had open" rows, kept apart from the database
    // (a change to them alone reloads nothing), and a count of their changes.
    devices?: Record<string, { chaId?: string, chatId?: string, at?: number, name?: string } | null>,
    devicesEpoch?: number,
    undo?: { available: boolean, at: number | null },
    passwordSet?: boolean,
    progress?: SyncProgress | null,
    transferActive?: boolean,
    transferRevision?: number,
    latestTransfer?: Omit<import('./transferActivity.svelte').TransferBatch, 'items'>,
    // Devices that paired with this one and sync from their side.
    inboundDevices?: number,
    inbound?: { id: string, name: string, pairedAt?: number, lastSeenAt: number | null, recent?: boolean, paused?: boolean, resting?: boolean,
        // That device waits for both devices' screens (from this side: here, there).
        standby?: { here: ScreenState, there: ScreenState } | null }[],
    // Ask before applying (server/node/sync/decide.cjs) and resting.
    ask?: boolean,
    // auto (0.6.0 default) or ask; absent on older servers (read ask).
    mode?: 'auto' | 'ask',
    relay?: boolean,
    screen?: ScreenState,
    paused?: { at: number } | null,
    otherScreens?: number,
    questions?: SyncQuestion[],
}

export type SyncQuestionSide = { at: number | null, deleted: boolean, messages?: number, last?: string }
export type SyncQuestionItem = {
    id: string, kind: string, name: string, parent?: string,
    local: SyncQuestionSide, remote: SyncQuestionSide,
    // Which sides the user may pick for this item; empty: decided by the rules.
    choices: ('local' | 'remote' | 'both')[],
}
export type SyncChoice = 'merge-local' | 'merge-remote' | 'merge-recent' | 'take-remote' | 'take-local' | 'later'
// Which device was used more recently, in this device's clock; winner null: cannot tell.
export type SyncRecent = { local: number | null, remote: number | null, offset: number, winner: 'local' | 'remote' | null, reason: 'missing' | 'close' | null }
export type SyncQuestion = {
    role: 'outgoing' | 'incoming', peerId: string, peerName: string, signature: string,
    counts: { local: number, remote: number, both: number },
    kinds: { local: Record<string, number>, remote: Record<string, number>, both: Record<string, number> },
    discard: { local: number, remote: number },
    conflicts: SyncQuestionItem[], conflictsTotal: number,
    createdAt?: number,
    recent?: SyncRecent,
    snoozed: boolean, answered: SyncChoice | null, peerPaused: boolean,
}

export type SyncProgress = {
    peerId: string,
    phase: 'files' | 'compare' | 'transfer' | 'apply',
    done: number, total: number, percent: number,
    unit?: 'bytes' | 'items',
    direction?: 'send' | 'receive',
    // done/total are cumulative source bytes. Each HTTP segment has its
    // own wire byte count in batch, including protocol overhead.
    segmented?: boolean,
    segmentState?: 'retrying' | 'resuming' | 'verifying',
    batch?: { done: number, total: number },
    files?: { done: number, total: number },
}

// paused: this server's sync is paused. A resting UI does not pause it.
export type SyncSummary = 'none' | 'synced' | 'syncing' | 'offline' | 'problem' | 'paused' | 'question' | 'standby'
    | 'linked' | 'listening' | 'peerPaused'

/** Fired on window when a sync changed this device's data after this page loaded. */
export { SYNC_DATA_ARRIVED_EVENT } from './dataEpoch'

export { webSession }
const POLL_MS = 10_000
const IDLE_POLL_MS = 60_000
const QUESTION_POLL_MS = 3_000
const RECOVERY_MS = [350, 1_200, 3_000, 6_000]

// A server response is an immutable snapshot. Deep Svelte proxies on every
// device, question and history record used to invalidate the entire sidebar.
class DeviceSyncState {
    status = $state.raw<SyncStatus | null>(null)
    unreachable = $state(false)
}
export const deviceSyncState = new DeviceSyncState()

const STATUS_TIMEOUT_MS = 12_000
const WATCH_TIMEOUT_MS = 28_000 // the server answers a quiet watch after 20s
let polling = false
let timer: ReturnType<typeof setTimeout> | undefined
let inFlight: { controller: AbortController, promise: Promise<SyncStatus | null>, dirty: boolean } | undefined
let lastStatusBody: string | undefined
let lastSuccess = 0
let missingStatus = 0
let readFailures = 0
const statusWaiters = new Set<() => void>()

function notifyStatusWaiters() {
    for (const resolve of Array.from(statusWaiters)) {
        statusWaiters.delete(resolve)
        resolve()
    }
}

/** Resolves as soon as a fresh `/api/sync/status` arrives, or after `timeoutMs`, or on abort. */
export function waitForSyncStatusUpdate(timeoutMs: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.resolve()
    return new Promise<void>((resolve) => {
        const done = () => {
            clearTimeout(t)
            statusWaiters.delete(done)
            signal?.removeEventListener('abort', done)
            resolve()
        }
        const t = setTimeout(done, timeoutMs)
        statusWaiters.add(done)
        signal?.addEventListener('abort', done, { once: true })
    })
}

export async function syncApi(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST', signal?: AbortSignal) {
    const buildHeaders = async (forceRefresh = false) => {
        const headers: Record<string, string> = { 'risu-auth': await forageStorage.createAuth(forceRefresh) }
        if (signal?.aborted) throw Error('Device request cancelled')
        // Lets the server count the screens using it (the status' otherScreens).
        try {
            const { NodeStorage } = await import('../storage/nodeStorage')
            headers['x-session-id'] = NodeStorage.currentSessionId()
        } catch { /* not counted */ }
        if (path === '/api/sync/status') {
            headers['x-risu-handoff-draft'] = '1'
            try {
                const rest = await import('./screenRest.svelte')
                if (!rest.isScreenResting() && !rest.screenRest.resting) {
                    headers['x-activation-screen'] = rest.getActivationScreenId()
                } else headers['x-risu-resting'] = '1'
            } catch { /* fallback to server default */ }
        }
        if (body !== undefined) headers['content-type'] = 'application/json'
        if (signal?.aborted) throw Error('Device request cancelled')
        return headers
    }
    const encodedBody = body === undefined ? undefined : JSON.stringify(body)
    let res = await fetch(path, { method, headers: await buildHeaders(false), signal, body: encodedBody })
    if ((res.status === 401 || res.status === 400) && !signal?.aborted) {
        const errBody = await res.clone().json().catch(() => null)
        if (['No auth header', 'Invalid Signature', 'Token Expired'].includes(errBody?.error)) {
            res = await fetch(path, { method, headers: await buildHeaders(true), signal, body: encodedBody })
        }
    }
    if (path === '/api/sync/status' && res.ok) {
        const raw = await res.text()
        const data = raw === lastStatusBody && deviceSyncState.status ? deviceSyncState.status : JSON.parse(raw)
        if (typeof data?.name !== 'string' || !Array.isArray(data.peers)
            || data.peers.some((peer: unknown) => !peer || typeof peer !== 'object')
            || (data.questions != null && !Array.isArray(data.questions))
            || (data.inbound != null && !Array.isArray(data.inbound))) throw Error('Invalid device status')
        return { ok: true, status: res.status, data, raw, host: webHostInfo(res.headers) }
    }
    const data = await res.json().catch(() => ({}))
    // A successful mutation invalidates a concurrent read. All waiters share
    // its single follow-up, including an activation waiting for a fresh ticket.
    if (res.ok && method !== 'GET' && inFlight && !signal?.aborted) inFlight.dirty = true
    return { ok: res.ok, status: res.status, data }
}

// Only for short control requests. Transfers and a manual sync may legitimately
// outlast this deadline. Include auth and body decoding, not just fetch.
export function syncApiWithDeadline(path: string, timeoutMs: number, body?: unknown, parent?: AbortSignal) {
    if (parent?.aborted) return Promise.reject(Error('Device request cancelled'))
    const controller = new AbortController()
    const abort = () => controller.abort()
    parent?.addEventListener('abort', abort, { once: true })
    const timerId = setTimeout(abort, timeoutMs)
    const ended = new Promise<never>((_, reject) => {
        controller.signal.addEventListener('abort', () => reject(Error('Device read cancelled')), { once: true })
    })
    return Promise.race([syncApi(path, body, undefined, controller.signal), ended]).finally(() => {
        clearTimeout(timerId)
        parent?.removeEventListener('abort', abort)
    })
}

export function refreshDeviceSync(options: { afterChange?: boolean, maxAgeMs?: number } = {}): Promise<SyncStatus | null> {
    if (standaloneWeb) return Promise.resolve(null)
    if (inFlight) {
        if (options.afterChange) inFlight.dirty = true
        return inFlight.promise
    }
    if (options.maxAgeMs && !options.afterChange && !deviceSyncState.unreachable && deviceSyncState.status
        && Date.now() - lastSuccess < options.maxAgeMs) return Promise.resolve(deviceSyncState.status)
    const current = { controller: new AbortController(), promise: Promise.resolve<SyncStatus | null>(null), dirty: false }
    inFlight = current
    const { signal } = current.controller
    current.promise = (async () => {
        while (!signal.aborted) {
            current.dirty = false
            try {
                const local = typeof location !== 'undefined' && ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)
                const result = await syncApiWithDeadline('/api/sync/status', local ? 4_000 : STATUS_TIMEOUT_MS, undefined, signal)
                if (signal.aborted) return null
                if (current.dirty) continue
                // A restarting server or gateway can briefly return 404.
                // Keep a slow probe for old servers instead of permanently
                // disabling sync until the WebView is manually reloaded.
                missingStatus = result.status === 404 ? missingStatus + 1 : 0
                if (missingStatus) stopWatch()
                if (!result.ok || !('raw' in result)) throw Error('Device server unavailable')
                const status = result.data as SyncStatus
                Object.assign(webSession, result.host)
                lastStatusBody = result.raw
                lastSuccess = Date.now()
                readFailures = 0
                deviceSyncState.status = status
                deviceSyncState.unreachable = false
                watchStatus(status)
                if (status.activeDevice && !status.activationPending) void import('./screenRest.svelte').then(m => {
                    if (!signal.aborted && deviceSyncState.status === status) m.followActivation(status)
                }).catch(console.error)
                dataEpoch.observe(status.dataEpoch)
                notifyStatusWaiters()
                return status
            } catch {
                if (signal.aborted) return null
                if (current.dirty) continue
                readFailures++
                deviceSyncState.unreachable = true
                return deviceSyncState.status
            }
        }
        return null
    })().finally(() => {
        if (inFlight === current) {
            inFlight = undefined
            schedulePoll()
        }
    })
    return current.promise
}
let watch: AbortController | undefined

function stopWatch() {
    watch?.abort()
    watch = undefined
}

function watchStatus(status: SyncStatus) {
    // Keep the event long-poll open even when `offlineHalted` is true: a single
    // parked HTTP wait costs zero CPU and lets manual/inbound/network resume
    // wake the UI immediately.
    if (!polling || document.visibilityState === 'hidden' || typeof status.eventRevision !== 'number'
        || (!status.activeDevice && !status.otherScreens && !connectedDeviceCount(status))) {
        stopWatch()
        return
    }
    if (watch) return
    const controller = watch = new AbortController()
    const signal = controller.signal
    void (async () => {
        let last = status.eventRevision
        let nextRead = 0
        while (!signal.aborted) {
            const start = performance.now()
            const res = await syncApiWithDeadline('/api/sync/events/' + last, WATCH_TIMEOUT_MS, undefined, signal)
            if (!res.ok || typeof res.data?.revision !== 'number' || signal.aborted) return
            if (last === res.data.revision) {
                if (performance.now() - start < 1_000) return
                continue
            }
            // The first wake is immediate. A commit, its receipt and the
            // end of a pass can then land in the same WebView frame. Give
            // them one read, without delaying explicit foreground reads.
            const remaining = nextRead - performance.now()
            if (remaining > 0) await waitForSyncStatusUpdate(remaining, signal)
            if (signal.aborted) return
            if (!deviceSyncState.unreachable && deviceSyncState.status?.eventRevision === res.data.revision) {
                last = res.data.revision
                continue
            }
            // An in-flight GET might predate this wake. Re-read after it
            // without consuming an unseen event.
            nextRead = performance.now() + 100
            const next = await refreshDeviceSync({ afterChange: true })
            if (typeof next?.eventRevision !== 'number' || deviceSyncState.unreachable) return
            last = next.eventRevision
        }
    })().catch(() => { /* normal during navigation or network changes */ })
        .finally(() => {
            if (watch === controller) {
                watch = undefined
                schedulePoll()
            }
        })
}

function schedulePoll() {
    clearTimeout(timer)
    if (!polling || document.visibilityState === 'hidden' || inFlight) return
    const st = deviceSyncState.status
    const unpaired = st && !st.activeDevice && !st.otherScreens && !connectedDeviceCount(st)
    const delay = missingStatus >= 2 && !lastSuccess ? IDLE_POLL_MS
        : deviceSyncState.unreachable ? RECOVERY_MS[readFailures - 1] ?? POLL_MS
        : st?.activationPending ? 750
        : openQuestions(st).length ? QUESTION_POLL_MS
        : st?.progress || st?.transferActive || st?.peers.some(p => p.reconnecting) ? (watch ? 2_000 : 750)
        : watch || unpaired ? IDLE_POLL_MS : POLL_MS
    // Quiet probes don't spin the UI. Recheck their result once when due,
    // even if a WebView is buffering the watch for the next full pass.
    const nextRetry = !deviceSyncState.unreachable && !st?.paused
        ? st?.peers.reduce((at, peer) => peer.retryAt > 0 ? Math.min(at, peer.retryAt) : at, Infinity)
        : undefined
    const next = Number.isFinite(nextRetry) ? Math.min(delay, Math.max(5_000, nextRetry - Date.now() + 1_000)) : delay
    timer = setTimeout(() => { void refreshDeviceSync() }, next)
}

const onVisibility = () => {
    if (document.visibilityState === 'visible') void refreshDeviceSync({ afterChange: true })
    else {
        clearTimeout(timer)
        stopWatch()
        // A suspended WebView can hold an old request for its full timeout.
        // Don't make the next foreground read join that suspended promise.
        inFlight?.controller.abort()
        inFlight = undefined
    }
}

/** Idempotent. Polling pauses while the page is hidden. */
export function startDeviceSyncPolling() {
    if (standaloneWeb || polling || typeof window === 'undefined') return
    polling = true
    void import('./continueElsewhere.svelte').then(m => { if (polling) m.startContinueTracking() }).catch(() => {})
    void import('./screenPresence.svelte').then(m => { if (polling) m.startScreenPresence() }).catch(() => {})
    document.addEventListener('visibilitychange', onVisibility)
    if (document.visibilityState !== 'hidden') void refreshDeviceSync()
}

export function stopDeviceSyncPolling() {
    polling = false
    clearTimeout(timer)
    stopWatch()
    inFlight?.controller.abort()
    inFlight = undefined
    lastSuccess = 0
    readFailures = 0
    missingStatus = 0
    lastStatusBody = undefined
    notifyStatusWaiters()
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
}
export const syncPrompt = $state<{ forced: string | null }>({ forced: null })

export function openSyncQuestion(signature?: string) {
    syncPrompt.forced = signature ?? openQuestions(deviceSyncState.status)[0]?.signature ?? null
}

/** Questions waiting for this device's answer (not answered here yet). */
export function openQuestions(status: SyncStatus | null): SyncQuestion[] {
    return (status?.questions ?? []).filter(question => !question.answered)
}

// A routine version probe shouldn't flash a progress bar on the home page.
export function showTransferProgress(status: SyncStatus | null) {
    return !!status && !status.paused && !!(status.progress || status.transferActive
        || status.peers.some(p => p.reconnecting || p.retryAt || p.stoppedAt || p.state === 'offline' && p.lastError))
}

// A recent authenticated request proves the reverse route works, not that
// both libraries agree. Prefer the server's clock, especially on the web.
export function receivedContact(device?: NonNullable<SyncStatus['inbound']>[number]) {
    if (!device || device.paused) return false
    if (typeof device.recent === 'boolean') return device.recent
    const age = Date.now() - (device.lastSeenAt ?? 0)
    return !!device.lastSeenAt && age >= 0 && age < 60_000
}

export function summarizeDeviceSync(status: SyncStatus | null, unreachable: boolean): SyncSummary {
    if (!status) return 'none'
    if (status.paused) return 'paused'
    if (!unreachable && openQuestions(status).length > 0) return 'question'
    if (!unreachable && (status.transferActive || status.progress)) return 'syncing'
    if (!unreachable && status.peers.some(p => p.reconnecting)) {
        return status.peers.every(peer => peer.state === 'offline' && status.inbound?.some(d => d.id === peer.id && receivedContact(d)))
            ? 'linked' : 'syncing'
    }
    if (status.peers.length === 0) {
        // A hub only answers; the devices that paired with it do the syncing.
        if (!status.inboundDevices && !status.inbound?.length) return 'none'
        if (unreachable) return 'offline'
        if (status.inbound?.length && status.inbound.every(device => device.paused)) return 'peerPaused'
        if (status.inbound?.some(device => device.standby)) return 'standby'
        return status.inbound?.some(receivedContact) ? 'linked' : 'listening'
    }
    if (unreachable) return 'offline'
    if (status.peers.every(peer => peer.state === 'paused')) return 'peerPaused'
    if (status.peers.every(peer => peer.state === 'offline' || peer.state === 'paused')) {
        return status.inbound?.some(receivedContact) ? 'linked' : 'offline'
    }
    if (status.peers.some(peer => peer.state === 'error' || peer.lastReport?.conflictCount || peer.lastReport?.diverged || peer.lastReport?.skipped?.length)) return 'problem'
    if (status.syncing) return 'syncing'
    if (status.peers.some(peer => peer.state === 'standby') || status.inbound?.some(device => device.standby)) return 'standby'
    if (status.peers.some(peer => peer.state === 'waiting' || peer.state === 'idle' && !peer.lastSyncAt)) return 'syncing'
    if (status.peers.some(peer => peer.state === 'offline' || peer.state === 'paused')) return 'problem'
    return 'synced'
}

/**
 * Why automatic sync waits, for the first device it waits on: the other
 * device (there) or a screen of this one (here) is busy or not open.
 */
export function standbyReason(status: SyncStatus | null, peerId?: string): { peerName: string, side: 'here' | 'there', why: 'busy' | 'none' | 'confirm' } | null {
    const peer = status?.peers.find(p => p.state === 'standby' && !p.reconnecting && (!peerId || p.id === peerId))
    const inbound = peer ? undefined : status?.inbound?.find(device => device.standby && (!peerId || device.id === peerId))
    if (!peer && !inbound) return null
    const peerName = peer ? (peer.name || peer.url) : (inbound!.name || inbound!.id)
    const screens = (peer ? peer.screens : inbound!.standby) ?? { here: 'ready', there: 'busy' }
    // Standby notices are sent only when something changes. A newer rest
    // report or checkpoint can arrive before the old notice is cleared.
    if (screens.there !== 'ready' && !(peer?.resting || inbound?.resting)) {
        return { peerName, side: 'there', why: screens.there === 'none' ? 'none' : 'busy' }
    }
    if (screens.here !== 'ready' && !status?.canSync) return { peerName, side: 'here', why: screens.here === 'none' ? 'none' : 'busy' }
    return { peerName, side: 'there', why: 'confirm' }
}

/** Devices this one syncs with, either direction, counted once. */
export function connectedDeviceCount(status: SyncStatus | null): number {
    if (!status) return 0
    if (!status.inbound) return status.peers.length + (status.inboundDevices ?? 0)
    const ids = new Set(status.peers.map(peer => peer.id))
    for (const device of status.inbound) ids.add(device.id)
    return ids.size
}

export function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`
    const units = ['KB', 'MB', 'GB', 'TB']
    let value = bytes / 1024
    let unit = 0
    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024
        unit++
    }
    return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`
}
