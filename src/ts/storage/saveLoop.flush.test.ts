// Regression tests for flushSaves concurrency and stale changeTracker retention
// after character deletion / deselection.
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'

const h = vi.hoisted(() => {
    ;(globalThis as any).__NODE__ = true
    ;(globalThis as any).__PATCH_SYNC__ = true
    // Imports and pagehide may issue auxiliary requests outside NodeStorage.
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })))
    return { uuid: 0, checkArrival: vi.fn(() => null) }
})

vi.mock('uuid', () => {
    const v4 = () => `uuid-${String(++h.uuid).padStart(4, '0')}`
    return { v4, default: { v4 } }
})
vi.mock('../alert', () => {
    const noop = () => {}
    return {
        alertError: noop, alertNormal: noop, alertNormalWait: async () => {},
        alertWait: noop, alertClear: noop, alertConfirm: async () => false,
        alertConfirmMulti: async () => -1, alertMd: noop, alertSelect: async () => '',
        alertTOS: async () => true, alertInput: async () => '', waitAlert: async () => {},
        notifySuccess: noop, notifyError: noop, notifyInfo: noop,
        notifyWarning: noop, doingAlert: () => false,
    }
})
vi.mock('../../lang', () => {
    const language: any = new Proxy({}, { get: (_t, k) => k === 'errors' || k === 'deviceSync' ? new Proxy({}, { get: (_u, j) => String(j) }) : String(k) })
    return { language, changeLanguage: () => {} }
})
vi.mock('src/lang', () => {
    const language: any = new Proxy({}, { get: (_t, k) => k === 'errors' || k === 'deviceSync' ? new Proxy({}, { get: (_u, j) => String(j) }) : String(k) })
    return { language, changeLanguage: () => {} }
})
vi.mock('../sync/deviceSyncStatus.svelte', () => ({ startDeviceSyncPolling: () => {} }))
vi.mock('../sync/screenRest.svelte', async original => ({
    ...(await original<any>()), pendingScreenSwitch: h.checkArrival,
}))
vi.mock('../process/modules', async (importOriginal) => ({ ...(await importOriginal<any>()), moduleUpdate: () => {} }))

const { setDatabase, getDatabase } = await import('./database.svelte')
const globalApi = await import('../globalApi.svelte')
const { DBState, selectedCharID } = await import('../stores.svelte')
const { NodeStorage } = await import('./nodeStorage')
const { encodeRisuSaveLegacy, RisuSavePatcher } = await import('./risuSave')
const { SYNC_DATA_ARRIVED_EVENT } = await import('../sync/dataEpoch')
const { tick } = await import('svelte')

const server = {
    etagN: 1,
    etag: 'e1',
    failOnce: new Set<string>(),
    attempts: [] as any[],
    requests: [] as { method: string; path: string; patchLen?: number }[],
}

const json = (status: number, body: any) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const url = new URL(String(input), 'http://localhost')
    const method = (init?.method ?? 'GET').toUpperCase()
    // Small async turn like real HTTP so concurrent flushSaves callers overlap
    // identically to browser network traffic.
    await new Promise((r) => setTimeout(r, 10))
    if (url.pathname === '/api/patch') {
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : { patch: [] }
        server.requests.push({ method, path: url.pathname, patchLen: Array.isArray(body.patch) ? body.patch.length : 0 })
        server.attempts.push(body)
        if (server.failOnce.delete(url.pathname)) return json(500, { error: 'patch failed' })
        server.etag = `e${++server.etagN}`
        return json(200, { success: true, appliedOperations: body.patch?.length ?? 0, etag: server.etag })
    }
    if (url.pathname.startsWith('/api/chat-content/')) {
        server.requests.push({ method, path: url.pathname })
        return json(200, { success: true })
    }
    if (url.pathname === '/api/write') {
        server.requests.push({ method, path: url.pathname })
        if (server.failOnce.delete(url.pathname)) return json(500, { error: 'write failed' })
        server.etag = `e${++server.etagN}`
        return json(200, { success: true, etag: server.etag })
    }
    if (url.pathname === '/api/session/lock-status') {
        return json(200, { state: 'active' })
    }
    return json(404, { error: 'not found' })
}

const msg = (role: 'user' | 'char', data: string, chatId: string) => ({ role, data, chatId, saying: '', time: 0 })

