import { it, expect, describe } from 'vitest'
import { artId, artPrompt, artSupport, gallery, imageSeed, inlineIllustration, normalizeLook,
    removeIllustration, saveIllustration, imageExtension, type Illustration } from './illustrations'
import { reissueMessageIds } from '../chatClone'
import { sourceOf } from './sceneSources'
import type { Chat } from '../storage/databaseTypes'

const room = (): Chat => ({name:'A',note:'',localLore:[],message:[
    {chatId:'m1', role:'char',data:'At sunset…'},
    {chatId:'m2', role:'user',data:'Come at seven.'}
]})
function sample(chat: Chat, target = 0, num = 1): Illustration {
    return {
        ...normalizeLook(), ref: '{{inlay::8c66be79-33de-4474-8b09-c14d0265871' + num + '}}',
        scene:'A rainy afternoon', at:1700000000000, width:640,height:900, provider:'webui',
        source:sourceOf(chat.message[target]), attached:true
    }
}
describe('illustration storage', () => {
    it('keeps chat text intact, limits a turn to one visible variant and suppresses mismatched swipes', () => {
        const chat = room()
        const before = JSON.stringify(chat.message)
        const first = sample(chat)
        const second = sample(chat,0,2)
        expect(saveIllustration(chat, first)).toBe(true)
        expect(inlineIllustration(chat,chat.message[0])).toEqual(first)
        expect(saveIllustration(chat, second)).toBe(true)
        expect(gallery(chat)).toHaveLength(2)
        expect(gallery(chat)[0].attached).toBe(false)
        expect(inlineIllustration(chat,chat.message[0])).toEqual(second)
        chat.message[0].data = 'At sunrise…'
        expect(inlineIllustration(chat,chat.message[0])).toBeUndefined()
        expect(saveIllustration(chat, first)).toBe(false)
        chat.message[0].data = 'At sunset…'
        removeIllustration(chat,second.ref)
        expect(inlineIllustration(chat,chat.message[0])).toBeUndefined()
        expect(JSON.stringify(chat.message)).toBe(before)
    })
    it('remaps art and hidden turns on a branch and removes material from the discarded future', () => {
        const chat = room()
        const first = sample(chat)
        saveIllustration(chat, first)
        saveIllustration(chat, sample(chat,1,2))
        chat.toolHiddenTurns = ['m1','m2']
        const clone = structuredClone(chat)
        clone.message.pop()
        reissueMessageIds(clone, ['m1','m2'])
        const next = clone.message[0].chatId
        expect(next).not.toBe('m1')
        expect(clone.toolHiddenTurns).toEqual([next])
        expect(gallery(clone)).toHaveLength(1)
        expect(inlineIllustration(clone,clone.message[0]).ref).toBe(first.ref)
        expect(chat.toolHiddenTurns).toEqual(['m1','m2'])
    })
    it('validates refs, formats, seeds and styles without evaluating templates', () => {
        expect(artId('https://bad.invalid/a')).toBeUndefined()
        expect(artId('{{inlay::../test}}')).toBeUndefined()
        expect(imageExtension(new Uint8Array(Buffer.from('<svg><script>')))).toBeUndefined()
        expect(imageExtension(new Uint8Array(Buffer.from('89504e470d0a1a0a0000000a','hex')))).toBe('png')
        expect(imageSeed('')).toBeUndefined()
        expect(imageSeed('0')).toBe(0)
        expect(imageSeed('4294967295')).toBe(4294967295)
        for (const bad of ['-1','1.1','1e2','4294967296','0xF']) expect(imageSeed(bad)).toBeNaN()
        expect(artSupport('openai-compat').seed).toBe(false)
        expect(artSupport('novelai').shape).toBe(true)
        expect(artPrompt('girl', { ...normalizeLook(), cast:'silver eyes', style:'ink' })).toContain('girl, silver eyes, single manga panel')
    })
})
