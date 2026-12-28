import { gzipSync, gunzipSync } from 'node:zlib'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { createChatDeltaSync } from './chatDeltaSync'

vi.mock('../alert', () => ({ alertInput: vi.fn(), waitAlert: vi.fn(), notifyError: vi.fn() }))
// Keep the same native Buffer throughout msgpackr import and packing.
vi.mock('../polyfill', () => ({ safeStructuredClone: structuredClone }))
vi.mock('./forageStorage', () => ({ forageStorage: {} }))
vi.mock('./databaseAccess.svelte', () => ({ getDatabase: vi.fn() }))

const { NodeStorage } = await import('./nodeStorage')
const { decodeRisuSave, encodeRisuSaveLegacy } = await import('./risuSave')

const version = '1'.repeat(64)
const ack = () => new Response(null, { status: 200, headers: { 'x-chat-edit-v1': version } })
const base = {
    count: 100, fp: 'a'.repeat(16),
    edits: { version, positions: [1], resultFp: 'b'.repeat(16) },
}
const row = (i: number) => ({
    chatId: 'm' + i, role: i % 2 ? 'char' : 'user', time: 1700000000000 + i,
    data: String(i).padStart(6, '0') + '한낮의 마을 광장에 사람들이 모였다. The quiet rain fell over the garden. '.repeat(10).slice(0, 506),
})
const chatOf = (count: number) => ({
    id: 'chat', name: 'Chat', note: '', localLore: [], fmIndex: -1,
    message: Array.from({ length: count }, (_, i) => row(i)),
})

