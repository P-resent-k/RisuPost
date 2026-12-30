import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Chat, Message } from '../storage/databaseTypes'
import { targetFor } from './patches'

const before = { role: 'char', chatId: 'm1', data: 'private-other-paragraph\n\nold' } as Message
const chat = { id: 'c1', message: [before] } as Chat
const target = targetFor(chat, before, { start: before.data.length - 3, end: before.data.length })
const next = { ...before, data: before.data.replace('old', 'fixed') }
const after = targetFor(chat, next, { start: target.start, end: target.start + 5 })
const input = { text: 'fixed', index: 1, target }
const name = 'risupost.paragraph-drafts.2'
afterEach(() => {
    sessionStorage.removeItem(name)
    vi.resetModules()
})
describe('tab-scoped paragraph recovery', () => {
    it('purges just the deleted room across variants, and clears this tab on sign-out', async () => {
        const session = await import('./editDrafts')
        const keys = [
            ['a', 'one', 'm', 0],
            ['a', 'one', 'm', 1],
            ['a', 'two', 'm', 0],
            ['b', 'one', 'm', 0]
        ].map((parts) => JSON.stringify(parts))
        for (const key of keys) session.remember(key, input)
        const removing = session.discardDeletedDrafts('a', ['one'])
        session.remember(keys[0], input)
        await removing
        const remaining = () => keys.filter((key) => session.recoverDraft(key, before))
        expect(remaining()).toEqual(keys.slice(2))
        await session.discardDeletedDrafts('a')
        expect(remaining()).toEqual([keys[3]])
        session.clearParagraphDrafts()
        expect(sessionStorage.getItem(name)).toBeNull()
        expect(remaining()).toEqual([])
    })
    it('recovers only the changed passage after navigation interrupts a save', async () => {
        const session = await import('./editDrafts')
        session.remember('chat-one', input, after)
        expect(sessionStorage.getItem(name)).not.toContain('private-other-paragraph')
        expect(session.recoverDraft('chat-one', next).text).toBe('fixed')
        vi.resetModules()
        const reopened = await import('./editDrafts')
        expect(reopened.recoverDraft('chat-two', before)).toBeUndefined()
        expect(reopened.recoverDraft('chat-one', before)?.text).toBe('fixed')
        vi.resetModules()
        expect((await import('./editDrafts')).recoverDraft('chat-one', next)).toBeUndefined()
        expect(sessionStorage.getItem(name)).toBeNull()
    })
    it('never clears a newer draft when an old acknowledgement arrives', async () => {
        const session = await import('./editDrafts')
        const first = session.remember('a', input, after)
        const second = session.remember('a', { ...input, text: '더 고친 문단' })
        session.forgetDraft('a', first)
        expect(session.recoverDraft('a', before)).toBe(second)
        session.forgetDraft('a', second)
        expect(session.recoverDraft('a', before)).toBeUndefined()
    })
    it('can clear an older note with no session storage available', async () => {
        const session = await import('./editDrafts')
        const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
            throw new Error('full')
        })
        try {
            const note = session.remember('b', input)
            expect(session.recoverDraft('b', before)).toBe(note)
            session.forgetDraft('b', note)
            expect(session.recoverDraft('b', before)).toBeUndefined()
        } finally {
            write.mockRestore()
        }
    })
})
