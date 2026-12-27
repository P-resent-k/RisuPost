// "Rest this screen": when another screen uses the same server (a phone
// connected to this PC, say), this one stops saving, hands back the write
// lock and never reloads or takes the lock back on its own. Automatic
// handoffs leave the conversation visible as a read-only snapshot.
// Kept for this tab (sessionStorage), so a reload stays resting; a newly
// opened tab is in use as usual.
//
// No static import of globalApi: globalApi reads isScreenResting().

import { writable } from 'svelte/store'
import { deviceRole } from './connectionMode'
import { dataEpoch } from './dataEpoch'
import type { SyncStatus } from './deviceSyncStatus.svelte'
import type { DraftOffer } from './handoffDraft'

const KEY = 'risu-screen-resting'
const READ_ONLY = 'risu-screen-read-only'
export const SCREEN_REST_EVENT = 'risu-screen-rest'
export const editingTurns = writable(0)
export const pendingAttachments = writable(0)

export function isScreenResting(): boolean {
    try { return sessionStorage.getItem(KEY) === '1' } catch { return false }
}

function readOnlySnapshot() {
    try { return isScreenResting() && sessionStorage.getItem(READ_ONLY) === '1' } catch { return false }
}

type Ticket = NonNullable<SyncStatus['activeDevice']>
type Destination = { deviceId: string, chaId: string, chatId: string }
type SwitchIssue = 'handoffOffline' | 'handoffWaiting' | 'handoffNewer' | 'handoffError' | 'handoffQuestion' | 'peerPaused'
export const screenRest = $state({
    resting: typeof window !== 'undefined' && isScreenResting(),
    readOnly: readOnlySnapshot(),
    optionsOpen: false,
    // Browsing an inactive copy never hands it a writer lock.
    browsing: false,
    draft: '' as '' | 'sending' | 'offered' | 'failed',
    switching: false, openingLocal: false, issue: null as SwitchIssue | null,
    ticket: null as Ticket | null, target: null as Destination | null,
})

let releasing: Promise<boolean> | undefined
let activationAbort: AbortController | null = null
let lastActivation = 0
let switchBarrier: Promise<void> | null = null

// A database arrival during a switch belongs to the ticket. On cancellation
// the save loop rechecks the arrival so the change cannot disappear.
export function pendingScreenSwitch() { return switchBarrier }

export function cancelActivation() {
    if (!screenRest.switching) return
    activationAbort?.abort()
    activationAbort = null
    screenRest.switching = false
    screenRest.openingLocal = false
    screenRest.ticket = null
    screenRest.target = null
    screenRest.issue = null
}

async function release(offer?: () => DraftOffer | undefined, automatic?: SyncStatus) {
    const [{ checkpointScreen, presenceSerial }, { forageStorage }, { NodeStorage }, { deviceSyncState }] = await Promise.all([
        import('./screenPresence.svelte'), import('../globalApi.svelte'), import('../storage/nodeStorage'), import('./deviceSyncStatus.svelte'),
    ])
    if (!await checkpointScreen()) return false
    if (automatic) {
        // A slow checkpoint may have outlived its activation. A newer
        // selection of this tab must not put it straight back to sleep.
        const latest = deviceSyncState.status
        if (screenRest.switching || deviceSyncState.unreachable || currentRole(latest) !== 'inactive'
            || latest?.activeDevice?.counter !== automatic.activeDevice?.counter
            || latest?.activeDevice?.id !== automatic.activeDevice?.id) return false
    }
    // Recheck the selected chat, recipient and exact text after the last write.
    const draft = offer?.()
    if (offer && !draft) return false
    screenRest.draft = draft ? 'sending' : ''
    screenRest.readOnly = !!automatic
    screenRest.optionsOpen = false
    try {
        sessionStorage.setItem(KEY, '1')
        if (automatic) sessionStorage.setItem(READ_ONLY, '1')
        else sessionStorage.removeItem(READ_ONLY)
    } catch { /* only until a reload */ }
    screenRest.resting = true
    const serial = presenceSerial()
    // Announce readiness after the optional offer has reached this server.
    if (!draft) window.dispatchEvent(new Event(SCREEN_REST_EVENT))
    try {
        const headers: Record<string, string> = { 'risu-auth': await forageStorage.createAuth(), 'x-session-id': NodeStorage.currentSessionId() }
        headers['x-risu-rest-serial'] = String(serial)
        if (draft) {
            headers['x-risu-handoff-draft'] = '1'
            headers['content-type'] = 'application/json'
        }
        const ctrl = new AbortController()
        const timeout = setTimeout(() => ctrl.abort(), 10_000)
        try {
            const res = await fetch('/api/session/release', {
                method: 'POST', headers, signal: ctrl.signal, body: draft ? JSON.stringify(draft) : undefined,
            })
            if (draft) screenRest.draft = res.ok && (await res.json()).offered ? 'offered' : 'failed'
        } finally {
            clearTimeout(timeout)
        }
    } catch {
        if (draft) screenRest.draft = 'failed'
    } finally {
        if (draft) window.dispatchEvent(new Event(SCREEN_REST_EVENT))
    }
    return true
}

