import { describe, expect, test, vi } from 'vitest'
import { CACHE_MIN_MESSAGES, ChatEditConflictError, createChatDeltaSync, type ChatCopyStore, type ChatDeltaTransport } from './chatDeltaSync'
import { createMessageFingerprinter, hash64, messageFingerprints, prefixFingerprint } from './chatFingerprint'

const msg = (i: number, data = `message ${i}`) => ({ role: (i % 2 ? 'char' : 'user') as 'char' | 'user', data, chatId: `m${i}`, time: i })
const chatOf = (n: number, extra: Record<string, unknown> = {}) => ({ id: 'chat', name: 'Chat', note: '', localLore: [], fmIndex: -1, message: Array.from({ length: n }, (_, i) => msg(i)), ...extra }) as any

// A fake server holding one chat that verifies prefixes exactly like server.cjs.
function fakeServer(initial: any, supportsEdits = false) {
    let stored = structuredClone(initial)
    const stubFields = ['name', 'lastDate', 'folderId', 'modules']
    const version = () => {
        const metadata = { ...stored, message: undefined }
        for (const key of stubFields) delete metadata[key]
        return hash64(JSON.stringify(metadata)).repeat(4)
    }
    const matches = (base: { count: number, fp: string }) =>
        base.count <= stored.message.length && prefixFingerprint(messageFingerprints(stored.message.slice(0, base.count)), base.count) === base.fp
    const editFingerprint = (rows: unknown[]) => {
        const nulls = new Map<number, string>()
        const fingerprints = createMessageFingerprinter()(rows, nulls)
        return prefixFingerprint(fingerprints, rows.length, nulls)
    }
    const transport: ChatDeltaTransport = {
        fetchChatContentDelta: vi.fn(async (_a, _i, _c, base) => {
            const extra = supportsEdits ? { editVersion: version() } : {}
            if (base && (supportsEdits ? editFingerprint(stored.message.slice(0, base.count)) === base.fp : matches(base))) {
                return { chat: structuredClone({ ...stored, message: stored.message.slice(base.count) }), deltaBase: base.count, ...extra }
            }
            return { chat: structuredClone(stored), deltaBase: null, ...extra }
        }),
        saveChatContentDelta: vi.fn(async (_a, _i, _c, chat, base) => {
            const body = structuredClone(chat)
            if (base?.edits) {
                if (!supportsEdits || editFingerprint(stored.message) !== base.fp || base.count !== stored.message.length || base.edits.version !== version()) return 'base-mismatch' as const
                const rows = stored.message.slice()
                expect(base.edits.positions).toHaveLength(body.message.length)
                base.edits.positions.forEach((at, i) => {
                    expect(rows[at].chatId).toBe(body.message[i].chatId)
                    rows[at] = body.message[i]
                })
                expect(editFingerprint(rows)).toBe(base.edits.resultFp)
                body.message = rows
                for (const key of stubFields) {
                    if (key in stored) body[key] = stored[key]
                    else delete body[key]
                }
            } else if (base) {
                if (!matches(base)) return 'base-mismatch' as const
                body.message = stored.message.slice(0, base.count).concat(body.message)
            }
            stored = body
            return supportsEdits ? { editVersion: version() } : 'ok' as const
        }),
    }
    return { transport, get stored() { return stored }, set stored(v) { stored = v } }
}

function memoryCopies(): ChatCopyStore & { map: Map<string, any> } {
    const map = new Map<string, any>()
    return { map, get: async (k) => (map.has(k) ? structuredClone(map.get(k)) : null), put: async (k, c) => { map.set(k, structuredClone(c)) } }
}

const settle = () => new Promise((r) => setTimeout(r, 0))

