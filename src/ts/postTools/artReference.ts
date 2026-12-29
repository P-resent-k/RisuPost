import type { Chat, Database, character } from '../storage/databaseTypes'
import type { ScopedCard, CardScope } from './artOptions'

export const preciseTypes = ['character', 'character&style', 'style', 'costume'] as const
export type PreciseOptions = {
    type: typeof preciseTypes[number], strength: number, fidelity: number, sameOutfit: boolean
}
export type StoredReference = PreciseOptions & {
    owner: string, ref: string, title: string, enabled: boolean
}
export type PreciseInput = PreciseOptions & { png:string }
export const isNaiV5 = (model: string) => /^nai-diffusion-5-(full|curated)$/.test(model)
export const preciseSupported = (model:string) => isNaiV5(model) || /^nai-diffusion-4-5-(full|curated)(-preview)?$/.test(model)

/** A reference is an explicit, account-local association with one card.
 * A chat, a copied preset or a model completion cannot supply a file path. */
export function referenceOwner(card:ScopedCard, char:character, chat:Chat, scope:CardScope = card.scope ?? 'chat') {
    if (!card?.id || !char?.chaId || !chat?.id) return ''
    return JSON.stringify([scope,scope === 'global' ? '' : char.chaId,scope === 'chat' ? chat.id : '',card.id])
}
export function savedReferences(db:Database): StoredReference[] {
    return Array.isArray(db.illustrationReferences) ? db.illustrationReferences.filter(r =>
        r && typeof r.owner === 'string' && r.owner && typeof r.ref === 'string' && /^\{\{inlay::[a-f0-9-]{36}\}\}$/i.test(r.ref) &&
        preciseTypes.includes(r.type)) : []
}
export function moveReferences(db:Database, from:string, to?:string) {
    if (!from || from === to || !db.illustrationReferences?.length) return
    db.illustrationReferences = savedReferences(db).flatMap(r =>
        r.owner !== from ? [r] : to ? [{...r,owner:to}] : [])
}
export function cardReferences(db:Database, char:character, chat:Chat, cast:ScopedCard[], ids:Set<string>, model:string) {
    if (!preciseSupported(model)) return []
    const owners = new Set(cast.filter(c => c.enabled && ids.has(c.id)).map(c => referenceOwner(c,char,chat)))
    return savedReferences(db).filter(r => r.enabled === true && owners.has(r.owner) && (isNaiV5(model) || r.type !== 'costume'))
}

export function referenceCaption(r:PreciseOptions, v5:boolean) {
    if (v5 && r.type === 'character' && r.sameOutfit) return 'character_mainoutfit'
    if (v5 && r.type === 'character&style' && !r.sameOutfit) return 'character&style_anyoutfit'
    return r.type
}
function limit(n:number, max:number) {
    return Number.isFinite(n) ? Math.min(max,Math.max(0,n)) : 1
}
export function preciseParameters(model:string, inputs:PreciseInput[] = []) {
    const v5 = isNaiV5(model)
    const refs = preciseSupported(model) ? inputs.filter(r => r?.png && preciseTypes.includes(r.type) && (v5 || r.type !== 'costume')) : []
    return {
        director_reference_images: refs.map(r => r.png),
        director_reference_descriptions: refs.map(r => ({
            caption:{ base_caption:referenceCaption(r,v5), char_captions:[] as never[] }, legacy_uc:false,
        })),
        director_reference_information_extracted: refs.map(() => 1),
        director_reference_strength_values: refs.map(r => limit(r.strength, v5 ? 5 : 1)),
        director_reference_secondary_strength_values: refs.map(r => v5 ? 0 : 1 - limit(r.fidelity,1)),
    }
}

// V5 uses 97 symmetric 64px-step buckets at or below 1 megapixel.
// V4.5 uses three padded canvases. Select by aspect, never stretch a face.
const sizes = Array.from({length:49},(_,i) => [64 * (16+i),64 * Math.floor(256/(16+i))])
const v5Sizes = [...sizes, ...sizes.slice(1).map(([w,h]) => [h,w])]
const v45Sizes = [[1472,1472],[1024,1536],[1536,1024]]
export function referenceGeometry(w:number, h:number, v5:boolean) {
    if (!Number.isFinite(w) || !Number.isFinite(h) || w < 1 || h < 1) throw Error('Invalid reference dimensions')
    const loss = ([x,y]:number[]) => Math.abs(Math.log(x*h/(w*y)))
    const [width,height] = (v5 ? v5Sizes : v45Sizes).reduce((best,pair) => loss(pair) < loss(best) ? pair : best)
    const scale = v5 ? Math.max(width/w,height/h) : Math.min(width/w,height/h)
    return { width,height,x:(width-scale*w)/2,y:(height-scale*h)/2,w:scale*w,h:scale*h }
}

export async function precisePng(data:Blob, model:string, signal?:AbortSignal) {
    signal?.throwIfAborted()
    if (!data?.size || data.size > 32*1024*1024 || !preciseSupported(model)) throw Error('Invalid reference')
    const url = URL.createObjectURL(data)
    try {
        const img = new Image()
        img.src = url
        await img.decode()
        signal?.throwIfAborted()
        const v5 = isNaiV5(model)
        const {width,height,x,y,w,h} = referenceGeometry(img.naturalWidth,img.naturalHeight,v5)
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height
        const ctx = canvas.getContext('2d')
        if (!ctx) throw Error('Cannot prepare the reference')
        if (!v5) { ctx.fillStyle = '#000'; ctx.fillRect(0,0,width,height) }
        ctx.imageSmoothingQuality = 'high'
        ctx.drawImage(img,x,y,w,h)
        const blob = await new Promise<Blob>(resolve => canvas.toBlob(resolve,'image/png'))
        if (!blob) throw Error('Cannot encode the reference')
        const bytes = await blob.arrayBuffer()
        signal?.throwIfAborted()
        return Buffer.from(bytes).toString('base64')
    } finally { URL.revokeObjectURL(url) }
}
