import { describe, expect, it } from 'vitest'
import type { Chat } from '../storage/databaseTypes'
import { castCards, castForScene, matchCast, supportsPortraits } from './artCast'
import { artRequest, gallery, inlineIllustrations, normalizeLook, saveIllustration, type Illustration } from './illustrations'
import { findArt, presetFile, readPresetFile } from './artStudio'
import { paragraphText, sceneParagraphs, sceneWords, sourceOf } from './sceneSources'
import { canIllustrate, chooseMoments, compactBoard, directScenes, frameLook, sceneTarget, suggestScenes } from './storyboard'

const look = normalizeLook({
    ...normalizeLook(), negative: 'noise', rules: 'navy => cobalt',
    characters: [
        { name: '서하', aliases: '서 선생, Lumi', description: 'silver hair', negative: 'glasses', enabled: true, position: 'left',
            outfits: [{ id: 'day', name: '여름', tags: 'navy, linen' }, { id: 'night', name: '겨울', tags: 'coat' }], outfit: 'day' },
        { name: 'Ann', description: 'curly hair', enabled: true, position: 'right' },
        { name: 'Noah', aliases: 'Lumi', description: 'hidden', enabled: false },
    ],
})
function room() {
    return { name: 'island', note: '', localLore: [], message: [{ chatId: 'a', role: 'char',
        data: '<think>private\n\nthoughts</think>서하가 문을 열었다.\n\nAnn saw the sky.\n\n“Welcome.”\n\nLumi smiled.' }] } as Chat
}
function draft(chat: Chat) {
    const lines = sceneParagraphs(chat, 0)
    return directScenes(suggestScenes([4, 2, 1, 1, 99, 0].map(paragraph => ({
        turn: 1, paragraph, scene: 'shot ' + paragraph,
    })), lines, 6, () => String(++n)), lines, 'cinema', look.characters)
}
let n = 0

describe('illustration cast and wardrobe', () => {
    it('keeps old looks, aliases and custom outfits independent and searchable', () => {
        const old = castCards([{ name: 'A', description: 'eyes', enabled: true }])
        expect(old[0]).toMatchObject({ description: 'eyes', enabled: true, position: 'auto', outfit: '' })
        expect(castCards(old)).toEqual(old)
        const cards = castCards([{ id: 'a' }, { id: 'a' }, null, { id: ' /' }])
        expect(new Set(cards.map(c => c.id)).size).toBe(4)
        const preset = readPresetFile(presetFile('crew', look))
        expect(preset.look).toEqual(look)
        preset.look.characters[0].outfits[0].tags = 'green'
        expect(look.characters[0].outfits[0].tags).toBe('navy, linen')
        const items = [look as Illustration]
        for (const name of ['서하', 'lumi', '여름', 'linen']) expect(findArt(items, name, 'all')).toHaveLength(1)
        for (const name of ['겨울', 'Noah', 'hidden']) expect(findArt(items, name, 'all')).toHaveLength(0)
    })
    it('matches local names and aliases without silently re-enabling a muted person', () => {
        for (const name of ['서하와', '서 선생이', 'LUMI!', 'Ｌｕｍｉ']) {
            expect(matchCast(look.characters, name)).toEqual([{ id: look.characters[0].id }])
        }
        expect(matchCast(look.characters, 'Joanne')).toEqual([])
        expect(matchCast(look.characters, 'Ann!')).toHaveLength(1)
        expect(castForScene(look.characters, []).every(c => !c.enabled)).toBe(true)
        const selected = castForScene(look.characters.slice().reverse(), [{ id: look.characters[0].id, outfit: 'night' }])
        expect(selected.find(c => c.enabled)).toMatchObject({ name: '서하', outfit: 'night' })
        expect(look.characters[0].outfit).toBe('day')
    })
    it('keeps captions separate on compatible engines and flattens elsewhere', () => {
        for (const model of ['nai-diffusion-4-curated-preview', 'nai-diffusion-4-5-full', 'nai-diffusion-5-curated']) {
            const req = artRequest('sea', look, 'novelai', model)
            expect(req.prompt).toBe('sea')
            expect(req.negative).toBe('noise')
            expect(req.portraits).toEqual([
                { prompt: 'silver hair, cobalt, linen', negative: 'glasses', position: 'left' },
                { prompt: 'curly hair', negative: '', position: 'right' },
            ])
        }
        expect(supportsPortraits('novelai', 'nai-diffusion-3')).toBe(false)
        const flat = artRequest('sea', look, 'webui')
        expect(flat.prompt).toContain('서하: silver hair, cobalt, linen, on the left')
        expect(flat.negative).toBe('noise, glasses')
        expect(flat.portraits).toBeUndefined()
        expect(JSON.stringify(flat)).not.toMatch(/Lumi|coat|hidden|Noah/)
        expect(artRequest('sea', look, 'dalle').negative).toBe('')
    })
})

