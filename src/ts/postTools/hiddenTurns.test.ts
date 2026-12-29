import { describe, expect, it } from 'vitest'
import { reissueMessageIds } from '../chatClone'
import type { Chat } from '../storage/databaseTypes'
import { hiddenTurns } from './hiddenTurns'
import { recentScenes } from './sceneSources'

const room = (): Chat => ({
    name: 'Display test', note: '', localLore: [],
    message: ['a', 'b', 'c', 'd', 'e'].map(id => ({ role: 'char', chatId: id, data: id }))
})
const link = (...ids: string[]) => ({ sources: ids.map(id => ({ id })) })
const visible = (chat: Chat) => recentScenes(chat).map(row => row.text)

describe('assistant and illustration source visibility', () => {
    it('keeps the original intact and preserves linked restrictions on branches and subsequent copies', () => {
        const chat = room()
        chat.postMemory = {
            cards: [link('a', 'c'), link('b','c'), link('a','b'),
                { ...link('c'), knownBy: ['Archivist'], text: 'private note' }, link('d','e')],
            excluded: ['d'], pending: [{ ...link('e'), knownBy: ['Archivist'] }]
        }
        const snapshot = structuredClone(chat)
        expect(visible(chat)).toEqual(['e'])
        const copy = structuredClone(chat)
        reissueMessageIds(copy, chat.message.map(m => m.chatId))
        expect(copy).not.toHaveProperty('postMemory')
        expect(visible(copy)).toEqual(['e'])
        expect(new Set(copy.toolHiddenTurns)).toEqual(new Set(copy.message.slice(0,4).map(m => m.chatId)))
        // The restricted citation in c falls beyond this branch. Its linked
        // turns must remain hidden in the portion that survives.
        for (const source of [chat, copy]) {
            const branch = structuredClone(source)
            branch.message.length = 2
            reissueMessageIds(branch, source.message.map(m => m.chatId))
            expect(visible(branch)).toEqual([])
            expect(new Set(branch.toolHiddenTurns)).toEqual(new Set(branch.message.map(m => m.chatId)))
            expect(branch).not.toHaveProperty('postMemory')
        }
        expect(chat).toEqual(snapshot)
    })
    it('reads old restrictions without touching private text or trusting malformed metadata', () => {
        const chat = room()
        chat.postMemory = {
            cards: [null, { sources: 'bad' }, { knownBy: true, sources: [null, { id: 'a' }] },
                { ...link('b'), knownBy: ['Alice'], get text() { throw Error('unnecessary text read') } }],
            viewpoint: '  ALICE  ', excluded: [null, 3, 'e']
        }
        expect(hiddenTurns(chat)).toEqual(new Set(['a','e']))
        expect(visible(chat)).toEqual(['b','c','d'])
    })
    it('uses a new room normally and respects a later cutoff when inspecting an earlier scene', () => {
        const chat = room()
        expect(visible(chat)).toEqual(['a','b','c','d','e'])
        chat.message[2].disabled = 'allBefore'
        expect(recentScenes(chat, 1)).toEqual([])
        expect(visible(chat)).toEqual(['d','e'])
        reissueMessageIds(chat, ['a','b','c','d','e'])
        expect(chat).not.toHaveProperty('postMemory')
        expect(chat).not.toHaveProperty('toolHiddenTurns')
    })
})