describe('chat delta sync — loading', () => {
    test('first open fetches the whole chat and keeps a copy of long chats', async () => {
        const server = fakeServer(chatOf(CACHE_MIN_MESSAGES + 10))
        const copies = memoryCopies()
        const sync = createChatDeltaSync(server.transport, copies)
        const chat = await sync.fetchChat('char', 0, 'chat')
        expect(chat).toEqual(server.stored)
        expect((server.transport.fetchChatContentDelta as any).mock.calls[0][3]).toBeNull()
        await settle()
        expect(copies.map.get('char|chat')).toEqual(server.stored)
    })

    test('reopening with a copy receives only the new messages and assembles the full chat', async () => {
        const server = fakeServer(chatOf(60))
        const copies = memoryCopies()
        const sync = createChatDeltaSync(server.transport, copies)
        await sync.fetchChat('char', 0, 'chat'); await settle()
        server.stored = { ...server.stored, note: 'changed note', message: [...server.stored.message, msg(60), msg(61)] }
        const fetched = await createChatDeltaSync(server.transport, copies).fetchChat('char', 0, 'chat')
        const lastCall = (server.transport.fetchChatContentDelta as any).mock.results.at(-1).value
        expect((await lastCall).deltaBase).toBe(60)
        expect((await lastCall).chat.message).toHaveLength(2)
        expect(fetched).toEqual(server.stored)
    })

    test('a copy that no longer matches (older message edited elsewhere) falls back to the whole chat', async () => {
        const server = fakeServer(chatOf(60))
        const copies = memoryCopies()
        await createChatDeltaSync(server.transport, copies).fetchChat('char', 0, 'chat'); await settle()
        server.stored.message[3] = msg(3, 'edited on another device')
        const fetched = await createChatDeltaSync(server.transport, copies).fetchChat('char', 0, 'chat')
        expect(fetched).toEqual(server.stored)
        expect(fetched!.message[3].data).toBe('edited on another device')
    })

    test('a broken local store never blocks loading', async () => {
        const server = fakeServer(chatOf(60))
        const broken: ChatCopyStore = { get: async () => { throw new Error('quota') }, put: async () => { throw new Error('quota') } }
        expect(await createChatDeltaSync(server.transport, broken).fetchChat('char', 0, 'chat')).toEqual(server.stored)
    })

    test('a corrupted cached message is never merged or saved even if the server accepts its stored fingerprints', async () => {
        const server = fakeServer(chatOf(60))
        const chat = structuredClone(server.stored)
        const fingerprints = messageFingerprints(chat.message)
        chat.message[17].data = 'corrupted cached body'
        server.stored.message.push(msg(60))
        const copies = { ...memoryCopies(), getEntry: async () => ({ chat, fingerprints }) }
        const sync = createChatDeltaSync(server.transport, copies)
        const fetched = await sync.fetchChat('char', 0, 'chat')
        expect(fetched).toEqual(server.stored)
        expect(vi.mocked(server.transport.fetchChatContentDelta).mock.calls.map(args => args[3]?.count ?? null)).toEqual([60, null])
        expect(copies.map.get('char|chat')).toEqual(server.stored)
        fetched!.message.push(msg(61))
        await sync.saveChat('char', 0, 'chat', fetched!)
        expect(server.stored.message[17]).toEqual(msg(17))
        expect(server.stored.message).toHaveLength(62)
    })

    test.each(['full', 'missing', 'error', 'partial'] as const)('a %s response waits for the cached copy only if reusing it', async (kind) => {
        const local = chatOf(60)
        const fingerprints = messageFingerprints(local.message)
        const server = fakeServer(chatOf(60))
        const fetch = vi.mocked(server.transport.fetchChatContentDelta)
        if (kind === 'full') server.stored.message[27].data = 'same length, new content'
        if (kind === 'missing') fetch.mockResolvedValueOnce(null)
        if (kind === 'error') fetch.mockRejectedValueOnce(new Error('request failed'))
        const second = local.message[1]
        const read = vi.fn(() => second)
        Object.defineProperty(local.message, '1', { get: read })
        const copies = { ...memoryCopies(), getEntry: async () => ({ chat: local, fingerprints }) }
        const sync = createChatDeltaSync(server.transport, copies)

        // Hold just the cached scan at its first yield. The response can be
        // processed independently, even if its own fingerprint scan yields.
        let release!: () => void
        const paused = new Promise<void>(resolve => { release = resolve })
        const yieldTask = vi.fn().mockReturnValueOnce(paused).mockResolvedValue(undefined)
        vi.stubGlobal('scheduler', { yield: yieldTask })
        let t = 0
        const now = vi.spyOn(performance, 'now').mockImplementation(() => t += 9)
        try {
            let settled = false
            const pending = sync.fetchChat('char', 0, 'chat').catch(error => error.message).finally(() => { settled = true })
            await settle()
            expect(yieldTask).toHaveBeenCalled()
            expect(settled).toBe(kind !== 'partial')
            expect(read).not.toHaveBeenCalled()
            release()
            expect(await pending).toEqual(kind === 'error' ? 'request failed' : kind === 'missing' ? null : server.stored)
            await settle()
            if (kind === 'partial') expect(read).toHaveBeenCalled()
            else expect(read).not.toHaveBeenCalled()
        } finally {
            release()
            now.mockRestore()
            vi.unstubAllGlobals()
        }
    })

    test('a malformed fingerprint in the middle of an entry is discarded and repaired', async () => {
        const server = fakeServer(chatOf(60))
        const chat = structuredClone(server.stored)
        const fingerprints = messageFingerprints(chat.message)
        fingerprints[15] = { toString: 0 } as any
        const copies = { ...memoryCopies(), getEntry: async () => ({ chat, fingerprints }), put: vi.fn(async () => {}) }
        expect(await createChatDeltaSync(server.transport, copies).fetchChat('char', 0, 'chat')).toEqual(server.stored)
        expect(copies.put).toHaveBeenCalledWith('char|chat', server.stored, messageFingerprints(server.stored.message))
    })

    test('a wrongly sized delta is never treated as a complete chat', async () => {
        const server = fakeServer(chatOf(60))
        const copies = memoryCopies()
        copies.map.set('char|chat', structuredClone(server.stored))
        const sync = createChatDeltaSync(server.transport, copies)
        const fetch = vi.mocked(server.transport.fetchChatContentDelta)
        const partial = { chat: chatOf(1), deltaBase: 59 }
        fetch.mockResolvedValueOnce(partial)
        expect(await sync.fetchChat('char', 0, 'chat')).toEqual(server.stored)
        expect(fetch.mock.calls[1][3]).toBeNull()
        fetch.mockResolvedValueOnce(partial).mockResolvedValueOnce(partial)
        await expect(sync.fetchChat('char', 0, 'chat')).rejects.toThrow(/delta/i)
        expect(fetch).toHaveBeenCalledTimes(4)
        expect(copies.map.get('char|chat')).toEqual(server.stored)
    })

    test('a stalled copy store cannot hold up chat hydration or accumulate pending writes', async () => {
        vi.useFakeTimers()
        try {
            const server = fakeServer(chatOf(60))
            const stalled = { get: () => new Promise<null>(() => {}), put: vi.fn(async () => {}) }
            const pending = createChatDeltaSync(server.transport, stalled).fetchChat('char', 0, 'chat')
            await vi.advanceTimersByTimeAsync(1_000)
            expect(server.transport.fetchChatContentDelta).toHaveBeenCalledTimes(1)
            expect(await pending).toEqual(server.stored)
            expect(stalled.put).not.toHaveBeenCalled()
        } finally { vi.useRealTimers() }
    })

    test('getEntry reuses stored fingerprints, upgrades legacy copies once, and skips redundant writes when unchanged', async () => {
        const server = fakeServer(chatOf(60))
        const entries = new Map<string, { chat: any, fingerprints?: string[] }>()
        let puts = 0
        const copies: ChatCopyStore = {
            syncSnapshotPut: true,
            get: async (k) => entries.get(k)?.chat ? structuredClone(entries.get(k)!.chat) : null,
            getEntry: async (k) => {
                const e = entries.get(k)
                return e ? { chat: structuredClone(e.chat), fingerprints: e.fingerprints?.slice() } : null
            },
            put: async (k, chat, fingerprints) => {
                puts++
                entries.set(k, { chat: structuredClone(chat), fingerprints: fingerprints?.slice() })
            },
        }
        // Seed a legacy entry without fingerprints: first load upgrades it with fingerprints.
        entries.set('char|chat', { chat: structuredClone(server.stored) })
        const first = await createChatDeltaSync(server.transport, copies).fetchChat('char', 0, 'chat')
        await settle()
        expect(first).toEqual(server.stored)
        expect(puts).toBe(1)
        expect(entries.get('char|chat')?.fingerprints).toEqual(messageFingerprints(server.stored.message))

        // Second load with unchanged server: reuses stored fingerprints and skips rewriting IDB.
        const second = await createChatDeltaSync(server.transport, copies).fetchChat('char', 0, 'chat')
        await settle()
        expect(second).toEqual(server.stored)
        expect(puts).toBe(1)

        // Third load after new messages arrive: sends delta base from cached fingerprints and updates entry.
        server.stored = { ...server.stored, message: [...server.stored.message, msg(60)] }
        const third = await createChatDeltaSync(server.transport, copies).fetchChat('char', 0, 'chat')
        await settle()
        expect(third).toEqual(server.stored)
        expect(puts).toBe(2)
        expect(entries.get('char|chat')?.fingerprints).toEqual(messageFingerprints(server.stored.message))
    })
})