describe('moments within a reply', () => {
    it('splits only visible paragraphs and respects restrictions at the selected turn', () => {
        expect(sceneWords('“한 번 더…”')).toBe(sceneWords('"한 번 더..."'))
        expect(sceneWords('*서하가 손을 든다.*')).toBe('서하가 손을 든다.')
        const chat = room()
        expect(sceneParagraphs(chat, 0).map(p => p.text)).toEqual(['서하가 문을 열었다.', 'Ann saw the sky.', '“Welcome.”', 'Lumi smiled.'])
        expect(paragraphText('a<br>b\nc')).toEqual(['a','b','c'])
        expect(paragraphText('<p>a</p><p>b</p><analysis>c\nd')).toEqual(['a', 'b'])
        chat.toolHiddenTurns = ['a']
        expect(sceneParagraphs(chat, 0)).toEqual([])
        chat.toolHiddenTurns = []
        chat.message.push({ chatId: 'b', role: 'user', data: 'stop', disabled: 'allBefore' })
        expect(sceneParagraphs(chat, 0)).toEqual([])
    })
    it('selects distinct moments, varies camera, and saves a shot-specific wardrobe and cast', () => {
        const chat = room()
        expect(chooseMoments(sceneParagraphs(chat, 0), 2).map(p => p.paragraph)).toEqual([2, 4])
        const scenes = draft(chat)
        expect(scenes.map(s => s.paragraph)).toEqual([1, 2, 4])
        expect(scenes.map(s => s.shot)).toEqual(['wide', 'half', 'face'])
        expect(canIllustrate(chat, scenes)).toBe(true)
        expect(canIllustrate(chat, [...scenes, scenes[0]])).toBe(false)
        expect(sceneTarget(chat, { ...scenes[0], paragraph: 9 })).toBe(-1)
        scenes[0].casting[0].outfit = 'night'
        const saved = compactBoard({ scenes, seed: '0', look })
        const first = frameLook(saved.look, saved.scenes[0])
        expect(artRequest('sea', first, 'webui').prompt).toContain('silver hair, coat')
        expect(artRequest('sea', first, 'webui').prompt).not.toMatch(/curly|linen/)
        chat.toolHiddenTurns = ['a']
        expect(canIllustrate(chat, saved.scenes)).toBe(false)
    })
    it('replaces only the matching paragraph on this swipe and never edits chat text', () => {
        const chat = room()
        const row = chat.message[0]
        const before = row.data
        const add = (id: number, paragraph?: number) => saveIllustration(chat, {
            ...look, ref: '{{inlay::8c66be79-33de-4474-8b09-c14d0265871' + id + '}}', at: id, scene: String(id),
            source: sourceOf(row), width: 1, height: 1, provider: 'local', paragraph, attached: true,
        })
        const visible = () => inlineIllustrations(chat, row).map(item => item.at)
        expect(add(1)).toBe(true)
        expect(add(2, 2)).toBe(true)
        expect(add(3, 1)).toBe(true)
        expect(add(4, 1)).toBe(true)
        expect(add(5, 0)).toBe(false)
        expect(visible()).toEqual([4, 2, 1])
        expect(gallery(chat)).toHaveLength(4)
        expect(row.data).toBe(before)
        row.data = 'a different swipe'
        expect(visible()).toEqual([])
        expect(add(6, 1)).toBe(true)
        row.data = before
        expect(visible()).toEqual([4, 2, 1])
    })
})