function makeChar(chaId: string, name: string, chatId: string) {
    return {
        type: 'character', chaId, name, desc: '', firstMessage: 'hi', chatPage: 0,
        image: '', emotionImages: [], bias: [], viewScreen: 'none', globalLore: [], sdData: [],
        utilityBot: false, customscript: [], exampleMessage: '', creatorNotes: '', systemPrompt: '',
        postHistoryInstructions: '', alternateGreetings: [], tags: [], creator: '', characterVersion: '',
        personality: '', scenario: '', firstMsgIndex: -1, replaceGlobalNote: '', triggerscript: [],
        additionalText: '',
        chats: [
            { id: chatId, name: 'Chat 1', note: '', localLore: [], message: [msg('user', 'hi', 'm1')] },
        ],
    }
}

function makeDb() {
    return {
        username: 'User',
        nodeOnlyArchivedCharacters: [],
        characters: [
            makeChar('char-a', 'Alice', 'chat-a1'),
            makeChar('char-b', 'Bob', 'chat-b1'),
            makeChar('char-c', 'Carol', 'chat-c1'),
        ],
    }
}

const boot = {
    dirtyBeforePaint: false, earlyRequests: [] as string[], earlyArrivals: 0,
    expectedHash: '', patch: null as any,
}
beforeAll(async () => {
    ;(NodeStorage as any).sessionInitialized = true
    ;(NodeStorage as any).sessionPending = null
    const storage = new NodeStorage(fakeFetch as any, { baseDelayMs: 0, delay: async () => {}, random: () => 1 })
    storage.authChecked = true
    vi.spyOn(storage, 'createAuth').mockResolvedValue('token')
    globalApi.forageStorage.realStorage = storage
    storage.setDbEtag(server.etag)

    setDatabase(makeDb() as any)
    selectedCharID.set(0)
    DBState.db.characters[0].chats.push({ id: 'chat-a2', name: 'Inactive', note: '', localLore: [], message: [msg('user', 'initial', 'm2')] } as any)
    const snapshot = safeStructuredClone(getDatabase())
    const reference = new RisuSavePatcher()
    await reference.init(snapshot)
    boot.expectedHash = reference.hash()
    globalApi.setPatchSyncBaselineBytes(encodeRisuSaveLegacy(snapshot), snapshot)
    let begin!: () => void, resume!: () => void
    const started = new Promise<void>(resolve => { begin = resolve })
    const blocked = new Promise<void>(resolve => { resume = resolve })
    const init = RisuSavePatcher.prototype.init
    const hold = vi.spyOn(RisuSavePatcher.prototype, 'init').mockImplementationOnce(async function (...args) {
        begin()
        await blocked
        await init.apply(this, args)
    })
    // A background WebView may never deliver the first frame.
    void globalApi.saveDb(new Promise<void>(() => {}))
    await tick()
    DBState.db.characters[0].chats[0].message[0].data = 'edited before paint'
    await tick()
    boot.dirtyBeforePaint = globalApi.hasUnsavedChanges()
    window.dispatchEvent(new Event('pagehide'))
    await started
    DBState.db.username = 'edited while seeding'
    DBState.db.characters[0].chats[1].message[0].data = 'edited off screen'
    await tick()
    window.dispatchEvent(new Event('input'))
    window.dispatchEvent(new CustomEvent(SYNC_DATA_ARRIVED_EVENT, { detail: { epoch: 11 } }))
    window.dispatchEvent(new Event('pagehide'))
    const fullFlush = globalApi.flushSavesFull()
    await new Promise(r => setTimeout(r, 40))
    boot.earlyArrivals = h.checkArrival.mock.calls.length
    boot.earlyRequests = server.requests.map(r => r.path)
    resume()
    expect(await fullFlush).toBe(true)
    await vi.waitFor(() => expect(server.attempts.length).toBeGreaterThan(0))
    boot.patch = server.attempts[0]
    await vi.waitFor(() => expect(h.checkArrival).toHaveBeenCalled())
    expect(await globalApi.flushSaves()).toBe(true)
    hold.mockRestore()
    expect(server.requests.some(r => r.path === '/api/chat-content/char-a/0')).toBe(true)
    expect(server.requests.some(r => r.path === '/api/chat-content/char-a/1')).toBe(true)
}, 60_000)

afterAll(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
})