describe('chat delta sync — saving', () => {
    async function opened(n = 60) {
        const server = fakeServer(chatOf(n))
        const sync = createChatDeltaSync(server.transport, memoryCopies())
        const chat = await sync.fetchChat('char', 0, 'chat')
        return { server, sync, chat: structuredClone(chat)! }
    }
    const lastSave = (server: ReturnType<typeof fakeServer>) => (server.transport.saveChatContentDelta as any).mock.calls.at(-1)

    test('appended messages go out alone and the server ends up with the whole chat', async () => {
        const { server, sync, chat } = await opened()
        chat.message.push(msg(60), msg(61))
        await sync.saveChat('char', 0, 'chat', chat)
        const [, , , body, base] = lastSave(server)
        expect(base.count).toBe(60)
        expect(body.message).toHaveLength(2)
        expect(server.stored).toEqual(chat)
    })

    test('a reroll (last message replaced) sends only from the changed message', async () => {
        const { server, sync, chat } = await opened()
        chat.message[59] = msg(59, 'rerolled answer')
        await sync.saveChat('char', 0, 'chat', chat)
        const [, , , body, base] = lastSave(server)
        expect(base.count).toBe(59)
        expect(body.message.map((m: any) => m.data)).toEqual(['rerolled answer'])
        expect(server.stored).toEqual(chat)
    })

    test('deleting and editing older messages still leaves the server identical to the client', async () => {
        const { server, sync, chat } = await opened()
        chat.message.splice(10, 5)
        chat.message[2] = msg(2, 'edited early message')
        chat.scriptstate = { hp: 3 }
        await sync.saveChat('char', 0, 'chat', chat)
        expect(lastSave(server)[4].count).toBe(2)
        expect(server.stored).toEqual(chat)
    })

    test('a server that changed underneath (another device) gets a full save instead', async () => {
        const { server, sync, chat } = await opened()
        server.stored = { ...server.stored, message: server.stored.message.map((m: any, i: number) => (i === 0 ? msg(0, 'other device') : m)) }
        chat.message.push(msg(60))
        await sync.saveChat('char', 0, 'chat', chat)
        const calls = (server.transport.saveChatContentDelta as any).mock.calls
        expect(calls.at(-2)[4].count).toBe(60)
        expect(calls.at(-1)[4]).toBeNull()
        expect(server.stored).toEqual(chat)
    })

    test('a chat never loaded from the server is saved in full, then as deltas', async () => {
        const server = fakeServer({ ...chatOf(0) })
        const sync = createChatDeltaSync(server.transport, memoryCopies())
        const chat = chatOf(3)
        await sync.saveChat('char', 0, 'chat', chat)
        expect(lastSave(server)[4]).toBeNull()
        chat.message.push(msg(3))
        await sync.saveChat('char', 0, 'chat', chat)
        expect(lastSave(server)[4].count).toBe(3)
        expect(server.stored).toEqual(chat)
    })

    test('clearing the chat saves in full', async () => {
        const { server, sync, chat } = await opened()
        chat.message = []
        await sync.saveChat('char', 0, 'chat', chat)
        expect(lastSave(server)[4]).toBeNull()
        expect(server.stored.message).toEqual([])
    })
})