export async function restThisScreen(quiet = false, offer?: () => DraftOffer | undefined, automatic?: SyncStatus) {
    if (screenRest.resting) return true
    if (offer && releasing) return false
    releasing ??= release(offer, automatic).catch(() => false).finally(() => { releasing = undefined })
    const ok = await releasing
    if (!ok && !quiet) {
        const [{ notifyWarning }, { language }] = await Promise.all([import('../alert'), import('../../lang')])
        notifyWarning(language.deviceSync.handoffUnsaved)
    }
    return ok
}

const screenId = (() => {
    const id = globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2)
    try {
        const key = 'risupost-activation-screen'
        const stored = sessionStorage.getItem(key)
        if (stored) return stored
        sessionStorage.setItem(key, id)
    } catch { /* unavailable */ }
    return id
})()

export function getActivationScreenId(): string {
    return screenId
}

export function currentRole(status: SyncStatus | null, unreachable = false) {
    return deviceRole(status, screenId, screenRest.resting, unreachable)
}

export function browseInactive() {
    if (!screenRest.resting || screenRest.switching) return
    screenRest.browsing = true
    screenRest.readOnly = false
    screenRest.optionsOpen = false
    screenRest.issue = null
    screenRest.ticket = null
    screenRest.target = null
}

export async function followActivation(status: SyncStatus) {
    if (!status.activeDevice || screenRest.switching || screenRest.resting) return
    if (currentRole(status) !== 'inactive') return
    // The next status wake retries after a generation, open editor or failed save.
    await restThisScreen(true, undefined, status)
}

export function switchResult(status: SyncStatus, ticket: Ticket, owner: string): SwitchIssue | 'ready' | 'pending' {
    if (status.activationPending || !status.activeDevice || status.activeDevice.counter < ticket.counter) return 'pending'
    if (status.activeDevice.id !== ticket.id || status.activeScreen !== owner || status.activeDevice.counter !== ticket.counter) return 'handoffNewer'
    if (status.questions?.some(q => !q.answered)) return 'handoffQuestion'
    if (status.canSync === false) return 'pending'
    if (!ticket.from || status.handoffReady === true) return 'ready'
    return 'pending'
}

async function openHere(status: SyncStatus | null, signal: AbortSignal) {
    const [{ forageStorage }, { suppressUnloadPrompt }, { rememberDestination, forgetDestination }] = await Promise.all([
        import('../globalApi.svelte'), import('../../preload'), import('./continueElsewhere.svelte'),
    ])
    if (signal.aborted) return
    if (!await forageStorage.claimWriterLock()) throw Error('Writer lock unavailable')
    if (signal.aborted) return
    // Resolve by stable ids against the newly loaded list, never by a
    // pre-merge array position. A deleted destination falls back to home.
    const dest = screenRest.target
    const source = status?.activeDevice?.from
    const last = source ? status.devices?.[source] : null
    if (!status) forgetDestination()
    else if (dest) rememberDestination(dest)
    else if (last?.chaId && last.chatId) rememberDestination({ chaId: last.chaId, chatId: last.chatId })
    try {
        sessionStorage.removeItem(KEY)
        sessionStorage.removeItem(READ_ONLY)
        sessionStorage.setItem('risu-sync-reload', '1')
    } catch { /* unavailable */ }
    suppressUnloadPrompt()
    location.reload()
}

