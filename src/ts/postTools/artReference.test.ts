import { describe, expect, it } from 'vitest'
import { cardReferences, moveReferences, preciseParameters, referenceGeometry, referenceOwner,
    savedReferences, type PreciseInput, type StoredReference } from './artReference'
import { legacyCastLimit, maxCast, portraitCaptions } from './artCast'
import { readPresetFile, presetFile } from './artStudio'
import { type ScopedCard, artOptions, effectiveCards, isAuto, setAuto } from './artOptions'
import { artRequest, normalizeLook } from './illustrations'
import { readTagFile, mergeTagFiles, tagFile, tagPresets } from './artTags'
import { readDraft, removeDraft, saveDraft } from './artDraft'
import { sourceOf } from './sceneSources'
import type { Chat, character, Database } from '../storage/databaseTypes'

const model = 'nai-diffusion-5-curated'
const old = 'nai-diffusion-4-5-full'
const pose = { type:'character', strength:1.6, fidelity:.75, sameOutfit:true } as const
const input: PreciseInput[] = [
    { ...pose, png:'photo' },
    { ...pose, png:'costume', type:'costume', strength:8 },
    { ...pose, png:'style', type:'character&style', strength:.6, sameOutfit:false },
]
const ref = '{{inlay::471c303d-01a1-4fbf-81eb-9df1a6fb723d}}'
const cast:ScopedCard = { id:'hero',name:'Juno',description:'brown hair',enabled:true,scope:'chat',prompt:'singer',negative:'glasses' }
const makeChat = () => ({name:'Chat',id:'one', message:[{role:'char',data:'On the moon.',chatId:'msg'}]} as Chat)
const char = { chaId:'host' } as character

describe('user style presets and prompt assembly', () => {
    it('round trips style tags alone and preserves local edits on reimport', () => {
        const entry = { name:'Ink',tags:'brush,\nink',characters:[cast],ref }
        const file = tagFile([entry])
        expect(file).not.toContain('inlay')
        expect(file).not.toContain('Juno')
        expect(readTagFile(file)).toEqual([{name:'Ink',tags:'brush,\nink'}])
        const merged = mergeTagFiles([{name:'Ink',tags:'local'}], readTagFile(file))
        expect(merged.map(p=>p.name)).toEqual(['Ink','Ink (2)'])
        expect(mergeTagFiles(merged,readTagFile(file))).toEqual(merged)
        expect(tagPresets([null,{}, {name:'',tags:'blue'}, entry, entry, {name:'large',tags:'a'.repeat(1601)}])).toHaveLength(1)
        expect(readTagFile(file.replace('risupost-art-tags','bad-kind'))).toEqual([])
        expect(readTagFile('not json')).toEqual([])
    })
    it('joins three ordered blocks before the scene, keeps negatives apart, and uses per-character channels', () => {
        const look = {...normalizeLook(),extra:'ink,\nwatercolor,',subTags:' sky,',auxiliaryTags:'sunrise',negative:'blur,\nlogo',
            characters:[{...cast,prompt:'singer,\nsmile',negative:'hat\nglasses'}]}
        const nai = artRequest('on stage\nspotlight',look,'novelai',model)
        expect(nai.prompt).toBe('ink, watercolor, sky, sunrise, on stage, spotlight')
        expect(nai.negative).toBe('blur, logo')
        expect(nai.portraits).toEqual([{prompt:'singer, smile, brown hair',negative:'hat, glasses',position:'auto'}])
        const flat = artRequest('on stage',look,'webui')
        expect(flat.prompt).toContain('Juno: singer, smile, brown hair')
        expect(flat.negative).toBe('blur, logo, hat, glasses')
    })
})

