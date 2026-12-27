// A device is safe to merge when all visible screens have finished saving
// on home/sync, or every one explicitly confirmed a background checkpoint.
import { dataEpoch } from './dataEpoch'
import { setEditorCheck, type EntryResult } from './editorEntry'
import { restoreSyncTarget, syncReloadTarget } from './transferActivity.svelte'
import { toolsBusy } from '../postTools/activity'
import { postPanel } from '../postTools/panel'
import { screenRest, SCREEN_REST_EVENT, editingTurns, pendingAttachments } from './screenRest.svelte'
import { get } from "svelte/store"
import { safeSubscriber } from 'src/ts/safeSubscriber'
import {
    alertStore, chatEditorOverlay, hypaV3ModalOpen, loadedStore, loadingOverlayStore, popUpEditorStore,
    bookmarkListOpen, openCharacterManager, openMemoryPresetList, openModelPresetList, openModelProfileBrowser,
    openPersonaList, openPresetList, openThemePresetList, selectedCharID, settingsOpen, SettingsMenuIndex,
} from "../stores.svelte"
import { openSettings, SettingsRoute } from "../routing"
import { isAnyGenerating, preparingGenerations } from "../process/generationState"

export type ScreenKind = 'home' | 'sync' | 'other'

// While resting on home or sync, data from the other device can arrive at any
// moment; look more often so the screen catches up within seconds.
const RESTING_REPORT_MS = 2_000
const BUSY_REPORT_MS = 10_000
// A paired page must stay visible to the server through a prolonged
// disconnection. The server forgets reports after 25s, and uses 12s for
// the "is another screen live?" check. Offline peers need no extra probes.
const RECONNECT_REPORT_MS = 5_000
const QUIET_REPORT_MS = 30_000
const REPORT_TIMEOUT_MS = 5_000
const RELOAD_MARK = 'risu-sync-silent-reload'

const overlays = [openCharacterManager, openPresetList, openModelPresetList, openModelProfileBrowser,
    openPersonaList, openMemoryPresetList, openThemePresetList, bookmarkListOpen, hypaV3ModalOpen, postPanel, toolsBusy]

function isSyncSettings() {
    const page = get(SettingsMenuIndex)
    // The legacy phone shortcut opens the same ConnectionSettings component.
    return page === SettingsRoute.DeviceSync || page === 32
}

export function canYieldScreen() {
    return get(loadedStore) && !get(loadingOverlayStore).active && !get(isAnyGenerating) && !get(preparingGenerations).size
        && !get(editingTurns) && !get(pendingAttachments) && !popUpEditorStore.open && !chatEditorOverlay.count
        && get(alertStore).type === 'none' && !overlays.some(store => !!get<unknown>(store))
        && (!get(settingsOpen) || isSyncSettings())
}

/**
 * Home: no character open, settings closed, no list or manager over it,
 * no reply generating
 * (Classic home and New UI home alike; New UI's phone "characters" tab is
 * part of home). Sync: the device sync settings page, in either UI.
 */
export function currentScreen(): ScreenKind {
    // A reply generating counts as busy wherever the screen is (0.7.2: the
    // user can go home meanwhile): no sync exchange, no silent reload.
    if (screenRest.resting) return 'home'
    if (!canYieldScreen()) return 'other'
    if (get(settingsOpen)) return 'sync'
    if (get(selectedCharID) >= 0) return 'other'
    return 'home'
}

let started = false
let lastSent: string | null = null
let resumedAt = -Infinity
let timer: ReturnType<typeof setTimeout> | null = null
let checkpointPulse: ReturnType<typeof setTimeout> | null = null
let savedTimer: ReturnType<typeof setTimeout> | null = null
let savedRevision = 0
let announcedRevision = 0
let moveQueued = false

let lastAuthToken = ''
let lastSessionId = ''
let pendingNetworkOnline = false
let missingPresence = 0
const reports = new Set<AbortController>()
let syncStatusRef: { status: import('./deviceSyncStatus.svelte').SyncStatus | null } | null = null

let lastBootPageId: string | undefined
async function headers(signal: AbortSignal, forceRefresh = false): Promise<Record<string, string>> {
    const { forageStorage } = await import("../globalApi.svelte")
    const { NodeStorage } = await import("../storage/nodeStorage")
    const token = await forageStorage.createAuth(forceRefresh)
    const sid = NodeStorage.currentSessionId()
    if (!signal.aborted) {
        lastAuthToken = token
        lastSessionId = sid
        lastBootPageId = NodeStorage.bootPageId
    }
    return {
        'risu-auth': token,
        'x-session-id': sid,
        'x-risu-boot-id': NodeStorage.bootPageId,
        'content-type': 'application/json',
    }
}