async function keepLoadedHome(status: SyncStatus, ticket: Ticket, target: Destination, signal: AbortSignal) {
    if (!dataEpoch.isLoaded(status.dataEpoch) || status.incomingDraft) return false
    const [{ syncApiWithDeadline, deviceSyncState }, { openDestination }, { currentScreen }, { hasUnsavedChanges }] = await Promise.all([
        import('./deviceSyncStatus.svelte'), import('./continueElsewhere.svelte'), import('./screenPresence.svelte'), import('../globalApi.svelte'),
    ])
    const stillReady = () => {
        const latest = deviceSyncState.status
        return !signal.aborted && !screenRest.resting && !hasUnsavedChanges() && currentScreen() === 'home'
            && !!latest && !latest.incomingDraft && !deviceSyncState.unreachable && dataEpoch.isLoaded(latest.dataEpoch)
            && switchResult(latest, ticket, screenId) === 'ready'
    }
    if (!stillReady()) return false
    const result = await syncApiWithDeadline('/api/sync/continue', 8_000, {
        screen: screenId, counter: ticket.counter, dataEpoch: status.dataEpoch,
    }, signal).catch(() => null)
    return result?.ok && result.data.ok === true ? openDestination(target, stillReady) : false
}

/** A real transfer may spend minutes on a single file, then briefly report
 * no progress while confirming the receipt. Idle time, not total elapsed
 * time, controls the fallback. An unrelated, noisy peer cannot extend it. */
export function handoffWait(start: number) {
    let deadline = start + 12_000
    let lastApplied = -1
    let startedTransfer = false
    let extendedForRetry = false
    let awaitingReceipt = false
    // The same phase may return after every connection attempt. Only a new
    // high-water mark or an actual write counts as transfer progress.
    const progress = new Map<string, { done: number, bytes: number }>()
    return (status: SyncStatus, source: string | undefined, now: number) => {
        const peers = status.peers.filter(p => !source || p.id === source)
        const p = !source || status.progress?.peerId === source ? status.progress : null
        const batch = !source || status.latestTransfer?.peerId === source ? status.latestTransfer : null
        const retry = peers.some(p => p.reconnecting)
        const active = !!p || status.transferActive && (!!batch || !status.latestTransfer)
        let advanced = false
        if (p) {
            const key = p.phase + '/' + (p.direction ?? '')
            const previous = progress.get(key)
            const bytes = p.batch?.done ?? 0
            if (!previous || p.done > previous.done || (p.done === previous.done && bytes > previous.bytes)) {
                progress.set(key, { done: p.done, bytes })
                advanced = true
            }
        }
        if (batch && (batch.state === 'applied' || (batch.written ?? 0) > 0) && batch.id > lastApplied) {
            // The first snapshot may contain a batch from an earlier switch.
            if (startedTransfer || lastApplied >= 0) advanced = true
            lastApplied = batch.id
        }
        if (active && (!startedTransfer || advanced)) {
            startedTransfer = true
            extendedForRetry = false
            awaitingReceipt = true
            deadline = now + 120_000
        } else if (!active && retry && !extendedForRetry) {
            extendedForRetry = true
            awaitingReceipt = false
            deadline = now + 30_000
        } else if (!active && !retry && (awaitingReceipt || advanced)) {
            awaitingReceipt = false
            deadline = now + 12_000
        }
        if (status.syncing && !status.progress && !startedTransfer && now - start < 12_000) {
            deadline = Math.max(deadline, start + 24_000)
        }
        return now >= deadline
    }
}

export function openLocalCopy() {
    if (screenRest.openingLocal) return
    cancelActivation()
    return activateDevice(undefined, true)
}

/** Do not take the write lock or load a stale copy on an unanswered switch.
 * Retrying after a conflict keeps the same ticket and its completed work. */
