import { describe, expect, it, vi } from 'vitest'
import type { Database } from '../storage/databaseTypes'
import { DATABASE, memoryFile, type Archive } from './files'
function archiveFor(raw: unknown, media: Record<string, Uint8Array>): Archive {
    const files = { [DATABASE]: new TextEncoder().encode(JSON.stringify(raw)), ...media }
    return { name: 'synthetic', files: new Map(Object.entries(files).map(([name, body]) => [name, memoryFile(body)])) }
}
import { Attachments } from './media'
import { openArchive } from './open'
import { groupKeys, prepare, type Choice, type Context, type Receipt } from './prepare'
import { insert, mayUndo, undoScope, removeReceipt, verify } from './commit'
import { sourceOf } from '../postTools/sceneSources'

function target(): Database {
    return {
        characters: [
            {
                chaId: 'existing',
                name: '하나',
                chats: [{ id: 'e1', name: 'E', message: [{ data: 'old', role: 'char', chatId: 'prior' }] }],
                chatPage: 0
            }
        ],
        characterOrder: ['existing'],
        botPresets: [{ name: '유지', id: 'old', openAIKey: 'local' }],
        botPresetsId: 0,
        themePresets: [{ name: '기본' }],
        themePresetsId: 0,
        loreBook: [{ name: '유지', data: [] }],
        loreBookPage: 0,
        personas: [{ name: '유지' }],
        selectedPersona: 0,
        modules: [],
        enabledModules: []
    } as unknown as Database
}
const img = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+pUy0AAAAASUVORK5CYII='
const png = new Uint8Array(Buffer.from(img, 'base64'))
const inlay = 'deaba940-1f3c-45cc-b98d-61d3427b240b'
const item = {
    role: 'char' as const,
    chatId: 'm1',
    data: '첫째. {{inlay::' + inlay + '}}',
    time: 100,
    swipes: ['첫째', '둘째'],
    swipeId: 0
}
const source = {
    openAIKey: 'private',
    pluginCustomStorage: { opaque: 'private' },
    characters: [
        {
            name: '하나',
            chaId: 'oldId',
            chatPage: 0,
            firstMessage: '안녕 {{user}}',
            image: 'assets/portrait.png',
            triggerscript: [{ code: 'private' }],
            chatBranches: { branch: { parentId: 'first', fromMsgId: 'm1' } },
            chats: [
                {
                    id: 'first',
                    name: '일',
                    message: [item],
                    note: '비고',
                    bookmarks: ['m1'],
                    bookmarkNames: { m1: '표시' },
                    modules: ['m'],
                    bindedPersona: 'p',
                    postArt: { items: [{ source: sourceOf(item), attached: true, ref: '{{inlay::' + inlay + '}}' }] },
                    modelBinding: { key: 'private' }
                },
                { id: 'branch', name: '이', message: [{ role: 'user', data: '다음', chatId: 'm2' }] },
                { id: 'missing', _stub: true, name: '세번째' }
            ]
        },
        { name: '그룹', type: 'group', chats: [] }
    ],
    modules: [
        {
            name: '모듈',
            id: 'm',
            cjs: 'private',
            trigger: [{ code: 'private' }],
            lowLevelAccess: true,
            icon: 'assets/portrait.png'
        }
    ],
    botPresets: [
        {
            id: 'abc',
            name: '나의 프롬프트',
            openAIKey: 'private',
            proxyKey: 'private',
            forceReplaceUrl: 'private',
            mainPrompt: '보존',
            promptTemplate: [{ type: 'plain', text: '보존', secret: 'private' }]
        }
    ],
    personas: [{ id: 'p', name: '다른 이름', embeddedModule: { code: 'private' } }]
}
const env = (): Context => ({
    signal: new AbortController().signal,
    progress: () => {},
    theme: () => {
        throw new Error('theme')
    },
    lookup: vi.fn(async () => undefined)
})
const testBook = () =>
    openArchive(archiveFor(source, { 'assets/portrait.png': png, ['inlays/' + inlay + '.png']: png }))
const selection = (...ids: string[]): Choice => ({ keys: new Set(ids), copy: false, attach: new Map() })