let sequence = 0
let lastSerial = 0
let visibleReady = false

export function presenceSerial() {
    return lastSerial = Math.max(lastSerial + 1, Math.floor((performance.timeOrigin + performance.now()) * 1000))
}

async function report(screen: ScreenKind | 'hidden', flushed: boolean, resume = false, networkOnline = false) {
    // A stalled auth refresh, fetch or response body must not suppress the
    // next heartbeat. Some suspended WebViews ignore fetch cancellation.
    const controller = new AbortController()
    const { signal } = controller
    reports.add(controller)
    const deadline = setTimeout(() => controller.abort(), REPORT_TIMEOUT_MS)
    const aborted = new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
    try {
        await Promise.race([sendReport(screen, flushed, resume, networkOnline, signal), aborted])
    } finally {
        clearTimeout(deadline)
        reports.delete(controller)
    }
}

async function sendReport(screen: ScreenKind | 'hidden', flushed: boolean, resume: boolean, networkOnline: boolean, signal: AbortSignal) {
    // Include a page epoch so a previous document's late pagehide cannot
    // override the next page in the same tab (same writer session).
    const serial = presenceSerial()
    const resting = screenRest.resting && flushed
    const keepalive = screen === 'hidden'
    const sendOnline = networkOnline || pendingNetworkOnline
    const saved = savedRevision
    try {
        let auth: Record<string, string>
        if (keepalive && lastAuthToken && lastSessionId) {
            // Avoid awaiting during pagehide so the keepalive fetch dispatches synchronously.
            auth = {
                'risu-auth': lastAuthToken,
                'x-session-id': lastSessionId,
                ...(lastBootPageId ? { 'x-risu-boot-id': lastBootPageId } : {}),
                'content-type': 'application/json',
            }
        } else {
            auth = await headers(signal)
        }
        if (!started || signal.aborted || serial !== lastSerial) return
        const payload: Record<string, unknown> = { screen, serial, flushed, resume }
        // Older servers already accept home/hidden. A resting tab can
        // receive updates but is never a second writer or a busy editor.
        if (resting) payload.resting = true
        if (screen === 'other' && flushed) payload.sendOnly = true
        if (flushed && saved > announcedRevision) payload.saved = true
        if (sendOnline) payload.networkOnline = true
        const body = JSON.stringify(payload)
        let res = await fetch('/api/sync/presence', {
            method: 'POST', headers: auth, body, keepalive, signal,
        })
        if (signal.aborted) return
        if (!keepalive && (res.status === 401 || res.status === 400)) {
            const errBody = await res.clone().json().catch(() => null)
            if (['No auth header', 'Invalid Signature', 'Token Expired'].includes(errBody?.error)) {
                if (signal.aborted) return
                auth = await headers(signal, true)
                if (!started || signal.aborted || serial !== lastSerial) return
                res = await fetch('/api/sync/presence', {
                    method: 'POST', headers: auth, body, keepalive, signal,
                })
            }
        }
        if (signal.aborted) return
        // Missing routes can be transient on startup. A late response must
        // not disable the heartbeat after a newer report already succeeded.
        if (serial === lastSerial) missingPresence = res.status === 404 ? missingPresence + 1 : 0
        if (res.status === 404) return
        const data = await res.json().catch(() => null)
        if (signal.aborted) return
        if (res.ok && sendOnline && serial === lastSerial) pendingNetworkOnline = false
        if (res.ok && flushed && serial === lastSerial) announcedRevision = Math.max(saved, announcedRevision)
        if (started && res.ok && typeof data?.dataEpoch === 'number') {
            dataEpoch.observe(data.dataEpoch)
            const { deviceSyncState, refreshDeviceSync } = await import("./deviceSyncStatus.svelte")
            if (signal.aborted) return
            syncStatusRef = deviceSyncState
            // Data changed: the shared reader notices and fires the arrival event.
            // Only other devices' open-chat rows changed: the reader brings
            // them to the "continue from another device" card, no reload.
            const status = deviceSyncState.status
            const known = status?.dataEpoch
            const knownRows = status?.devicesEpoch
            // The long poll can be buffered by a WebView or gateway. Read
            // through the shared reader only if the heartbeat saw a change.
            const changed = typeof known !== 'number' || data.dataEpoch > known
                || (typeof knownRows === 'number' && typeof data.devicesEpoch === 'number' && data.devicesEpoch !== knownRows)
                || (typeof data.eventRevision === 'number' && data.eventRevision !== status?.eventRevision)
                || (typeof data.syncing === 'boolean' && data.syncing !== status?.syncing)
            if (!keepalive && (changed || sendOnline || resume || deviceSyncState.unreachable)) {
                void refreshDeviceSync({ maxAgeMs: changed || sendOnline ? 0 : 300 })
            }
        }
    } catch { /* the next report tries again */ }
}

