import { afterEach, describe, expect, test, vi } from 'vitest'
import { writable } from 'svelte/store'

const stores = {
    generating: writable(false),
    alertStore: writable({ type: 'none' }),
    chatEditorOverlay: { count: 0 },
    hypaV3ModalOpen: writable(false),
    loadedStore: writable(true),
    loadingOverlayStore: writable<{ active: boolean; text: string; onCancel: (() => void) | null }>({
        active: false,
        text: '',
        onCancel: null,
    }),
    popUpEditorStore: { open: false },
    bookmarkListOpen: writable(false),
    openCharacterManager: writable(false),
    openMemoryPresetList: writable(false),
    openModelPresetList: writable(false),
    openModelProfileBrowser: writable(false),
    openPersonaList: writable(false),
    openPresetList: writable(false),
    openThemePresetList: writable(false),
    selectedCharID: writable(-1),
    settingsOpen: writable(false),
    SettingsMenuIndex: writable(-1),
}

vi.mock('../stores.svelte', () => stores)
vi.mock('../routing', () => ({ openSettings: () => {}, SettingsRoute: { DeviceSync: 99 } }))
vi.mock('../process/generationState', () => ({
    isAnyGenerating: stores.generating,
    preparingGenerations: writable(new Set<string>()),
}))
vi.mock('../postTools/activity', () => ({ toolsBusy: writable(false) }))
vi.mock('../postTools/panel', () => ({ postPanel: writable(null) }))
vi.mock('./screenRest.svelte', () => ({
    screenRest: { resting: false },
    SCREEN_REST_EVENT: 'risu-screen-rest',
    editingTurns: writable(0),
    pendingAttachments: writable(0),
}))

const network = vi.hoisted(() => ({
    auth: vi.fn(async (refresh = false) => refresh ? 'fresh' : 'initial'),
    saved: vi.fn(async () => true),
    unsaved: vi.fn(() => false),
    refresh: vi.fn(),
}))
vi.mock('../globalApi.svelte', () => ({
    forageStorage: { createAuth: network.auth }, flushSaves: network.saved, hasUnsavedChanges: network.unsaved,
}))
vi.mock('../storage/nodeStorage', () => ({ NodeStorage: { currentSessionId: () => 'tab' } }))
vi.mock('../storage/chatDraft', () => ({ checkpointChatDraft: async () => true, draftRevision: () => 1 }))
vi.mock('./continueElsewhere.svelte', () => ({ recordOpenChat: () => {} }))
vi.mock('./deviceSyncStatus.svelte', () => ({
    deviceSyncState: { status: { dataEpoch: 7, eventRevision: 10, peers: [{ state: 'offline' }], offlineHalted: true } },
    refreshDeviceSync: network.refresh,
}))

const { canYieldScreen, currentScreen, canSendSavedChat, startScreenPresence, stopScreenPresence, checkpointScreen, checkpointSyncSettings } = await import('./screenPresence.svelte')
const { screenRest } = await import('./screenRest.svelte')
const reply = () => Response.json({ dataEpoch: 7, eventRevision: 10 })
const advance = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms)
    await vi.dynamicImportSettled()
}
afterEach(() => {
    stopScreenPresence()
    stores.settingsOpen.set(false)
    stores.SettingsMenuIndex.set(-1)
    stores.selectedCharID.set(-1)
    screenRest.resting = false
    network.unsaved.mockReturnValue(false)
    vi.clearAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
})