describe('media retained between review and save', () => {
    it('re-reads uncached files one at a time and rejects an altered source', async () => {
        const book = await testBook()
        const key = 'assets/portrait.png'
        const spy = vi.spyOn(book, 'media')
        const media = new Attachments(book, env().lookup, env().signal, () => {}, 0)
        await media.resolve(key, false)
        const [item] = media.items.values()
        expect(item.size).toBe(png.length)
        expect(await item.read()).toEqual(png)
        expect(spy).toHaveBeenCalledTimes(2)
        book.archive.files.set(key, memoryFile(Uint8Array.from([...png, 1])))
        await expect(item.read()).rejects.toThrow('changed')
    })

    it('never downloads an account file again to write the reviewed bytes', async () => {
        const book = await testBook()
        book.archive.files.delete('assets/portrait.png')
        const fetch = (book.archive.fetchKey = vi.fn(async () => png))
        const media = new Attachments(book, env().lookup, env().signal, () => {}, 0)
        await media.resolve('assets/portrait.png', false)
        expect(await [...media.items.values()][0].read()).toEqual(png)
        expect(fetch).toHaveBeenCalledTimes(1)
    })
})

describe('selective copy', () => {
    it('preserves the chosen text, attachment, metadata and alternatives without importing siblings or private values', async () => {
        const book = await testBook(),
            db = target(),
            before = JSON.stringify(db)
        const choice = selection(book.cards[0].rooms[0].key)
        const plan = await prepare(book, choice, db, [], env())
        expect(JSON.stringify(db)).toBe(before)
        expect(plan.media.items.size).toBe(2)
        expect(plan.unlinked.size).toBe(2)
        expect(plan.excluded).toBe(1)
        insert(db, plan)
        expect(db.characters.map((c) => c.name)).toEqual(['하나', '하나'])
        const c = db.characters[1],
            chat = c.chats[0],
            m = chat.message[0]
        expect(c.chats.length).toBe(1)
        expect(c.chaId).not.toBe('oldId')
        expect(c.firstMessage).toBe('안녕 {{user}}')
        expect(chat.bookmarks).toEqual([m.chatId])
        expect(chat.bookmarkNames[m.chatId]).toBe('표시')
        expect(chat.note).toBe('비고')
        expect(m.time).toBe(100)
        expect(m.swipes).toEqual(['첫째', '둘째'])
        expect(m.data).not.toContain(inlay)
        expect(chat.postArt.items[0].source).toEqual(sourceOf(m))
        expect(m.data).toContain(chat.postArt.items[0].ref)
        expect(JSON.stringify(db)).not.toContain('private')
        expect(verify(db, plan.receipt)).toBe(true)
        expect(mayUndo(db, plan.receipt)).toBe(true)
        chat.isStreaming = true
        expect(mayUndo(db, plan.receipt)).toBe(false)
        chat.isStreaming = false
        expect(mayUndo(db, plan.receipt)).toBe(true)
        const old = m.data
        m.data += '!'
        expect(mayUndo(db, plan.receipt)).toBe(false)
        m.data = old
        removeReceipt(db, plan.receipt)
        expect(JSON.stringify(db)).toBe(before)
    })
    it('imports selected persona links, non-executable modules, remapped branches and safe prompt data once', async () => {
        const db = target(),
            book = await testBook(),
            choice = { ...selection(), keys: groupKeys(book) }
        const plan = await prepare(book, choice, db, [], env())
        expect(plan.held.map((r) => r.name)).toEqual(['하나 · 세번째'])
        expect(plan.media.items.size).toBe(2)
        insert(db, plan)
        const c = db.characters[1]
        expect(plan.receipt.target).toEqual({ owner: c.chaId, id: c.chats[0].id })
        expect(c.chats[0].bindedPersona).toBe(db.personas[1].id)
        expect(c.chatBranches[c.chats[1].id]).toMatchObject({
            parentId: c.chats[0].id,
            fromMsgId: c.chats[0].message[0].chatId
        })
        expect(db.modules[0].lowLevelAccess).toBe(false)
        expect(db.enabledModules).toEqual([])
        expect(db.botPresets[1].mainPrompt).toBe('보존')
        expect(db.botPresets[0].openAIKey).toBe('local')
        expect(JSON.stringify(db)).not.toContain('private')
        const again = await prepare(await testBook(), choice, db, [plan.receipt], env())
        expect(again.additions).toHaveLength(0)
        expect(again.media.items.size).toBe(0)
        c.chats[1].message[0].data += '수정'
        expect(() => removeReceipt(db, plan.receipt)).toThrow('edited')
        expect(db.characters).toHaveLength(2)
    })
    it('resumes the selected active room, falling back to the first selected one', async () => {
        const book = await testBook(),
            card = book.cards[0]
        card.raw.chatPage = 1
        const full = await prepare(book, { ...selection(), keys: groupKeys(book) }, target(), [], env())
        const value = full.additions.find((a) => a.line.kind === 'characters').data
        expect(value.chatPage).toBe(1)
        expect(full.receipt.target?.id).toBe(value.chats[1].id)
        const partial = await prepare(book, selection(card.rooms[0].key), target(), [], env())
        expect(partial.receipt.target?.id).toBe(partial.additions.find((a) => a.line.kind === 'chats').line.id)
    })
    it('appends only explicitly linked chats, preserving other conversations and later changes on undo', async () => {
        const db = target(),
            book = await testBook(),
            c = book.cards[0],
            choice = selection(c.rooms[1].key)
        choice.attach.set(c.key, 'existing')
        const plan = await prepare(book, choice, db, [], env())
        expect(plan.parentMissing).toBe(1)
        insert(db, plan)
        expect(db.characters).toHaveLength(1)
        expect(db.characters[0].chats.map((room) => room.name)).toEqual(['E', '이'])
        db.characters[0].chats[0].name = '사용자 편집'
        removeReceipt(db, plan.receipt)
        expect(db.characters[0].chats.map((room) => room.name)).toEqual(['사용자 편집'])
    })
    it('never promotes an unavailable transcript to an empty chat', async () => {
        const book = await testBook(),
            choice = selection(book.cards[0].rooms[2].key)
        const plan = await prepare(book, choice, target(), [], env())
        expect(plan.additions).toHaveLength(0)
        expect(plan.held).toHaveLength(1)
    })
    it('adds new chats from a second selection and refuses to undo a parent underneath one', async () => {
        const db = target(),
            book = await testBook(),
            history: Receipt[] = []
        for (const room of book.cards[0].rooms.slice(0, 2)) {
            const plan = await prepare(book, selection(room.key), db, history, env())
            insert(db, plan)
            history.push(plan.receipt)
        }
        expect(db.characters).toHaveLength(2)
        expect(db.characters[1].chats).toHaveLength(2)
        expect(mayUndo(db, history[0])).toBe(false)
        removeReceipt(db, history[1])
        removeReceipt(db, history[0])
        expect(db).toEqual(target())
    })
    it('keeps modified parents and undoes only an intact branch, then detects another edit', async () => {
        const db = target(),
            book = await testBook(),
            [parent, child] = book.cards[0].rooms
        const plan = await prepare(book, selection(parent.key, child.key), db, [], env())
        insert(db, plan)
        const owner = db.characters[1]
        owner.chats[0].message[0].data += ' 계속'
        const { remove, retained } = undoScope(db, plan.receipt)
        expect(remove.lines.map((l) => l.id)).toEqual([owner.chats[1].id])
        expect(retained.lines.map((l) => l.id)).toContain(owner.chaId)
        owner.chats[1].message[0].data += ' 나중에 편집'
        expect(() => removeReceipt(db, remove)).toThrow('edited')
        owner.chats[1].message[0].data = '다음'
        removeReceipt(db, remove)
        expect(owner.chats).toHaveLength(1)
        expect(owner.chats[0].message[0].data).toContain('계속')
        expect(db.characters[0]).toEqual(target().characters[0])
    })
    it('protects the entire branch chain when a descendant is edited or pinned', async () => {
        const db = target(),
            book = await testBook(),
            [a, b] = book.cards[0].rooms
        const plan = await prepare(book, selection(a.key, b.key), db, [], env())
        insert(db, plan)
        const c = db.characters[1]
        c.pinnedChats = [c.chats[1].id]
        expect(() => undoScope(db, plan.receipt)).toThrow('edited')
        c.pinnedChats = []
        c.chats[1].message[0].data += ' added'
        expect(() => undoScope(db, plan.receipt)).toThrow('edited')
    })
    it('reports reimport differences without duplicating a locally continued conversation', async () => {
        const db = target(),
            book = await testBook(),
            choice = selection(book.cards[0].rooms[1].key)
        const plan = await prepare(book, choice, db, [], env())
        insert(db, plan)
        db.characters[1].chats[0].message.push({ chatId: 'new', role: 'char', data: 'extra' })
        book.cards[0].raw.lastInteraction = 999
        const same = await prepare(book, choice, db, [plan.receipt], env())
        expect(same.additions.length).toBe(0)
        expect(same.revisions[0]).toMatchObject({ changed: false, common: 1, originalCount: 1, localCount: 2 })
        const raw = await book.cards[0].rooms[1].load()
        raw.message[0].data = 'changed'
        const other = await prepare(book, choice, db, [plan.receipt], env())
        expect(other.additions.map((a) => a.line.kind)).toEqual(['chats'])
        expect(other.revisions[0]).toMatchObject({ changed: true, common: 0 })
    })
    it('aborts before insertion when the target structure changes', async () => {
        const book = await testBook(),
            db = target(),
            choice = selection(book.cards[0].key)
        const plan = await prepare(book, choice, db, [], env())
        db.characters[0].chats[0].id = 'different'
        expect(() => insert(db, plan)).toThrow('target')
        expect(db.characters.length).toBe(1)
    })
})
