import { beforeEach, expect, it, vi } from 'vitest'
import { patchPluginDatabase } from './pluginDatabasePatch'
import * as storage from '../pluginStorageStore'
import { trackCharacterForSave, trackChatForSave } from 'src/ts/globalApi.svelte'
import { isChatGenerating, isInAwaitedPluginHook } from 'src/ts/process/generationState'

vi.mock('../pluginStorageStore', () => ({ getItem: vi.fn(), setItemSync: vi.fn(), storageWriteRevision: vi.fn(() => 0) }))
vi.mock('src/ts/process/generationPin', () => ({ assertPluginWriteAllowed: vi.fn() }))
vi.mock('src/ts/process/generationState', () => ({ chatGenKey: (id: string) => id, isChatGenerating: vi.fn(() => false), isInAwaitedPluginHook: vi.fn(() => false) }))
vi.mock('src/ts/globalApi.svelte', () => ({ trackCharacterForSave: vi.fn(), trackChatForSave: vi.fn() }))

function setup() {
    const db = {
        characters: [{
            chaId: 'alice', name: 'Alice', additionalAssetManifest: { id: 'asset' },
            chats: [{ id: 'current', message: [] }, { id: 'other', message: [{ data: 'before' }] }, { id: 'lazy', _placeholder: true }],
        }],
        temperature: 30, pluginCustomStorage: {}, plugins: [],
    }
    const run = (ops: unknown[]) => patchPluginDatabase(() => db as never, ops, Object.keys(db))
    return { db, run }
}
beforeEach(() => vi.clearAllMocks())

it('tracks non-selected chats and writes only touched storage keys', async () => {
    const { db, run } = setup()
    const original = { one: 1, two: 2 }
    vi.mocked(storage.getItem).mockResolvedValue(original)
    await run([
        { op: 'test', path: ['characters', 0, 'chaId'], value: 'alice' },
        { op: 'replace', path: ['characters', 0, 'chats', 1, 'message', 0, 'data'], value: 'after' },
        { op: 'replace', path: ['pluginCustomStorage', 'test', 'one'], value: 3 },
        { op: 'replace', path: ['temperature'], value: 55 },
    ])
    expect(db.temperature).toBe(55)
    expect(db.characters[0].chats[1].message?.[0].data).toBe('after')
    expect(trackCharacterForSave).toHaveBeenCalledWith('alice')
    expect(trackChatForSave).toHaveBeenCalledWith('alice', 'other')
    expect(db.pluginCustomStorage).toEqual({})
    expect(original.one).toBe(1)
    expect(storage.setItemSync).toHaveBeenCalledExactlyOnceWith('test', { one: 3, two: 2 })
})

it.each([
    ['plugins'],
    ['characters', 0, 'chats', 2, 'message'],
    ['characters', 0, 'additionalAssets'],
    ['characters', 0, 'additionalAssetManifest'],
    ['characters', 0, 'chats'],
    ['pluginCustomStorage'],
].map(path => ({ path })))('rejects an unsafe replacement without committing other writes ($path)', async ({ path }) => {
    const { db, run } = setup()
    await expect(run([
        { op: 'replace', path: ['temperature'], value: 90 },
        { op: 'replace', path: ['pluginCustomStorage', 'test'], value: 'x' },
        { op: 'replace', path, value: [] },
    ])).rejects.toThrow()
    expect(db.temperature).toBe(30)
    expect(storage.setItemSync).not.toHaveBeenCalled()
    expect(trackCharacterForSave).not.toHaveBeenCalled()
})

it('tests the live character identity after reading server data', async () => {
    const { db, run } = setup()
    vi.mocked(storage.getItem).mockImplementationOnce(async () => {
        db.characters[0].chaId = 'bob'
        return { one: 1 }
    })
    await expect(run([
        { op: 'replace', path: ['pluginCustomStorage', 'test', 'one'], value: 2 },
        { op: 'replace', path: ['characters', 0, 'name'], value: 'stale' },
        { op: 'test', path: ['characters', 0, 'chaId'], value: 'alice' },
    ])).rejects.toThrow('test failed')
    expect(db.characters[0].name).toBe('Alice')
    expect(storage.setItemSync).not.toHaveBeenCalled()
})

it('does not overwrite a concurrent plugin storage write or partially apply the patch', async () => {
    const { db, run } = setup()
    vi.mocked(storage.storageWriteRevision).mockReturnValueOnce(3).mockReturnValueOnce(4)
    vi.mocked(storage.getItem).mockResolvedValueOnce({ x: 0 })
    await expect(run([
        { op: 'replace', path: ['temperature'], value: 99 },
        { op: 'replace', path: ['pluginCustomStorage', 'nested', 'x'], value: 1 },
    ])).rejects.toThrow('storage changed')
    expect(db.temperature).toBe(30)
    expect(storage.setItemSync).not.toHaveBeenCalled()
})

it('guards streamed replies and permits the hook awaited by that generation', async () => {
    const { db, run } = setup()
    const ops = [{ op: 'replace', path: ['characters', 0, 'chats', 1, 'message', 0, 'data'], value: 'next' }]
    vi.mocked(isChatGenerating).mockReturnValueOnce(true).mockReturnValueOnce(true)
    await expect(run(ops)).rejects.toThrow('generating chat')
    expect(db.characters[0].chats[1].message?.[0].data).toBe('before')
    expect(trackChatForSave).not.toHaveBeenCalled()
    vi.mocked(isInAwaitedPluginHook).mockReturnValueOnce(true)
    await expect(run(ops)).resolves.toBe(true)
    expect(db.characters[0].chats[1].message?.[0].data).toBe('next')
    expect(trackChatForSave).toHaveBeenCalledExactlyOnceWith('alice', 'other')
})
