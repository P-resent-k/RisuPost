// 0.8.5 review #5: a plugin hook that chat A's send awaits writes chat B
// while B is generating. A holds the send lock until the hook returns, so B
// cannot end meanwhile: the write must be queued, not awaited (it used to
// hold both sends until the 15-minute wait limit).
import { beforeEach, describe, expect, it, vi } from 'vitest'

const DBState = { db: { characters: [] as any[] } }
vi.mock('../stores.svelte', async () => {
    const { writable } = await import('svelte/store')
    return { DBState, selectedCharID: writable(0) }
})
vi.mock('../storage/database.svelte', () => ({ normalizeChat: (c: any) => c }))
vi.mock('../storage/chatStorage', () => ({ fetchChatFromServer: vi.fn(), saveChatToServer: vi.fn() }))
vi.mock('../globalApi.svelte', () => ({ requestImmediateSave: vi.fn(), trackCharacterForSave: vi.fn(), trackChatForSave: vi.fn() }))
vi.mock('./pluginChatHydration', () => ({
    applyStubFields: (x: any) => x,
    createPluginChatHydrator: () => ({ invalidate: vi.fn() }),
    isPlaceholderChat: () => false,
    isUntouchedPlaceholderBody: () => false,
    mergePluginChat: (incoming: any) => ({ chat: incoming, outcome: 'changed' }),
    mergePluginChats: (chats: any[]) => ({ chats, entries: [] }),
    protectGeneratedMessages: (incoming: any[]) => incoming,
}))

const gen = await import('../process/generationState')
const pin = await import('../process/generationPin')
const { applyChatAfterGeneration, applyPluginChatWrite, applyPluginCharacterWrite, mergePluginCharactersArray } = await import('./pluginChatAccess.svelte')
const { assignBootCharacterIds, notePluginCharacterAccess } = await import('../storage/bootCharacterIds')

beforeEach(() => {
    gen.generationStates.set(new Map())
    gen.endAllGenerations()
    DBState.db.characters = [
        { chaId: 'A', chatPage: 0, chats: [{ id: 'a1', message: [] }] },
        { chaId: 'B', chatPage: 0, chats: [{ id: 'b1', message: [{ role: 'user', data: 'old' }] }] },
    ]
})

describe('character IDs after startup plugins', () => {
    it('does not traverse a clean reactive list a second time', () => {
        const checked = assignBootCharacterIds(DBState.db.characters)
        const guarded = new Proxy(DBState.db.characters, {
            get(target, key) {
                if (key !== 'length') throw new Error('Touched a reactive character on an unchanged boot')
                return target.length
            },
        })
        expect(assignBootCharacterIds(guarded, checked)).toBe(checked)
    })

    it('repairs same-length setDatabase replacements even with no matching old IDs', () => {
        const checked = assignBootCharacterIds(DBState.db.characters)
        const replacement: any[] = [
            { firstMsgIndex: 3, chats: [{ message: [] }] },
            { chaId: 'new', chats: [{ id: 'new', message: [] }] },
        ]
        const track = mergePluginCharactersArray(replacement)
        DBState.db.characters = replacement
        track()
        assignBootCharacterIds(DBState.db.characters, checked)
        expect(replacement[0].chats[0]).toMatchObject({ fmIndex: 3, localLore: [] })
        const ids = replacement.flatMap(c => [c.chaId, c.chats[0].id])
        expect(ids.every(Boolean)).toBe(true)
        expect(new Set(ids).size).toBe(4)
    })

    it('keeps the target slot ID when a V3 chat write copies a sibling during startup', async () => {
        const { saveChatToServer } = await import('../storage/chatStorage')
        const rooms = DBState.db.characters[1].chats
        rooms.push({ id: 'b2', message: [{ role: 'user', data: 'keep this room' }] })
        const checked = assignBootCharacterIds(DBState.db.characters)
        await applyPluginChatWrite(1, 0, { id: 'b2', message: [{ role: 'user', data: 'copy' }] })
        expect(rooms.map((r: any) => r.id)).toEqual(['b1', 'b2'])
        expect(rooms[1].message[0].data).toBe('keep this room')
        expect(saveChatToServer).toHaveBeenLastCalledWith('B', 0, 'b1', expect.objectContaining({ id: 'b1' }))
        const rechecked = assignBootCharacterIds(DBState.db.characters, checked)
        expect(rechecked).not.toBe(checked)
        await applyPluginChatWrite(1, 0, { id: 'a1', message: [] })
        assignBootCharacterIds(DBState.db.characters, rechecked)
        expect(rooms[0].id).not.toBe('a1')
        expect(DBState.db.characters[0].chats[0].id).toBe('a1')
    })

    it('repairs a setCharacter write and a nested live V2 edit without changing existing IDs', () => {
        const checked = assignBootCharacterIds(DBState.db.characters)
        applyPluginCharacterWrite(1, { chaId: 'B', chats: [{ id: 'a1', message: [] }] })
        const repaired = assignBootCharacterIds(DBState.db.characters, checked)
        const [first, second] = DBState.db.characters
        expect(first.chats[0].id).toBe('a1')
        expect(second.chats[0].id).toBeTruthy()
        expect(second.chats[0].id).not.toBe('a1')
        notePluginCharacterAccess()
        first.chats.push({ message: [] })
        assignBootCharacterIds(DBState.db.characters, repaired)
        expect(first.chats[1].id).toBeTruthy()
        expect(first.chats[1].id).not.toBe('a1')
    })
})