describe('precise references', () => {
    it('preserves a full V5 cast when saved and bounds each request by the selected model', () => {
        const actors = Array.from({length:23}, (_,i)=>({...cast,id:'c'+i,name:'Juno '+i,prompt:'J'.repeat(1580),
            description:'hair'.repeat(115),outfits:[{id:'red',name:'outfit',tags:'red'.repeat(100)}]}))
        const full = readPresetFile(presetFile('Team',{...normalizeLook(),characters:actors})).look
        expect(full.characters).toHaveLength(22)
        expect(effectiveCards(full.characters,undefined,legacyCastLimit)).toHaveLength(6)
        const people = artRequest('stage',full,'novelai',model).portraits
        expect(portraitCaptions(people,maxCast).positive).toHaveLength(22)
        expect(portraitCaptions(people).positive).toHaveLength(6)
        expect(full.characters[21].id).toEqual('c21')
    })
    it('keeps captions, source data, strength and fidelity aligned per model', () => {
        const v5 = preciseParameters(model,input)
        expect(v5.director_reference_images).toEqual(['photo','costume','style'])
        expect(v5.director_reference_descriptions.map(d=>d.caption.base_caption)).toEqual(['character_mainoutfit','costume','character&style_anyoutfit'])
        expect(v5.director_reference_strength_values).toEqual([1.6,5,.6])
        expect(v5.director_reference_secondary_strength_values).toEqual([0,0,0])
        const v45 = preciseParameters(old,input)
        expect(v45.director_reference_images).toEqual(['photo','style'])
        expect(v45.director_reference_descriptions.map(d=>d.caption.base_caption)).toEqual(['character','character&style'])
        expect(v45.director_reference_information_extracted).toEqual([1,1])
        expect(v45.director_reference_strength_values).toEqual([1,.6])
        expect(v45.director_reference_secondary_strength_values).toEqual([.25,.25])
        expect(preciseParameters('nai-diffusion-4-full',input).director_reference_images).toEqual([])
    })
    it('uses valid buckets in either orientation while preserving the source aspect ratio', () => {
        for (const v5 of [true,false]) {
            for (const [w,h] of [[900,600],[320,455],[1395,525],[250,2900],[800,800]]) {
                const box = referenceGeometry(w,h,v5)
                expect(box.w/box.h).toBeCloseTo(w/h)
                expect(box.width%64 + box.height%64).toBe(0)
                if (v5) {
                    expect(box.width*box.height).toBeLessThanOrEqual(1024*1024)
                    expect(Math.max(box.x,box.y)).toBeCloseTo(0)
                } else expect(Math.min(box.x,box.y)).toBeCloseTo(0)
            }
        }
        expect(referenceGeometry(850,850,false).width).toBe(1472)
        expect(referenceGeometry(850,850,true).width).toBe(1024)
        expect(() => referenceGeometry(0,1,true)).toThrow()
    })
    it('follows explicit scope changes and never lets unrelated actors, rooms or providers select a photo', () => {
        const chat = makeChat()
        const owner = referenceOwner(cast,char,chat)
        const row:StoredReference = { ...pose,owner,ref,title:'Hero',enabled:true }
        const db = { illustrationReferences:[row,{...row,ref:'file:///x'},{...row,enabled:false}] } as Database
        const read = (room=chat, actor=cast, host=char, target=model) => cardReferences(db,host,room,[actor],new Set(['hero']),target)
        expect(read()).toEqual([row])
        expect(read({...chat,id:'other'})).toEqual([])
        expect(read(chat,{...cast,id:'other'})).toEqual([])
        expect(read(chat,{...cast,enabled:false})).toEqual([])
        expect(read(chat,cast,char,'nai-diffusion-3')).toEqual([])
        const shared = {...cast,scope:'character' as const}
        const wide = {...cast,scope:'global' as const}
        moveReferences(db,owner,referenceOwner(shared,char,chat))
        expect(read({...chat,id:'other'},shared)).toHaveLength(1)
        expect(read(chat,shared,{...char,chaId:'different'})).toEqual([])
        moveReferences(db,referenceOwner(shared,char,chat),referenceOwner(wide,char,chat))
        expect(read(chat,wide,{...char,chaId:'different'})).toHaveLength(1)
        moveReferences(db,referenceOwner(wide,char,chat))
        expect(savedReferences(db)).toEqual([])
        expect(JSON.stringify(chat)).not.toContain(ref)
    })
})

describe('automatic prompt preparation', () => {
    it('only reuses matching text and panel count, never a provider or reference from a model response', () => {
        const chat = makeChat()
        const source = sourceOf(chat.message[0])
        const scenes = [{scene:'moon'},{scene:'sun'}]
        saveDraft(chat,source,true,scenes,[{line:1,ref,kind:'thought'},{url:'https://unknown.invalid'}])
        expect(readDraft(chat,0)).toBeUndefined()
        chat.postArt.options = artOptions({output:'comic',panels:2})
        expect(readDraft(chat,0).parts[0]).toEqual({scene:'moon',kind:'thought',line:1})
        expect(JSON.stringify(chat)).not.toContain('unknown.invalid')
        expect(JSON.stringify(chat)).not.toContain('inlay')
        chat.message[0].data += '!'
        expect(readDraft(chat,0)).toBeUndefined()
        removeDraft(chat,source.id)
        expect(chat.postArt.drafts).toBeUndefined()
    })
    it('retains six prepared shots and checks new bounds when the range changes', () => {
        const chat=makeChat()
        const source=sourceOf(chat.message[0])
        const rows=Array.from({length:6},(_,i)=>({scene:'example '+i,shot:i===5?'pov':'injected'}))
        saveDraft(chat,source,true,rows,rows)
        chat.postArt.options=artOptions({output:'comic',panels:'auto'})
        expect(readDraft(chat,0).parts).toHaveLength(6)
        expect(readDraft(chat,0).parts[5].shot).toBe('pov')
        expect(readDraft(chat,0).parts[0].shot).toBeUndefined()
        chat.postArt.options.panels={min:2,max:5}
        expect(readDraft(chat,0)).toBeUndefined()
        chat.postArt.options.panels={min:4,max:6}
        expect(readDraft(chat,0).parts).toHaveLength(6)
    })
    it('does not carry a draft preference over to automatic rendering on another provider', () => {
        const chat = makeChat()
        const db = {sdProvider:'novelai'} as Database
        setAuto(db,char,chat,true)
        expect(isAuto(db,char,chat)).toBe(true)
        db.sdProvider = 'webui'
        expect(isAuto(db,char,chat)).toBe(false)
    })
})
