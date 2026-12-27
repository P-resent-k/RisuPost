import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Database } from '../storage/database.svelte'
import { stubToPlaceholder } from '../storage/chatStorage'
import { RisuSavePatcher } from '../storage/risuSave'
import { DataEpoch } from './dataEpoch'
import { installRoomUpdates, updateHome } from './homeUpdate'

const api = vi.hoisted(() => ({ send: vi.fn(), tag: 'old', hydrating: false }))
vi.mock('../storage/database.svelte', () => ({}))
vi.mock('../globalApi.svelte', () => ({ forageStorage: { realStorage: null } }))
vi.mock('../storage/forageStorage', () => ({
    forageStorage: { getDbEtag: () => api.tag, setDbEtag: (value: string) => { api.tag = value } },
}))
vi.mock('./deviceSyncStatus.svelte', () => ({ syncApiWithDeadline: api.send }))
vi.mock('../storage/chatStorage', async importOriginal => ({
    ...await importOriginal<typeof import('../storage/chatStorage')>(),
    isHydrating: () => api.hydrating,
}))
vi.mock('./dataEpoch', async importOriginal => {
    const actual = await importOriginal<typeof import('./dataEpoch')>()
    return { ...actual, dataEpoch: new actual.DataEpoch() }
})
import { dataEpoch } from './dataEpoch'

const stub = (id: string, name: string) => ({ id, name, _stub: true as const, modules: ['a'], lastDate: 120 })
const edits = [
    { chaId: 'owner', stub: stub('a', 'first'), lastInteraction: 99 },
    { chaId: 'owner', stub: stub('b', 'second'), lastInteraction: 99 },
]
async function setup() {
    const db = {
        characters: [{ chaId: 'owner', lastInteraction: 18, chats: ['a', 'b'].map(id => stubToPlaceholder(stub(id, id))) }],
        modules: [], botPresets: [], username: 'local', statics: { messages: 5, imports: 1 },
    } as unknown as Database
    const patcher = new RisuSavePatcher()
    await patcher.init(db)
    return { db, patcher, owner: db.characters[0], before: patcher.baselineDb() }
}
beforeEach(() => {
    api.send.mockReset()
    api.tag = 'old'
    api.hydrating = false
    Object.assign(dataEpoch, new DataEpoch())
    dataEpoch.database('11')
    dataEpoch.observe(12)
})

describe('room updates on an idle device', () => {
    it('moves both outlines and hashes as a single revision, isolated from later edits', async () => {
        const { db, owner, patcher, before } = await setup()
        expect(installRoomUpdates(db, patcher, edits, { messages: 6, imports: 1 })).toBe(true)
        expect(db.statics.messages).toBe(6)
        expect(before.statics.messages).toBe(5)
        expect(owner.chats.map(c => c.name)).toEqual(['first', 'second'])
        expect(owner.lastInteraction).toBe(99)
        expect(before.characters[0].chats[0].name).toBe('a')
        expect(before.characters[0].lastInteraction).toBe(18)
        expect(patcher.acceptRoomOutlines(before, new Map([[0, before.characters[0]]]))).toBe(false)
        const fresh = new RisuSavePatcher()
        await fresh.init(db)
        expect(patcher.hash()).toEqual(fresh.hash())
        const dirty = { character: ['owner'], chat: [] as [string, string][], root: true, botPreset: false,
            plugins: false, modules: false, pluginCustomStorage: false }
        expect((await patcher.set(db, dirty)).patch).toHaveLength(0)
        owner.chats[0].modules.push('local')
        expect(patcher.baselineDb().characters[0].chats[0].modules).toEqual(['a'])
        expect((await patcher.set(db, dirty)).patch).toHaveLength(1)
    })

    it('does not mask a local edit or apply arbitrary setting changes with a reply', async () => {
        const { db, patcher, before } = await setup()
        for (const counters of [{ messages: -1, imports: 1 }, { messages: 5, imports: 3 },
            { messages: 5.1, imports: 1 }, { messages: 6, imports: 1, extra: true }]) {
            expect(installRoomUpdates(db, patcher, edits, counters)).toBe(false)
        }
        db.statics.messages++
        expect(installRoomUpdates(db, patcher, edits, { messages: 7, imports: 1 })).toBe(false)
        expect(patcher.baselineDb()).toBe(before)
        expect(db.statics.messages).toBe(6)
    })

    it.each(['hydrated', 'in flight', 'duplicate', 'edited', 'messages', 'id', 'date', 'name', 'unknown', 'twice'])(
        'declines the entire batch when the second room is unsafe (%s)', async reason => {
            const { db, owner, patcher, before } = await setup()
            const batch = structuredClone(edits)
            const chat = owner.chats[1]
            if (reason === 'hydrated') delete chat._placeholder
            if (reason === 'in flight') api.hydrating = true
            if (reason === 'duplicate') owner.chats.push({ ...chat })
            if (reason === 'edited') chat.note = 'not yet saved'
            if (reason === 'messages') Object.assign(batch[1].stub, { message: [] })
            if (reason === 'id') batch[1].stub.id = 'other'
            if (reason === 'date') batch[1].lastInteraction = NaN
            if (reason === 'name') chat.name = 'local'
            if (reason === 'unknown') Object.assign(batch[1].stub, { note: 'unexpected' })
            if (reason === 'twice') batch[1].stub.id = 'a'
            expect(installRoomUpdates(db, patcher, batch)).toBe(false)
            expect(owner.chats[0].name).toBe('a')
            expect(owner.lastInteraction).toBe(18)
            expect(patcher.baselineDb()).toBe(before)
        })

    it('acknowledges only after installation and never accepts an out-of-order receipt', async () => {
        const { db, patcher, owner } = await setup()
        api.send.mockResolvedValueOnce({ ok: true, data: { ok: true, rooms: edits, epoch: 12, tag: 'rev-a' } })
            .mockImplementationOnce(async (_route, deadline, body) => {
                expect(deadline).toBe(1_500)
                expect(body).toEqual({ from: 'old', epoch: 12, accepted: 'rev-a' })
                expect(api.tag).toBe('rev-a')
                expect(owner.chats[0].name).toBe('first')
                expect(dataEpoch.isLoaded(12)).toBe(false)
                return { ok: true, data: { ok: true } }
            })
        expect(await updateHome(db, patcher, 12, () => true)).toBe(true)
        expect(dataEpoch.isLoaded(12)).toBe(true)
        expect(await updateHome(db, patcher, 12, () => true)).toBe(false)
        expect(api.send).toHaveBeenCalledTimes(2)
    })

    it.each(['dirty', 'newer', 'etag', 'rejected'])('falls back on a concurrent change (%s)', async reason => {
        const { db, patcher, owner } = await setup()
        let clean = true
        api.send.mockImplementationOnce(async () => {
            if (reason === 'dirty') clean = false
            if (reason === 'newer') dataEpoch.observe(13)
            if (reason === 'etag') api.tag = 'other'
            return { ok: true, data: { ok: true, rooms: edits, epoch: 12, tag: 'rev-a' } }
        }).mockResolvedValueOnce({ ok: true, data: { ok: false } })
        expect(await updateHome(db, patcher, 12, () => clean)).toBe(false)
        expect(dataEpoch.isLoaded(12)).toBe(false)
        if (reason !== 'rejected') {
            expect(owner.chats[0].name).toBe('a')
            expect(api.send).toHaveBeenCalledTimes(1)
        }
    })
})