describe('plugin chat write from another send\'s hook', () => {
    it('does not wait for the generating chat; applies once it ends', async () => {
        gen.startGeneration('a1', 'gen-a')
        gen.startGeneration('b1', 'gen-b')
        gen.setPluginHookScopeProvider(() => 'a1') // A's send holds the lock
        let returned = false
        try {
            await gen.runAwaitedPluginHook(async () => {
                await Promise.race([
                    applyChatAfterGeneration('B', 'b1', { id: 'b1', message: [{ role: 'user', data: 'new' }] } as any).then(() => { returned = true }),
                    new Promise((r) => setTimeout(r, 50)),
                ])
            })
        } finally {
            gen.setPluginHookScopeProvider(null)
        }
        expect(returned).toBe(true)
        // Held until B's reply ends.
        expect(DBState.db.characters[1].chats[0].message[0].data).toBe('old')
        gen.endGeneration('b1')
        await new Promise((r) => setTimeout(r, 10))
        expect(DBState.db.characters[1].chats[0].message[0].data).toBe('new')
        gen.endGeneration('a1')
    })
})

// 0.8.5 third review, defect 4: an output handler of chat A's send awaits;
// Stop force-releases A; when the handler wakes, its setChatToIndex /
// setChar (indices from "the current character", which no longer means A)
// must be refused, not written over another chat.
describe('plugin writes from a hook of a force-released send', () => {
    it('are refused; the same write outside any hook still applies', async () => {
        pin.resetGenerationPins()
        const A = { ref: { chaId: 'A', chatId: 'a1' }, at: { charIndex: 0, chatIndex: 0 } }
        const handler = { resolve: () => {} }
        const waitHandler = new Promise<void>((r) => { handler.resolve = r })
        let late: unknown = 'not called'
        gen.startGeneration('a1', 'gen-a')
        pin.tagLaneGeneration(A.ref, A.at, 'gen-a')
        const runA = pin.runPinned(A.ref, A.at, undefined, async () => {
            await gen.runAwaitedPluginHook(async () => {
                await waitHandler
                late = await applyPluginChatWrite(1, 0, { id: 'b1', message: [{ role: 'user', data: 'from A handler' }] }).then(() => 'wrote', (e) => e)
            })
        }).catch(() => undefined)
        await new Promise((r) => setTimeout(r, 0))
        gen.stopGeneration('a1', { graceMs: 0 })
        await new Promise((r) => setTimeout(r, 5))
        handler.resolve()
        await runA
        expect(late).toBeInstanceOf(pin.LaneReleasedError)
        expect(DBState.db.characters[1].chats[0].message[0].data).toBe('old')
        gen.endAllGenerations()
        pin.resetGenerationPins()
    })
})