describe('chat delta sync — sparse edits', () => {
    async function opened(initial = chatOf(100), supportsEdits = true) {
        const server = fakeServer(initial, supportsEdits)
        const sync = createChatDeltaSync(server.transport, memoryCopies())
        const chat = (await sync.fetchChat('char', 0, 'chat'))!
        const save = () => sync.saveChat('char', 0, 'chat', chat)
        const writes = vi.mocked(server.transport.saveChatContentDelta)
        return { server, sync, chat, save, writes }
    }

    test('early replacements use exact positions, preserve metadata and become the next verified base', async () => {
        const { server, chat, save, writes } = await opened(chatOf(100, { localSetting: 'old', removed: ['old'] }))
        chat.message[0].data = 'first'
        chat.message[53].data = '중간 대사'
        chat.note = 'edited metadata'
        Object.assign(chat, { localSetting: null })
        Reflect.deleteProperty(chat, 'removed')
        await save()
        expect(writes.mock.calls[0][4]).toMatchObject({ count: 100, edits: { positions: [0, 53] } })
        expect(writes.mock.calls[0][3].message).toEqual([chat.message[0], chat.message[53]])
        expect(server.stored).toStrictEqual(chat)
        chat.message[40].data = 'second edit'
        await save()
        expect(writes.mock.calls[1][4]?.edits?.positions).toEqual([40])
        expect(server.stored).toStrictEqual(chat)

        chat.message.push(msg(100))
        await save()
        expect(writes.mock.calls[2][4]).toMatchObject({ count: 100 })
        expect(writes.mock.calls[2][4]).not.toHaveProperty('edits')
        expect(writes.mock.calls[2][3].message).toEqual([msg(100)])
        expect(server.stored).toStrictEqual(chat)
    })

    test('an independent stub change neither conflicts nor gets reverted by a stale body', async () => {
        const { server, chat, save, writes } = await opened()
        const stub = { name: 'renamed', lastDate: Date.now(), folderId: 'another', modules: ['mod-a'] }
        Object.assign(server.stored, stub)
        chat.message[5].data = 'local edit'
        await save()
        expect(writes.mock.calls[0][4]?.edits?.positions).toEqual([5])
        expect(server.stored).toStrictEqual({ ...chat, ...stub })
    })

    test('sparse saves preserve explicit nulls, removals and nested nulls even when the wire fingerprint stays equal', async () => {
        const initial = chatOf(100)
        initial.message[53].data = '긴 대사'.repeat(100)
        initial.message[53].extra = [{ clear: null }, {}]
        initial.message[71].clear = null
        const { chat, save, writes, server } = await opened(initial)
        const rows = chat.message as any[]
        rows[0].data = 'early edit'
        rows[20].clear = null
        rows[53].extra = [{}, { clear: null }]
        delete rows[71].clear
        await save()
        expect(writes.mock.calls[0][4]?.edits?.positions).toEqual([0, 20, 53, 71])
        expect(server.stored).toStrictEqual(chat)
        rows[0].data += ' again'
        await save()
        expect(writes.mock.calls[1][4]?.edits?.positions).toEqual([0])
        delete rows[53].extra[1].clear
        await save()
        expect(writes.mock.calls[2][4]?.edits?.positions).toEqual([53])
        expect(server.stored).toStrictEqual(chat)
    })

    test('reused copies and fetched tails track nullable fields by position in the full chat', async () => {
        const initial = chatOf(100)
        initial.message[20].clear = null
        initial.message[61].clear = null
        const server = fakeServer(initial, true)
        const copy = structuredClone({ ...initial, message: initial.message.slice(0, 60) })
        const exact = messageFingerprints(copy.message)
        exact[20] = hash64(JSON.stringify({ chatId: 'm20', clear: null, data: 'message 20', role: 'user', time: 20 }))
        const sync = createChatDeltaSync(server.transport, {
            ...memoryCopies(),
            getEntry: async () => ({ chat: copy, fingerprints: exact }),
        })
        const chat = (await sync.fetchChat('char', 0, 'chat'))!
        expect((await vi.mocked(server.transport.fetchChatContentDelta).mock.results[0].value)?.deltaBase).toBe(60)
        chat.message[0].data = 'edited'
        delete (chat.message[61] as any).clear
        await sync.saveChat('char', 0, 'chat', chat)
        expect(vi.mocked(server.transport.saveChatContentDelta).mock.calls[0][4]?.edits?.positions).toEqual([0, 61])
        expect(server.stored).toStrictEqual(chat)
    })

    test('exact cached fingerprints reject a null-only remote change and still allow a normal append', async () => {
        const server = fakeServer(chatOf(100), true)
        let entry: { chat: any, fingerprints?: string[] } | null = null
        const sync = createChatDeltaSync(server.transport, {
            get: async () => null,
            getEntry: async () => structuredClone(entry),
            put: async (_key, chat, fingerprints) => { entry = { chat, fingerprints } },
        })
        const fetch = vi.mocked(server.transport.fetchChatContentDelta)
        await sync.fetchChat('char', 0, 'chat')
        server.stored.message[10].extra = { nested: null }
        expect(await sync.fetchChat('char', 0, 'chat')).toStrictEqual(server.stored)
        expect((await fetch.mock.results[1].value)?.deltaBase).toBeNull()
        const latest = (await sync.fetchChat('char', 0, 'chat'))!
        expect((await fetch.mock.results[2].value)?.deltaBase).toBe(100)
        latest.message.push(msg(100))
        await sync.saveChat('char', 0, 'chat', latest)
        expect(vi.mocked(server.transport.saveChatContentDelta)).toHaveBeenCalledTimes(1)
        expect(server.stored).toStrictEqual(latest)
    })

    test.each(['old server', 'reorder', 'duplicate id', 'missing id', 'append', 'delete', 'tail', 'bulk'] as const)(
        'ordinary transfer still handles %s', async (kind) => {
            const initial = chatOf(100)
            if (kind === 'duplicate id') initial.message[65].chatId = initial.message[43].chatId
            if (kind === 'missing id') delete initial.message[39].chatId
            const { server, chat, save, writes } = await opened(initial, kind !== 'old server')
            const rows = chat.message
            if (kind === 'tail') rows[99].data = 'reroll'
            else if (kind === 'bulk') for (let i = 5; i < 38; i++) rows[i].data = 'edited'
            else if (kind === 'reorder') [rows[5], rows[6]] = [rows[6], rows[5]]
            else if (kind === 'append') rows.push(msg(100))
            else if (kind === 'delete') rows.splice(5, 1)
            else rows[5].data = 'edit'
            await save()
            expect(writes).toHaveBeenCalledTimes(1)
            expect(writes.mock.calls[0][4]?.edits).toBeUndefined()
            expect(server.stored).toStrictEqual(chat)
        }
    )

    test.each(['tail', 'append', 'metadata', 'null field'] as const)('a concurrent %s change cannot be overwritten by a fallback or queued save', async (kind) => {
        const { server, sync, chat, save, writes } = await opened(chatOf(100, { localSetting: null }))
        if (kind === 'tail') server.stored.message[98].data = 'other device'
        if (kind === 'append') server.stored.message.push(msg(100))
        if (kind === 'metadata') delete server.stored.localSetting
        if (kind === 'null field') server.stored.message[2].clear = null
        const remote = structuredClone(server.stored)
        chat.message[2].data = 'local change'
        const first = save()
        chat.message.push(msg(100, 'queued append'))
        const next = save()
        await Promise.all([expect(first).rejects.toThrow(/changed on the server/), expect(next).rejects.toThrow(/changed on the server/)])
        expect(writes).toHaveBeenCalledTimes(1)
        expect(server.stored).toStrictEqual(remote)
        const refreshed = (await sync.fetchChat('char', 0, 'chat'))!
        refreshed.message[2].data = 'resolved edit'
        await sync.saveChat('char', 0, 'chat', refreshed)
        expect(server.stored).toStrictEqual(refreshed)
    })

    test.each([false, true])('a late GET cannot overwrite a newer save or clear a conflict (conflict = %s)', async (conflict) => {
        const server = fakeServer(chatOf(100), true)
        const copies = memoryCopies()
        const sync = createChatDeltaSync(server.transport, copies)
        const chat = (await sync.fetchChat('char', 0, 'chat'))!
        const old = structuredClone(chat)
        const get = vi.mocked(server.transport.fetchChatContentDelta)
        const put = vi.spyOn(copies, 'put')
        let release!: () => void
        const gate = new Promise<void>(resolve => { release = resolve })
        get.mockImplementationOnce(async () => {
            await gate
            return { chat: old, deltaBase: null, editVersion: '0'.repeat(64) }
        })
        const late = sync.fetchChat('char', 0, 'chat')
        await settle()
        expect(get).toHaveBeenCalledTimes(2)
        if (conflict) server.stored.message[98].data = 'remote edit'
        chat.message[4].data = 'local edit'
        const save = () => sync.saveChat('char', 0, 'chat', chat)
        if (conflict) await expect(save()).rejects.toBeInstanceOf(ChatEditConflictError)
        else await save()
        release()
        expect(await late).toBeNull()
        expect(put).not.toHaveBeenCalled()
        const writes = vi.mocked(server.transport.saveChatContentDelta)
        chat.message[8].data = 'next edit'
        if (conflict) {
            await expect(save()).rejects.toBeInstanceOf(ChatEditConflictError)
            expect(writes).toHaveBeenCalledTimes(1)
            expect(server.stored.message[98].data).toBe('remote edit')
        } else {
            await save()
            expect(writes.mock.calls[1][4]?.edits?.positions).toEqual([8])
            expect(server.stored).toStrictEqual(chat)
        }
    })

    test('a fetch started during a pending save waits for the new baseline', async () => {
        const { server, sync, chat, save, writes } = await opened()
        const original = writes.getMockImplementation()!
        let release!: () => void
        const gate = new Promise<void>(resolve => { release = resolve })
        writes.mockImplementationOnce(async (...args) => {
            await gate
            return original(...args)
        })
        chat.message[4].data = 'newer'
        const pending = save()
        const read = sync.fetchChat('char', 0, 'chat')
        await settle()
        expect(server.transport.fetchChatContentDelta).toHaveBeenCalledTimes(1)
        release()
        await pending
        expect(await read).toEqual(chat)
    })

    test('a downgraded server gets the current suffix after a rejected PATCH', async () => {
        const { server, chat, save, writes } = await opened()
        chat.message[2].data = 'change'
        writes.mockImplementationOnce(async () => {
            chat.message[1].data = 'edited during the request'
            return 'unsupported'
        })
        await save()
        expect(writes.mock.calls[0][4]?.edits?.positions).toEqual([2])
        expect(writes.mock.calls[1][4]?.count).toBe(1)
        expect(writes.mock.calls[1][4]?.edits).toBeUndefined()
        expect(server.stored).toStrictEqual(chat)
    })

    test('a failed edit can be retried without advancing the base', async () => {
        const { server, chat, save, writes } = await opened()
        chat.message[28].data = 'try again'
        writes.mockRejectedValueOnce(new Error('offline'))
        await expect(save()).rejects.toThrow('offline')
        await save()
        expect(writes.mock.calls[1][4]).toEqual(writes.mock.calls[0][4])
        expect(server.stored).toStrictEqual(chat)
    })

    test('the first full acknowledgement enables up to 32 replacements on a newly created chat', async () => {
        const server = fakeServer(chatOf(0), true)
        const sync = createChatDeltaSync(server.transport, memoryCopies())
        const chat = chatOf(100)
        await sync.saveChat('char', 0, 'chat', chat)
        for (let i = 0; i < 32; i++) chat.message[i * 3].data = 'new ' + i
        await sync.saveChat('char', 0, 'chat', chat)
        const writes = vi.mocked(server.transport.saveChatContentDelta).mock.calls
        expect(writes[0][4]).toBeNull()
        expect(writes[1][4]?.edits?.positions).toHaveLength(32)
        expect(writes[1][3].message).toHaveLength(32)
        expect(server.stored).toStrictEqual(chat)
    })

    test('evicting old fingerprints cannot erase an unresolved conflict', async () => {
        const { server, sync, chat, save, writes } = await opened()
        chat.message[3].data = 'edited'
        server.stored.message[99].data = 'remote edit'
        await expect(save()).rejects.toThrow(/changed on the server/)
        for (let i = 0; i < 65; i++) await sync.fetchChat('another-' + i, 0, 'chat')
        await expect(save()).rejects.toThrow(/changed on the server/)
        expect(writes).toHaveBeenCalledTimes(1)
        expect(server.stored.message[99].data).toBe('remote edit')
    })
})