describe('automatic sync screen checkpoints', () => {
    test.each(['home', 'sync', 'rest', 'legacy phone settings'])('keeps %s eligible through a long disconnect', async screen => {
        vi.useFakeTimers()
        const fetch = vi.fn(async (_path: string, _options: RequestInit) => reply())
        vi.stubGlobal('fetch', fetch)
        if (screen === 'rest') screenRest.resting = true
        if (screen === 'sync' || screen === 'legacy phone settings') {
            stores.settingsOpen.set(true)
            stores.SettingsMenuIndex.set(screen === 'sync' ? 99 : 32)
        }
        startScreenPresence()
        await advance()
        for (let i = 0; i < 7; i++) await advance(5_000)
        const sent = fetch.mock.calls.map(([, init]) => JSON.parse(String(init.body)))
        expect(sent.length).toBeGreaterThanOrEqual(7)
        expect(sent.length).toBeLessThanOrEqual(10)
        for (const p of sent) {
            expect(p.screen).toBe(screen === 'home' || screen === 'rest' ? 'home' : 'sync')
            expect(p.flushed).toBe(true)
            expect(Boolean(p.resting)).toBe(screen === 'rest')
        }
        expect(sent.filter(p => p.resume)).toHaveLength(1)
        expect(network.saved).toHaveBeenCalledTimes(screen === 'rest' ? 0 : 1)
        expect(new Set(sent.map(p => p.serial)).size).toBe(sent.length)
    })
    test('resumes the heartbeat after a transient startup 404 without reloading the WebView', async () => {
        vi.useFakeTimers()
        const fetch = vi.fn(async (_path: string, _options: RequestInit) => reply())
            .mockResolvedValueOnce(new Response('', { status: 404 }))
        vi.stubGlobal('fetch', fetch)
        startScreenPresence()
        await advance()
        await advance(2_000)
        expect(fetch).toHaveBeenCalledTimes(2)
        expect(JSON.parse(String(fetch.mock.calls[1][1].body))).toMatchObject({ screen: 'home', flushed: true })
        await advance(5_000)
        expect(fetch).toHaveBeenCalledTimes(3)
    })
    test('aborts a hung heartbeat and tracks the next UI revision without needing a focus event', async () => {
        vi.useFakeTimers()
        const fetch = vi.fn(async (_path: string, _options: RequestInit) => reply())
            .mockResolvedValueOnce(reply())
            .mockReturnValueOnce(new Promise(() => {}))
            .mockResolvedValueOnce(Response.json({ dataEpoch: 7, eventRevision: 11 }))
        vi.stubGlobal('fetch', fetch)
        startScreenPresence()
        await advance()
        network.refresh.mockClear()
        await advance(2_000)
        expect(fetch).toHaveBeenCalledTimes(2)
        await advance(5_000)
        expect(fetch.mock.calls[1][1].signal?.aborted).toBe(true)
        await advance(5_000)
        expect(fetch).toHaveBeenCalledTimes(3)
        expect(network.refresh).toHaveBeenCalledTimes(1)
    })
    test('refreshes an expired session once and stops pending work on logout', async () => {
        vi.useFakeTimers()
        const fetch = vi.fn(async (_path: string, _options: RequestInit) => reply())
            .mockResolvedValueOnce(Response.json({ error: 'Token Expired' }, { status: 400 }))
            .mockReturnValueOnce(new Promise(() => {}))
        vi.stubGlobal('fetch', fetch)
        startScreenPresence()
        await advance()
        expect(fetch).toHaveBeenCalledTimes(2)
        expect(fetch.mock.calls[1][1].headers).toMatchObject({ 'risu-auth': 'fresh' })
        expect(fetch.mock.calls[0][1].body).toBe(fetch.mock.calls[1][1].body)
        stopScreenPresence()
        expect(fetch.mock.calls[1][1].signal?.aborted).toBe(true)
        await advance(30_000)
        expect(fetch).toHaveBeenCalledTimes(2)
    })
    test('waits through busy overlays and announces a saved resting screen without a page reload', async () => {
        vi.useFakeTimers()
        const fetch = vi.fn(async (_path: string, _options: RequestInit) => reply())
        vi.stubGlobal('fetch', fetch)
        const last = () => JSON.parse(String(fetch.mock.calls.at(-1)?.[1].body))
        stores.alertStore.set({ type: 'ask' })
        startScreenPresence()
        await advance()
        expect(last()).toMatchObject({ screen: 'other', flushed: false })
        stores.alertStore.set({ type: 'none' })
        await advance()
        expect(last()).toMatchObject({ screen: 'home', flushed: true })
        stores.SettingsMenuIndex.set(99)
        stores.settingsOpen.set(true)
        await advance()
        expect(last()).toMatchObject({ screen: 'sync', flushed: true })
        screenRest.resting = true
        window.dispatchEvent(new Event('risu-screen-rest'))
        await advance()
        expect(last()).toMatchObject({ screen: 'home', flushed: true, resting: true })
        window.dispatchEvent(new Event('online'))
        await advance()
        expect(last()).toMatchObject({ resting: true, resume: true, networkOnline: true })
        await advance(5_000)
        expect(last().networkOnline).toBeUndefined()
    })
    test.each([true, false])('checkpoints hidden screens and picks up a missed network event on return (resting=%s)', async resting => {
        vi.useFakeTimers()
        screenRest.resting = resting
        const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
        const fetch = vi.fn(async (_path: string, _options: RequestInit) => reply())
        vi.stubGlobal('fetch', fetch)
        const sent = () => fetch.mock.calls.map(([, init]) => JSON.parse(String(init.body)))
        try {
            startScreenPresence()
            await advance()
            visibility.mockReturnValue('hidden')
            document.dispatchEvent(new Event('visibilitychange'))
            await advance()
            const hidden = sent().filter(p => p.screen === 'hidden')
            expect(hidden.map(p => p.flushed)).toEqual(resting ? [true] : [false, true])
            expect(Boolean(hidden.at(-1)?.resting)).toBe(resting)
            const count = sent().length
            window.dispatchEvent(new Event('online'))
            await advance(70_000)
            expect(sent()).toHaveLength(count)
            visibility.mockReturnValue('visible')
            document.dispatchEvent(new Event('visibilitychange'))
            window.dispatchEvent(new Event('focus'))
            window.dispatchEvent(new Event('pageshow'))
            await advance()
            expect(sent()).toHaveLength(count + 1)
            expect(sent().at(-1)).toMatchObject({ screen: 'home', flushed: true, networkOnline: true, resume: true })
            expect(Boolean(sent().at(-1).resting)).toBe(resting)
            await advance(5_000)
            expect(sent().at(-1).networkOnline).toBeUndefined()
        } finally { visibility.mockRestore() }
    })
    test('recovers on a Wi-Fi change without repeating retries for every network metric', async () => {
        vi.useFakeTimers()
        const connection = new EventTarget()
        const fetch = vi.fn(async (_path: string, _options: RequestInit) => reply())
        vi.stubGlobal('fetch', fetch)
        Object.defineProperty(window.navigator, 'connection', { value: connection, configurable: true })
        try {
            startScreenPresence()
            await advance()
            const wakes = () => fetch.mock.calls.filter(([, init]) => JSON.parse(String(init.body)).networkOnline)
            for (let i = 0; i < 10; i++) connection.dispatchEvent(new Event('change'))
            await advance(750)
            expect(wakes()).toHaveLength(1)
            connection.dispatchEvent(new Event('change'))
            await advance(2_000)
            expect(wakes()).toHaveLength(1)
            stopScreenPresence()
            connection.dispatchEvent(new Event('change'))
            await advance(30_000)
            expect(wakes()).toHaveLength(1)
        } finally { Reflect.deleteProperty(window.navigator, 'connection') }
    })
    test('keeps a pending save busy across the presence TTL and announces readiness only after it settles', async () => {
        vi.useFakeTimers()
        let saved!: () => void
        network.saved.mockReturnValueOnce(new Promise(resolve => { saved = () => resolve(true) }))
        const fetch = vi.fn(async (_path: string, _options: RequestInit) => reply())
        vi.stubGlobal('fetch', fetch)
        const sent = () => fetch.mock.calls.map(([, init]) => JSON.parse(String(init.body)))
        try {
            startScreenPresence()
            await advance()
            await advance(35_000)
            expect(network.saved).toHaveBeenCalledTimes(1)
            expect(sent().length).toBeGreaterThanOrEqual(3)
            for (const p of sent()) expect(p).toMatchObject({ screen: 'other', flushed: false })
        } finally {
            saved()
            await advance()
        }
        expect(sent().at(-1)).toMatchObject({ screen: 'home', flushed: true })
    })
    test('rejects a manual sync or undo if the screen leaves settings or becomes read-only while saving', async () => {
        stores.settingsOpen.set(true)
        stores.SettingsMenuIndex.set(99)
        expect(await checkpointSyncSettings()).toBe(true)
        network.saved.mockImplementationOnce(async () => { stores.settingsOpen.set(false); return true })
        expect(await checkpointSyncSettings()).toBe(false)
        stores.settingsOpen.set(true)
        network.saved.mockImplementationOnce(async () => { screenRest.resting = true; return true })
        expect(await checkpointSyncSettings()).toBe(false)
        expect(await checkpointSyncSettings()).toBe(false)
    })
    test('never marks a dirty screen ready even if saves complete while changes keep coming', async () => {
        network.unsaved.mockReturnValue(true)
        expect(await checkpointScreen()).toBe(false)
        stores.settingsOpen.set(true)
        stores.SettingsMenuIndex.set(3)
        expect(currentScreen()).toBe('other')
    })
})