describe('flushSaves concurrency and character deletion', () => {
    test('edits remain guarded across a slow boot, sync arrival and page leave', () => {
        expect(boot.dirtyBeforePaint).toBe(true)
        expect(boot.earlyRequests).toEqual([])
        expect(boot.earlyArrivals).toBe(0)
        expect(boot.patch.expectedHash).toBe(boot.expectedHash)
        expect(boot.patch.patch).toContainEqual(expect.objectContaining({ path: '/username', value: 'edited while seeding' }))
    })

    test('concurrent flushSaves calls succeed without livelocking while an active character is tracked', async () => {
        DBState.db.characters[0].desc = 'edited'
        DBState.db.characters[0].chats[0].message.push(msg('char', 'hello', 'm2') as any)
        await tick()
        server.requests = []

        const results = await Promise.all([globalApi.flushSaves(), globalApi.flushSaves()])
        expect(results).toEqual([true, true])
        // Must not spiral into a 6-attempt retry storm.
        expect(server.requests.filter((r) => r.path === '/api/patch').length).toBeLessThanOrEqual(2)
    })

    test('deleting a character and returning home clears stale tracker entries and allows consecutive deletions', async () => {
        // Delete char-a (currently selected) and deselect to Home (-1),
        // racing with a concurrent flush (as screenPresence.checkpointScreen does).
        DBState.db.characters.splice(0, 1)
        selectedCharID.set(-1)
        await tick()

        const firstDeleteFlush = await Promise.all([globalApi.flushSaves(), globalApi.flushSaves()])
        expect(firstDeleteFlush).toEqual([true, true])

        // Wait past the 500ms debounce to confirm no stale timer fires a ghost save.
        server.requests = []
        await new Promise((r) => setTimeout(r, 600))
        expect(server.requests).toEqual([])

        // Second consecutive deletion from Home: pre-archive flush should be a clean no-op
        // even when racing with another concurrent flushSaves() call.
        const secondPreFlush = await Promise.all([globalApi.flushSaves(), globalApi.flushSaves()])
        expect(secondPreFlush).toEqual([true, true])
        expect(server.requests).toEqual([])

        // Splice char-b and flush concurrently again.
        DBState.db.characters.splice(0, 1)
        await tick()
        const secondPostFlush = await Promise.all([globalApi.flushSaves(), globalApi.flushSaves()])
        expect(secondPostFlush).toEqual([true, true])
        expect(server.requests.filter((r) => r.path === '/api/patch').length).toBe(1)
        expect(server.requests.filter((r) => r.path.startsWith('/api/chat-content/'))).toEqual([])
    })

    test('moving the selected character does not write an unchanged chat or lose a simultaneous note edit', async () => {
        selectedCharID.set(0)
        await tick()
        expect(await globalApi.flushSaves()).toBe(true)
        const other = makeChar('char-d', 'Dan', 'chat-d1')
        DBState.db.characters.unshift(other as any)
        selectedCharID.set(1)
        await tick()
        expect(await globalApi.flushSaves()).toBe(true)
        server.requests = []
        DBState.db.characters.splice(0, 1)
        selectedCharID.set(0)
        await tick()
        expect(await globalApi.flushSaves()).toBe(true)
        expect(server.requests.filter(r => r.path.startsWith('/api/chat-content/'))).toEqual([])

        server.requests = []
        DBState.db.characters.unshift(other as any)
        selectedCharID.set(1)
        DBState.db.characters[1].chats[0].note = 'new note'
        await tick()
        expect(await globalApi.flushSaves()).toBe(true)
        expect(server.requests.some(r => r.path === '/api/chat-content/char-c/0')).toBe(true)
    })

    test('a rejected patch and failed full write retry against the confirmed revision', async () => {
        // Leave the current chat so this exercises only the database writes.
        selectedCharID.set(-1)
        await tick()
        expect(await globalApi.flushSaves()).toBe(true)
        server.requests = []
        server.attempts = []
        server.failOnce = new Set(['/api/patch', '/api/write'])
        DBState.db.username = 'retry this user'
        DBState.db.characters[1].desc = 'retry this character'
        await tick()
        expect(await globalApi.flushSaves()).toBe(true)
        expect(server.requests.map(r => r.path)).toEqual(['/api/patch', '/api/write', '/api/patch'])
        expect(server.attempts[1]).toEqual(server.attempts[0])
        expect(server.attempts[1].patch).toEqual(expect.arrayContaining([
            expect.objectContaining({ path: '/username', value: 'retry this user' }),
            expect.objectContaining({ path: '/characters/1/desc', value: 'retry this character' }),
        ]))
        server.requests = []
        expect(await globalApi.flushSaves()).toBe(true)
        expect(server.requests).toEqual([])
    })

    test('requestImmediateSave with forceFullWrite sends /api/write instead of racing saveLoopForever', async () => {
        server.requests = []
        await globalApi.requestImmediateSave({ forceFullWrite: true })
        expect(server.requests.some((r) => r.path === '/api/write')).toBe(true)
    })
})