function storageWith(fetchMock: ReturnType<typeof vi.fn>) {
    ;(NodeStorage as any).sessionInitialized = true
    ;(NodeStorage as any).sessionPending = null
    const storage = new NodeStorage(fetchMock as any, { baseDelayMs: 0 })
    storage.authChecked = true
    vi.spyOn(storage, 'createAuth').mockResolvedValue('token')
    return storage
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('chat edits on the wire', () => {
    test('the middle of 10,000 messages sends one replacement and a subsequent append uses the ordinary POST', async () => {
        const initial = chatOf(10_000)
        const read = new Response(encodeRisuSaveLegacy(initial) as BodyInit, { headers: { 'x-chat-edit-v1': version } })
        const fetchMock = vi.fn().mockResolvedValueOnce(read).mockResolvedValueOnce(ack()).mockResolvedValueOnce(ack())
        const sync = createChatDeltaSync(storageWith(fetchMock), {
            get: async () => null, put: async () => {}, syncSnapshotPut: true,
        })
        const chat = (await sync.fetchChat('char', 0, 'chat'))!
        chat.message[5000].data = 'X' + chat.message[5000].data.slice(1)
        await sync.saveChat('char', 0, 'chat', chat)
        const patch = fetchMock.mock.calls[1][1] as RequestInit
        const headers = new Headers(patch.headers)
        expect(patch.method).toBe('PATCH')
        expect(headers.get('x-chat-id')).toBe('chat')
        expect(headers.get('x-chat-base-count')).toBe('10000')
        expect(headers.get('x-chat-edit-positions')).toBe('5000')
        expect(headers.get('x-chat-edit-v1')).toBe(version)
        expect(headers.get('x-chat-edit-result-fp')).toMatch(/^[a-f0-9]{16}$/)
        expect(headers.get('x-chat-base-fp')).not.toBe(headers.get('x-chat-edit-result-fp'))
        expect(headers.get('risu-auth')).toBe('token')
        expect(headers.get('x-session-id')).toBeTruthy()
        const bytes = patch.body as Uint8Array
        const legacy = encodeRisuSaveLegacy({ ...chat, message: chat.message.slice(5000) })
        expect(bytes.byteLength).toBeLessThan(gzipSync(legacy).byteLength * 0.1)
        expect((await decodeRisuSave(bytes)).message).toEqual([chat.message[5000]])

        chat.message.push(row(10_000) as any)
        await sync.saveChat('char', 0, 'chat', chat)
        const append = fetchMock.mock.calls[2][1] as RequestInit
        expect(append.method).toBe('POST')
        expect(new Headers(append.headers).has('x-chat-edit-v1')).toBe(false)
        expect(new Headers(append.headers).get('x-chat-base-count')).toBe('10000')
        expect(append.body).toEqual(encodeRisuSaveLegacy({ ...chat, message: [chat.message[10_000]] }))
    }, 30_000)

    test('a large sparse body still uses gzip and decodes to the original rows', async () => {
        const fetchMock = vi.fn().mockResolvedValueOnce(ack())
        const storage = storageWith(fetchMock)
        const chat = chatOf(1)
        chat.message[0].data = '한국어 '.repeat(8000)
        await storage.saveChatContentDelta('char', 0, 'chat', chat, base)
        const init = fetchMock.mock.calls[0][1] as RequestInit
        expect(new Headers(init.headers).get('content-encoding')).toBe('gzip')
        expect(await decodeRisuSave(gunzipSync(init.body as Uint8Array))).toEqual(chat)
    })

    test('a missing ID generated during normalization cannot opt legacy messages into edits', async () => {
        const raw = chatOf(100)
        raw.message[7].chatId = ''
        const read = new Response(encodeRisuSaveLegacy(raw) as BodyInit, { headers: { 'x-chat-edit-v1': version } })
        const storage = storageWith(vi.fn().mockResolvedValueOnce(read))
        const opened = await storage.fetchChatContentDelta('char', 0, 'chat', null)
        expect(opened?.chat.message[7].chatId).toBeTruthy()
        expect(opened?.editVersion).toBeUndefined()
    })

    test('a malformed partial response retries in full, and a wrong room cannot become a save baseline', async () => {
        const missing = new Response(encodeRisuSaveLegacy({ id: 'chat' }) as BodyInit, { headers: { 'x-chat-delta-base': '100' } })
        const wrong = new Response(encodeRisuSaveLegacy({ ...chatOf(1), id: 'other' }) as BodyInit)
        const fetchMock = vi.fn().mockResolvedValueOnce(missing).mockResolvedValueOnce(wrong)
        const discard = vi.fn()
        await expect(storageWith(fetchMock).fetchChatContentDelta('char', 0, 'chat', base, discard)).rejects.toThrow('Invalid chat response')
        expect(discard).toHaveBeenCalledTimes(1)
        expect(fetchMock).toHaveBeenCalledTimes(2)
        expect(new Headers(fetchMock.mock.calls[1][1].headers).has('x-chat-base-count')).toBe(false)
    })

    test.each([true, false])('a timed out edit retries the identical PATCH only once (ack = %s)', async (success) => {
        vi.useFakeTimers()
        const hang = (_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
        })
        const fetchMock = vi.fn().mockImplementationOnce(hang)
        if (success) fetchMock.mockResolvedValueOnce(ack())
        else fetchMock.mockImplementationOnce(hang)
        const request = storageWith(fetchMock).saveChatContentDelta('char', 0, 'chat', chatOf(1), base)
        const check = success ? expect(request).resolves.toEqual({ editVersion: version }) : expect(request).rejects.toMatchObject({ name: 'AbortError' })
        await vi.advanceTimersByTimeAsync(60_001)
        await check
        expect(fetchMock).toHaveBeenCalledTimes(2)
        const [first, second] = fetchMock.mock.calls.map(call => call[1] as RequestInit)
        expect(first.signal?.aborted).toBe(true)
        expect(first.method).toBe('PATCH')
        expect(second.method).toBe('PATCH')
        expect(second.body).toEqual(first.body)
        expect(new Headers(second.headers).get('x-chat-edit-result-fp')).toBe(base.edits.resultFp)
        expect(vi.getTimerCount()).toBe(0)
    })

    test('a legacy Express method rejection falls back to the complete ordinary tail exactly once', async () => {
        const read = new Response(encodeRisuSaveLegacy(chatOf(100)) as BodyInit, { headers: { 'x-chat-edit-v1': version } })
        const legacy = new Response('<html><body><pre>Cannot PATCH /api/chat-content/char/0</pre></body></html>', {
            status: 404, headers: { 'content-type': 'text/html; charset=utf-8' },
        })
        const fetchMock = vi.fn().mockResolvedValueOnce(read).mockResolvedValueOnce(legacy).mockResolvedValueOnce(new Response())
        const sync = createChatDeltaSync(storageWith(fetchMock), { get: async () => null, put: async () => {} })
        const chat = (await sync.fetchChat('char', 0, 'chat'))!
        chat.message[5].data = 'edited'
        await sync.saveChat('char', 0, 'chat', chat)
        expect(fetchMock).toHaveBeenCalledTimes(3)
        expect(fetchMock.mock.calls[1][1].method).toBe('PATCH')
        const fallback = fetchMock.mock.calls[2][1] as RequestInit
        expect(fallback.method).toBe('POST')
        expect(new Headers(fallback.headers).get('x-chat-base-count')).toBe('5')
        expect((await decodeRisuSave(gunzipSync(fallback.body as Uint8Array))).message).toEqual(chat.message.slice(5))
    })

    test('only unsupported methods can downgrade the request and only an explicit acknowledgement counts as success', async () => {
        const fetchMock = vi.fn()
            .mockResolvedValueOnce(new Response(null, { status: 405 }))
            .mockResolvedValueOnce(new Response(null, { status: 404 }))
            .mockResolvedValueOnce(new Response('<pre>Cannot PATCH /api/chat-content/another/0</pre>', { status: 404, headers: { 'content-type': 'text/html' } }))
            .mockResolvedValueOnce(new Response('<pre>Cannot PATCH /api/chat-content/char/0</pre>', { status: 404, headers: { 'content-type': 'application/json' } }))
            .mockResolvedValueOnce(new Response('{"code":"CHAT_DELTA_BASE_MISMATCH"}', { status: 409 }))
            .mockResolvedValueOnce(new Response('{"code":"STORAGE_FORMAT_LOCKED"}', { status: 409 }))
            .mockResolvedValueOnce(new Response('<html>old client</html>'))
        const storage = storageWith(fetchMock)
        const save = () => storage.saveChatContentDelta('char', 0, 'chat', chatOf(1), base)
        await expect(save()).resolves.toBe('unsupported')
        await expect(save()).rejects.toThrow('404')
        await expect(save()).rejects.toThrow('404')
        await expect(save()).rejects.toThrow('404')
        await expect(save()).resolves.toBe('base-mismatch')
        await expect(save()).rejects.toThrow('409')
        await expect(save()).rejects.toThrow(/acknowledgement/)
    })
})