export async function activateDevice(target?: Destination, localOnly = false) {
    if (screenRest.switching) return
    if (screenRest.browsing) {
        // While browsing an inactive copy, changes aren't persisted anyway;
        // only block if a blocking overlay or active generation is running so
        // the user can activate from any Settings page (e.g. ConnectionSettings).
        const [{ get }, { loadedStore, loadingOverlayStore }, { isAnyGenerating, preparingGenerations }, { alertConfirm, notifyWarning }, { language }] = await Promise.all([
            import('svelte/store'), import('../stores.svelte'), import('../process/generationState'), import('../alert'), import('../../lang'),
        ])
        const canLeavePreview = get(loadedStore) && !get(loadingOverlayStore).active
            && !get(isAnyGenerating) && !get(preparingGenerations).size
        if (!canLeavePreview) { notifyWarning(language.deviceSync.handoffUnsaved); return }
        if (!await alertConfirm(language.deviceSync.discardPreview) || screenRest.switching) return
        screenRest.browsing = false
    }
    screenRest.switching = true
    screenRest.openingLocal = localOnly
    screenRest.optionsOpen = false
    screenRest.issue = null
    screenRest.target = target ?? null
    const ctrl = activationAbort = new AbortController()
    let finishSwitch: () => void
    const barrier = switchBarrier = new Promise<void>(resolve => { finishSwitch = resolve })
    let opening = false
    let liveHome = false
    try {
        const { syncApiWithDeadline, refreshDeviceSync, deviceSyncState, waitForSyncStatusUpdate } = await import('./deviceSyncStatus.svelte')
        if (target && !localOnly && !screenRest.resting && !releasing && !screenRest.ticket && !deviceSyncState.status?.activationPending
            && dataEpoch.isLoaded(deviceSyncState.status?.dataEpoch) && currentRole(deviceSyncState.status) !== 'inactive') {
            const { currentScreen, checkpointScreen } = await import('./screenPresence.svelte')
            liveHome = currentScreen() === 'home' && await checkpointScreen() && currentScreen() === 'home'
        }
        if (ctrl.signal.aborted || (!liveHome && !await restThisScreen())) return
        if (ctrl.signal.aborted) return
        let ticket = screenRest.ticket
        if (!ticket || target || localOnly) {
            const result = await syncApiWithDeadline('/api/sync/pause', 12_000, {
                paused: false, activate: screenId, awaitSync: !localOnly, from: screenRest.target?.deviceId,
                serial: lastActivation = Math.max(lastActivation + 1, Math.floor((performance.timeOrigin + performance.now()) * 1000)),
                localOpen: localOnly,
                // Changing tabs on the very same server must not implicitly
                // restart an intentionally paused second database.
                keepPaused: !screenRest.target,
            }, ctrl.signal)
            if (ctrl.signal.aborted) return
            if (!result.ok) throw Error('Activation failed')
            ticket = result.data.activeDevice
            // No remote receipt, status poll, merge question or destination
            // lookup on an explicit local open. Keep the local writer fence.
            if (localOnly) {
                await openHere(null, ctrl.signal)
                opening = true
                return
            }
            if (!ticket?.id) throw Error('Activation not confirmed')
            screenRest.ticket = ticket
        }
        const timedOut = handoffWait(performance.now())
        let delay = 75
        let failedReads = 0
        while (!ctrl.signal.aborted) {
            // The first check must follow the activation. Later waits can
            // be woken by the shared reader itself. Reuse that fresh result.
            const status = await refreshDeviceSync({ maxAgeMs: delay > 75 ? 60 : 0 })
            if (ctrl.signal.aborted) return
            if (!status || deviceSyncState.unreachable) {
                if (++failedReads >= 4) throw Error('Device server unavailable')
                await waitForSyncStatusUpdate(250 * failedReads, ctrl.signal)
                continue
            }
            failedReads = 0
            const outcome = switchResult(status, ticket, screenId)
            if (outcome === 'ready') {
                if (liveHome && target && await keepLoadedHome(status, ticket, target, ctrl.signal)) {
                    screenRest.ticket = null
                    screenRest.target = null
                    return
                }
                if (ctrl.signal.aborted || (liveHome && !await restThisScreen()) || ctrl.signal.aborted) return
                await openHere(status, ctrl.signal)
                opening = true
                return
            }
            if (outcome !== 'pending') {
                screenRest.issue = outcome
                if (outcome === 'handoffNewer') {
                    screenRest.ticket = null
                    screenRest.target = null
                }
                return
            }
            if (timedOut(status, ticket.from, performance.now())) {
                const peer = status.peers.find(p => p.id === ticket.from)
                screenRest.issue = peer?.state === 'paused' || status.inbound?.some(p => p.id === ticket.from && p.paused)
                    ? 'peerPaused' : peer?.state === 'offline' ? 'handoffOffline' : 'handoffWaiting'
                // A retry should also reprobe a previously unreachable peer.
                screenRest.ticket = null
                screenRest.target = null
                return
            }
            await waitForSyncStatusUpdate(delay, ctrl.signal)
            delay = Math.min(Math.round(delay * 1.6), status.progress || status.transferActive ? 1_500 : 700)
        }
    } catch {
        if (!ctrl.signal.aborted) {
            screenRest.issue = 'handoffError'
            screenRest.ticket = null
            screenRest.target = null
        }
    } finally {
        if (liveHome && screenRest.issue && activationAbort === ctrl) await restThisScreen(true)
        if (switchBarrier === barrier) switchBarrier = null
        finishSwitch!()
        if (activationAbort === ctrl) {
            activationAbort = null
            if (!opening) {
                screenRest.switching = false
                screenRest.openingLocal = false
            }
        }
    }
}