let checkpoint: Promise<boolean> | null = null
export function checkpointScreen(): Promise<boolean> {
    if (screenRest.resting) return Promise.resolve(true)
    if (!canYieldScreen()) return Promise.resolve(false)
    if (checkpoint) return checkpoint
    checkpoint = (async () => {
        const [{ recordOpenChat }, { checkpointChatDraft, draftRevision }, { flushSaves, hasUnsavedChanges }] = await Promise.all([
            import('./continueElsewhere.svelte'), import('../storage/chatDraft'), import('../globalApi.svelte'),
        ])
        // A slow network write may outlast the composer snapshot. Before
        // yielding, make sure both the DB and draft still describe this turn.
        for (let i = 0; i < 4; i++) {
            const before = draftRevision()
            recordOpenChat()
            const [draft, saved] = await Promise.all([checkpointChatDraft(), flushSaves()])
            if (!draft || !saved || !canYieldScreen()) return false
            if (draftRevision() === before && !hasUnsavedChanges()) return true
            if (draftRevision() === before && await flushSaves() && canYieldScreen() && draftRevision() === before && !hasUnsavedChanges()) return true
        }
        return false
    })().catch(() => false).finally(() => { checkpoint = null })
    return checkpoint
}

export function canSendSavedChat(unsaved: boolean) {
    return !unsaved && !screenRest.resting && !get(settingsOpen) && get(selectedCharID) >= 0 && canYieldScreen()
}

/** Unlike automatic receipt while resting, an explicit settings command
 * must still be on a writable, settled screen when the save completes. */
export async function checkpointSyncSettings() {
    return !screenRest.resting && currentScreen() === 'sync' && await checkpointScreen()
        && !screenRest.resting && currentScreen() === 'sync'
}

async function publish(screen: ScreenKind | 'hidden', resume = false, networkOnline = false) {
    const run = ++sequence
    if (checkpointPulse) clearTimeout(checkpointPulse)
    checkpointPulse = null
    if (screen === 'hidden') resumedAt = -Infinity
    else if (resume) resumedAt = performance.now()
    lastSent = screen
    if (screen === 'other') {
        visibleReady = false
        // Remain busy for all writes, reloads and handoff receipts. Only a
        // fully saved chat may offer its persisted data to a ready receiver.
        let source = false
        if (canSendSavedChat(false)) {
            const { hasUnsavedChanges } = await import('../globalApi.svelte')
            if (!started || run !== sequence) return
            source = canSendSavedChat(hasUnsavedChanges())
        }
        await report(screen, source, resume, networkOnline)
        return
    }
    const hidden = screen === 'hidden'
    if (!hidden && visibleReady && !resume && !networkOnline && !pendingNetworkOnline) {
        const { hasUnsavedChanges } = await import('../globalApi.svelte')
        if (!started || run !== sequence) return
        if (!hasUnsavedChanges()) {
            return report(screen, true)
        }
    }
    visibleReady = false
    if (hidden) {
        if (!screenRest.resting) void report('hidden', false)
    } else if (!screenRest.resting) {
        // Boot, a large save or a pending draft can outlast the server's
        // presence TTL. Keep the screen busy without starting another save
        // or giving another tab permission to commit over this one.
        const saving = () => {
            if (!started || run !== sequence) return
            void report('other', false)
            checkpointPulse = setTimeout(saving, BUSY_REPORT_MS)
        }
        checkpointPulse = setTimeout(saving, 1_500)
    }
    const safe = await checkpointScreen()
    if (!started || run !== sequence) return
    if (checkpointPulse) clearTimeout(checkpointPulse)
    checkpointPulse = null
    if (hidden) {
        if (safe) await report('hidden', true)
        return
    }
    visibleReady = safe
    const reportedScreen = safe ? screen : 'other'
    lastSent = reportedScreen
    await report(reportedScreen, safe, resume, networkOnline)
}

function noPartners() {
    const st = syncStatusRef?.status ?? null
    return st !== null && !st.activeDevice && !st.otherScreens
        && (st.peers?.length ?? 0) === 0 && (st.inboundDevices ?? 0) === 0 && (st.inbound?.length ?? 0) === 0
}