describe('chat delta sync — save ordering', () => {
    // A slow earlier save (a plugin writing an unopened chat) must not land
    // after a newer one (the autosave after the user opened and edited it).
    test('saves of the same chat reach the server in call order', async () => {
        const server = fakeServer(chatOf(3))
        const order: string[] = []
        let releaseFirst!: () => void
        const firstGate = new Promise<void>((r) => { releaseFirst = r })
        const save = server.transport.saveChatContentDelta as any
        const real = save.getMockImplementation()
        save.mockImplementation(async (a: any, i: any, c: any, chat: any, base: any) => {
            if (chat.note === 'older') await firstGate
            const out = await real(a, i, c, chat, base)
            order.push(chat.note)
            return out
        })
        const sync = createChatDeltaSync(server.transport, memoryCopies())
        const older = sync.saveChat('char', 0, 'chat', chatOf(3, { note: 'older' }))
        const newer = sync.saveChat('char', 0, 'chat', chatOf(4, { note: 'newer' }))
        await settle()
        expect(save).toHaveBeenCalledTimes(1)
        releaseFirst()
        await Promise.all([older, newer])
        expect(order).toEqual(['older', 'newer'])
        expect(server.stored.note).toBe('newer')
        expect(server.stored.message).toHaveLength(4)
    })

    test('a failed save does not block the next one, and other chats are not queued behind it', async () => {
        const server = fakeServer(chatOf(3))
        const save = server.transport.saveChatContentDelta as any
        const real = save.getMockImplementation()
        save.mockImplementationOnce(async () => { throw new Error('network') })
        const sync = createChatDeltaSync(server.transport, memoryCopies())
        const failed = sync.saveChat('char', 0, 'chat', chatOf(3, { note: 'failed' }))
        const next = sync.saveChat('char', 0, 'chat', chatOf(3, { note: 'next' }))
        await expect(failed).rejects.toThrow('network')
        await next
        expect(server.stored.note).toBe('next')

        let release!: () => void
        const gate = new Promise<void>((r) => { release = r })
        save.mockImplementation(async (a: any, i: any, c: any, chat: any, base: any) => {
            if (c === 'slow') await gate
            return real(a, i, c, chat, base)
        })
        const slow = sync.saveChat('char', 0, 'slow', chatOf(1))
        await sync.saveChat('char', 0, 'chat', chatOf(3, { note: 'unblocked' }))
        expect(server.stored.note).toBe('unblocked')
        release()
        await slow
    })
})