describe('screenPresence loading overlay guard', () => {
    test('a saved open chat offers data only, never during edits, generation or a pending save', async () => {
        const { editingTurns, pendingAttachments } = await import('./screenRest.svelte')
        expect(canSendSavedChat(false)).toBe(false)
        stores.selectedCharID.set(0)
        expect(currentScreen()).toBe('other')
        expect(canSendSavedChat(false)).toBe(true)
        expect(canSendSavedChat(true)).toBe(false)
        for (const flag of [editingTurns, pendingAttachments]) {
            flag.set(1)
            expect(canSendSavedChat(false)).toBe(false)
            flag.set(0)
        }
        stores.generating.set(true)
        expect(canSendSavedChat(false)).toBe(false)
        stores.generating.set(false)
        expect(canSendSavedChat(false)).toBe(true)
        stores.selectedCharID.set(-1)
    })
    test('does not yield the home screen while the blocking loading overlay is active', () => {
        stores.loadingOverlayStore.set({ active: false, text: '', onCancel: null })
        expect(canYieldScreen()).toBe(true)
        expect(currentScreen()).toBe('home')

        stores.loadingOverlayStore.set({ active: true, text: 'Loading...', onCancel: null })
        expect(canYieldScreen()).toBe(false)
        expect(currentScreen()).toBe('other')

        stores.loadingOverlayStore.set({ active: false, text: '', onCancel: null })
        expect(canYieldScreen()).toBe(true)
        expect(currentScreen()).toBe('home')
    })
})