// Use the local server only. A peer can win the race between a Home click
// and the next long-poll notification. Enter "other" only if the displayed
// view is still current. Otherwise let the existing home-update path run.
function prepareEditor(): Promise<EntryResult> | null {
    if (!started || !visibleReady || !syncStatusRef?.status || noPartners()
        || screenRest.resting || document.hidden || currentScreen() !== 'home') return null
    const epoch = dataEpoch.displayedEpoch
    if (epoch == null) return null
    return enterEditor(epoch)
}

async function enterEditor(epoch: number): Promise<EntryResult> {
    const serial = presenceSerial()
    try {
        const { syncApiWithDeadline } = await import('./deviceSyncStatus.svelte')
        const result = await syncApiWithDeadline('/api/sync/presence', 1200, {
            screen: 'other', serial, flushed: false, editEpoch: epoch,
        })
        if (!started || screenRest.resting || document.hidden || currentScreen() !== 'home') return 'stop'
        if (result.ok && typeof result.data?.dataEpoch === 'number') {
            dataEpoch.observe(result.data.dataEpoch)
            if (result.data.dataEpoch !== epoch || serial !== lastSerial || result.data.editReady === false) return 'retry'
            // The usual onMove will still announce a saved, send-only chat.
            visibleReady = false
        }
    } catch { /* a local timeout never grants permission, each write still checks the session */ }
    return 'open'
}

// A long conversation may never return home. Announce successful saves on
// the trailing edge instead of waiting for the 30s background scan. Never
// flush for a keystroke or start a transfer in the generation loop.
function onSaved() {
    if (!started || noPartners() || screenRest.resting) return
    savedRevision++
    if (savedTimer) clearTimeout(savedTimer)
    savedTimer = setTimeout(() => {
        savedTimer = null
        if (!started || savedRevision <= announcedRevision || document.visibilityState === 'hidden'
            || screenRest.resting || !canYieldScreen()) return
        void publish(currentScreen())
    }, 250)
}

function schedule() {
    if (timer) clearTimeout(timer)
    if (!started || document.visibilityState === 'hidden') return
    const screen = currentScreen()
    const st = syncStatusRef?.status ?? null
    const haltedQuiet = Boolean(st?.offlineHalted && !st.otherScreens && !st.syncing)
    const delay = (missingPresence >= 2 && !syncStatusRef) || noPartners() ? QUIET_REPORT_MS
        : haltedQuiet ? RECONNECT_REPORT_MS
        : screen === 'other' ? BUSY_REPORT_MS : RESTING_REPORT_MS
    timer = setTimeout(() => {
        timer = null
        if (document.visibilityState === 'hidden') return
        void publish(currentScreen()).finally(schedule)
    }, delay)
}

let couldYield = false
function queueMove() {
    if (moveQueued) return
    moveQueued = true
    queueMicrotask(() => {
        moveQueued = false
        onMove()
    })
}

function onMove() {
    if (!started) return
    // In a chat, finishing a generation or closing an editor can leave
    // currentScreen() at 'other'. Retry a pending handoff immediately.
    const wasSafe = couldYield
    couldYield = canYieldScreen()
    if (!wasSafe && couldYield && !screenRest.resting) {
        void import('./deviceSyncStatus.svelte').then(({ deviceSyncState, refreshDeviceSync }) => {
            if (started && deviceSyncState.status?.activeDevice) void refreshDeviceSync()
        })
    }
    if (document.visibilityState === 'hidden') {
        if (lastSent === 'hidden') void publish('hidden')
        return
    }
    const screen = currentScreen()
    if (screen === lastSent && !(screen === 'other' && wasSafe !== couldYield)) return
    void publish(screen)
    schedule()
}

const onVisibility = () => {
    if (document.visibilityState === 'hidden') {
        if (timer) clearTimeout(timer)
        timer = null
        void publish('hidden')
    } else onBack()
}
const onPageHide = () => { void publish('hidden') }
// Coming back (an Android WebView resumes its paused timers; focus or
// pageshow may come without a visibility change): report at once instead of
// waiting for the next scheduled report.
const onBack = (event?: Event) => {
    if (!started) return
    if (document.visibilityState === 'hidden') { if (screenRest.resting) void publish('hidden'); return }
    // Android commonly sends visibilitychange, focus and pageshow together.
    // A checkpoint entering rest must still supersede a pending busy report.
    const screen = currentScreen()
    if (event?.type !== SCREEN_REST_EVENT && screen === lastSent && performance.now() - resumedAt < 250) return
    void publish(screen, true)
    schedule()
}
const onOnline = () => {
    if (!started) return
    pendingNetworkOnline = true
    if (document.visibilityState === 'hidden') return
    void publish(currentScreen(), true, true)
    schedule()
}

