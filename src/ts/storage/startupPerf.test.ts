import { describe, expect, test, vi } from 'vitest'

const h = vi.hoisted(() => ({
    fetchChatContentDelta: vi.fn(),
    saveChatContentDelta: vi.fn(),
}))

vi.mock('./database.svelte', () => ({
    isChatStub: (chat: any) => !!chat && chat._stub === true && !Array.isArray(chat.message),
}))
vi.mock('./forageStorage', () => ({
    forageStorage: {
        realStorage: {
            fetchChatContentDelta: (...args: any[]) => h.fetchChatContentDelta(...args),
            saveChatContentDelta: (...args: any[]) => h.saveChatContentDelta(...args),
            fetchChatContent: vi.fn(),
            saveChatContent: vi.fn(),
        },
    },
}))

const {
    RisuSaveEncoder,
    RisuSaveDecoder,
    RisuSavePatcher,
    calculateHash,
    canDecodeRisuSaveOffline,
    decodeRisuSave,
    encodeRisuSaveLegacy,
    normalizeJSON,
} = await import('./risuSave')
const { ensureChatHydrated, stubToPlaceholder } = await import('./chatStorage')

describe('startup and hydration performance regressions', () => {
    test('RisuSavePatcher.init hash and bytes match protocol calculation across modules, presets, plugins, and stubbed chats', async () => {
        const db: any = {
            username: 'Tester',
            customFlag: undefined,
            pluginCustomStorage: { stale: 'ignored' },
            plugins: [{ name: 'p1', enabled: true, script: 'console.log("hi")' }],
            botPresets: [
                { id: 'bp1', name: 'Default', temperature: 80 },
                { id: 'bp2', name: 'Second', temperature: 70 },
            ],
            modules: Array.from({ length: 12 }, (_, i) => ({
                id: `mod-${i}`,
                name: `Module ${i}`,
                lorebook: [{ key: `k${i}`, content: 'entry '.repeat(20) }],
            })),
            characters: Array.from({ length: 10 }, (_, i) => ({
                chaId: `char-${i}`,
                name: `Char ${i}`,
                chats: [
                    { id: `c-${i}-0`, name: 'Chat 0', message: [{ role: 'user', data: 'large body '.repeat(50) }], note: 'secret' },
                    { id: `c-${i}-1`, name: 'Chat 1', _stub: true, lastDate: 12345 },
                ],
            })),
        }

        const patcher = new RisuSavePatcher()
        await patcher.init(db)

        // Independent reference hash computed directly on normalized stubbed DB.
        const ref = normalizeJSON(db)
        ref.pluginCustomStorage = {}
        ref.characters = ref.characters.map((c: any) => ({
            ...c,
            chats: c.chats.map((ch: any) => ch._stub ? ch : { id: ch.id, name: ch.name, _stub: true }),
        }))
        expect(patcher.hash()).toBe((calculateHash(ref) >>> 0).toString(16))
        expect('customFlag' in patcher.baselineDb()).toBe(false)

        // No-op diff after init emits zero ops and matches expectedHash.
        const { customFlag: _omit, ...cleanDb } = db
        const diff = await patcher.set(cleanDb, {
            character: [], chat: [], root: false, botPreset: false, modules: true, plugins: false, pluginCustomStorage: false,
        })
        expect(diff.patch).toEqual([])
        expect(diff.expectedHash).toBe(patcher.hash())
    })

    test('canDecodeRisuSaveOffline detects self-contained formats and rejects remote-block archives', async () => {
        const raw = encodeRisuSaveLegacy({ username: 'a', characters: [] })
        expect(canDecodeRisuSaveOffline(raw)).toBe(true)
        const compressed = encodeRisuSaveLegacy({ username: 'a', characters: [] }, 'compression')
        expect(canDecodeRisuSaveOffline(compressed)).toBe(true)

        const enc = new RisuSaveEncoder()
        await enc.init({
            username: 'b',
            characters: [{ chaId: 'c1', name: 'C1', chats: [{ id: 'ch1', name: 'One', _stub: true }] }],
            botPresets: [{ id: 'p1', name: 'P' }],
            modules: [],
            plugins: [],
            pluginCustomStorage: {},
        } as any)
        const blockBytes = new Uint8Array(enc.encode()!)
        expect(canDecodeRisuSaveOffline(blockBytes)).toBe(true)

        // Round-trip decode with shared TextDecoder + direct uint32 length parsing.
        const decoded = await decodeRisuSave(blockBytes)
        expect(decoded.username).toBe('b')
        expect(decoded.characters[0].chaId).toBe('c1')

        // Flip the first block type (offset 9, right after "RISUSAVE\0") to REMOTE (6).
        const withRemote = new Uint8Array(blockBytes)
        withRemote[9] = 6
        expect(canDecodeRisuSaveOffline(withRemote)).toBe(false)

        // Also check RisuSaveDecoder handles normal bytes cleanly.
        const dec = await new RisuSaveDecoder().decode(blockBytes)
        expect(dec.characters).toHaveLength(1)
    })

    test('ensureChatHydrated completes without waiting on requestAnimationFrame (safe in hidden tabs)', async () => {
        const origRaf = globalThis.requestAnimationFrame
        // Simulate a hidden tab / background WebView where rAF never fires.
        vi.stubGlobal('requestAnimationFrame', vi.fn(() => 1))
        try {
            const fullChat = {
                id: 'chat-1',
                name: 'Saved Chat',
                note: '',
                localLore: [],
                fmIndex: -1,
                message: [{ role: 'user', data: 'hello', chatId: 'm1' }],
            }
            h.fetchChatContentDelta.mockResolvedValueOnce({ chat: fullChat, deltaBase: null })
            const chats = [stubToPlaceholder({ id: 'chat-1', name: 'Saved Chat', _stub: true })]

            const hydrated = await ensureChatHydrated(chats, 0, 'char-1')
            expect(hydrated).toEqual(expect.objectContaining({ id: 'chat-1', isStreaming: false }))
            expect(chats[0]._placeholder).toBeUndefined()
            expect(chats[0].message).toHaveLength(1)
            expect(globalThis.requestAnimationFrame).not.toHaveBeenCalled()
        } finally {
            vi.stubGlobal('requestAnimationFrame', origRaf)
        }
    })

    test('an archive repaired from a directory cache or a generated preset keeps its first decoded baseline', async () => {
        const archive = (extra: Record<string, unknown>) => {
            const root = new TextEncoder().encode(JSON.stringify({ characters: [], ...extra }))
            const header = new TextEncoder().encode('RISUSAVE\0\x01\x00\x04root')
            const bytes = new Uint8Array(header.length + 4 + root.length)
            bytes.set(header)
            new DataView(bytes.buffer).setUint32(header.length, root.length, true)
            bytes.set(root, header.length + 4)
            return bytes
        }
        const missingBlock = archive({ __directory: ['missing'], botPresets: [{ id: 'existing' }] })
        const repaired = await decodeRisuSave(missingBlock)
        expect(repaired.botPresets[0].id).toBe('existing')
        expect(canDecodeRisuSaveOffline(missingBlock)).toBe(false)
        const noPresets = archive({ botPresets: [] })
        expect((await decodeRisuSave(noPresets)).botPresets).toHaveLength(1)
        expect(canDecodeRisuSaveOffline(noPresets)).toBe(false)
    })

    test('a binary field mutated by a plugin cannot change the server bytes used to seed the patcher', async () => {
        const raw = encodeRisuSaveLegacy({ characters: [], binary: new Uint8Array([11, 22]) })
        const decoded = await decodeRisuSave(raw)
        decoded.binary[0] = 99
        expect(Array.from((await decodeRisuSave(raw)).binary)).toEqual([11, 22])
    })

    test('live patcher reinitialization finishes as one unit before any other task can observe its new state', async () => {
        const patcher = new RisuSavePatcher()
        await patcher.init({ characters: [], username: 'old' })
        const next = { characters: [{ chaId: 'B', chats: [], name: 'Bob' }], username: 'new' }
        const init = patcher.init(next)
        expect(patcher.baselineDb()).toEqual(next)
        expect(patcher.hash()).toBe((calculateHash(next) >>> 0).toString(16))
        await init
    })

    test('boot can yield between plugins and presets without materializing either serialized list', async () => {
        const db = {
            characters: [],
            plugins: [null, { script: '한글 "\\'.repeat(120), name: 'Plugin' }, { script: 'a'.repeat(321) }],
            botPresets: [{ id: 'a', prompt: 'long prompt'.repeat(122) }, { id: 'b', prompt: '🌙' }],
        }
        const bytes = new TextEncoder().encode(JSON.stringify(db.plugins) + JSON.stringify(db.botPresets)).length
        const patcher = new RisuSavePatcher()
        const yieldTask = vi.fn(async () => {})
        let clock = 0
        vi.stubGlobal('scheduler', { yield: yieldTask })
        const now = vi.spyOn(performance, 'now').mockImplementation(() => { clock += 9; return clock })
        const stringify = vi.spyOn(JSON, 'stringify')
        try {
            await patcher.init(db, () => true)
            expect(stringify.mock.calls.some(([v]) => Array.isArray(v) && v.length > 1)).toBe(false)
        } finally {
            stringify.mockRestore()
            now.mockRestore()
            vi.unstubAllGlobals()
        }
        expect(yieldTask.mock.calls.length).toBeGreaterThanOrEqual(5)
        expect(patcher.estimatePayloadBytes()).toBe(bytes)
        expect(patcher.hash()).toBe((calculateHash(db) >>> 0).toString(16))
    })
})