// Wi-Fi roaming and switching to an overlay network need not emit "online".
// NetworkInformation also fires on routine RTT changes, so coalesce bursts
// and only wake a pairing that is waiting for a connection.
let connectionTimer: ReturnType<typeof setTimeout> | null = null
let lastConnectionWake = -Infinity
function onConnectionChange() {
    const status = syncStatusRef?.status
    if (!started || connectionTimer || !status || status.paused || performance.now() - lastConnectionWake < 10_000) return
    if (!status.offlineHalted && !status.peers.some(p => p.state === 'offline' || p.reconnecting)) return
    connectionTimer = setTimeout(() => {
        connectionTimer = null
        lastConnectionWake = performance.now()
        onOnline()
    }, 750)
}

const unsubscribers: (() => void)[] = []

/** Idempotent. Called once the app has loaded (deviceSyncStatus polling). */
export function startScreenPresence() {
    if (started || typeof window === 'undefined') return
    started = true
    setEditorCheck(prepareEditor)
    // A reload made to show data that arrived on the sync page reopens it.
    try {
        const target = sessionStorage.getItem(RELOAD_MARK)
        sessionStorage.removeItem(RELOAD_MARK)
        if (restoreSyncTarget(target) === 'sync') openSettings(SettingsRoute.DeviceSync)
    } catch { /* nothing to reopen */ }
    unsubscribers.push($effect.root(() => {
        $effect(() => {
            void popUpEditorStore.open
            void chatEditorOverlay.count
            queueMove()
        })
    }))
    for (const store of [settingsOpen, SettingsMenuIndex, selectedCharID, loadedStore, loadingOverlayStore, alertStore, editingTurns, pendingAttachments, isAnyGenerating, preparingGenerations, ...overlays]) {
        unsubscribers.push((store as { subscribe: (fn: () => void) => () => void }).subscribe(safeSubscriber('screen-presence', queueMove)))
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener(SCREEN_REST_EVENT, onBack)
    window.addEventListener('focus', onBack)
    window.addEventListener('pageshow', onBack)
    window.addEventListener('online', onOnline)
    const connection = (window.navigator as Navigator & { connection?: EventTarget })?.connection
    if (connection?.addEventListener) {
        connection.addEventListener('change', onConnectionChange)
        unsubscribers.push(() => connection.removeEventListener('change', onConnectionChange))
    }
    window.addEventListener('risu-db-saved', onSaved)
    couldYield = canYieldScreen()
    if (document.visibilityState !== 'hidden') void publish(currentScreen(), true)
    schedule()
}

/** After logout the session has already been revoked. Avoid sending
 * visibilitychange/pagehide beacons with the discarded credentials. */
export function stopScreenPresence() {
    started = false
    setEditorCheck()
    sequence++
    for (const report of reports) report.abort()
    reports.clear()
    lastAuthToken = lastSessionId = ''
    lastBootPageId = undefined
    syncStatusRef = null
    lastConnectionWake = -Infinity
    if (connectionTimer) clearTimeout(connectionTimer)
    connectionTimer = null
    visibleReady = false
    pendingNetworkOnline = false
    missingPresence = 0
    if (savedTimer) clearTimeout(savedTimer)
    savedTimer = null
    announcedRevision = savedRevision = 0
    lastSent = null
    resumedAt = -Infinity
    if (timer) clearTimeout(timer)
    timer = null
    if (checkpointPulse) clearTimeout(checkpointPulse)
    checkpointPulse = null
    for (const unsubscribe of unsubscribers.splice(0)) unsubscribe()
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('pagehide', onPageHide)
    window.removeEventListener(SCREEN_REST_EVENT, onBack)
    window.removeEventListener('focus', onBack)
    window.removeEventListener('pageshow', onBack)
    window.removeEventListener('online', onOnline)
    window.removeEventListener('risu-db-saved', onSaved)
}

/**
 * Where a silent reload may show newly arrived data: the home screen or the
 * sync page (nothing open there to lose). null elsewhere.
 */
export function restingScreen(): 'home' | 'sync' | null {
    const screen = currentScreen()
    return screen === 'other' ? null : screen
}

/** Before reloading to show arrived data: come back to the same screen. */
export function markSilentReload(screen: 'home' | 'sync') {
    try { sessionStorage.setItem(RELOAD_MARK, syncReloadTarget(screen)) } catch { /* the page opens on home */ }
}
