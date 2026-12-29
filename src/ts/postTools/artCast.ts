/** Character cards live inside a look. Shots refer to stable ids, so deleting
 * or reordering a card must not give another character its costume. */
export const maxCast = 22
export const legacyCastLimit = 6
export const maxOutfits = 6
export const positions = ['auto', 'left', 'center', 'right'] as const
export type Position = typeof positions[number]
export type Outfit = { id: string, name: string, tags: string }
export type CastMember = {
    id?: string, name: string, description: string, enabled: boolean
    aliases?: string, prompt?: string, negative?: string, position?: Position
    outfits?: Outfit[], outfit?: string
}
export type Casting = { id: string, outfit?: string }
export type Portrait = { prompt: string, negative: string, position: Position }

const field = (x: unknown, n: number) => typeof x === 'string' ? x.slice(0, n) : ''

/** Older looks have no IDs. Derive deterministic ones until the next save. */
function cardId(input: unknown, seen: Set<string>, index: number) {
    let id = typeof input === 'string' && /^[\w-]{1,80}$/.test(input) ? input : 'card-' + index
    while (seen.has(id)) id = 'card-' + (++index)
    seen.add(id)
    return id
}
export function castCards(input: unknown): CastMember[] {
    if (!Array.isArray(input)) return []
    const ids = new Set<string>()
    return input.slice(0, maxCast).map((person, i) => {
        const catalog = new Set<string>()
        const outfits: Outfit[] = Array.isArray(person?.outfits) ? person.outfits.slice(0, maxOutfits).map((o, j) => ({
            id: cardId(o?.id, catalog, j), name: field(o?.name, 48), tags: field(o?.tags, 320),
        })) : []
        return {
            id: cardId(person?.id, ids, i), name: field(person?.name, 60), description: field(person?.description, 480),
            enabled: person?.enabled === true, aliases: field(person?.aliases, 180), prompt: field(person?.prompt, 1600), negative: field(person?.negative, 320),
            position: positions.includes(person?.position) ? person.position : 'auto', outfits,
            outfit: catalog.has(person?.outfit) ? person.outfit : '',
        }
    })
}

/** Undefined means follow the look. An explicit empty list means no cast. */
export function readCasting(value: unknown): Casting[] | undefined {
    if (!Array.isArray(value)) return
    const result: Casting[] = []
    for (const row of value.slice(0, maxCast)) {
        if (typeof row?.id !== 'string' || !/^[\w-]{1,80}$/.test(row.id) || result.some(c => c.id === row.id)) continue
        result.push({ id: row.id, outfit: typeof row.outfit === 'string' && /^[\w-]{0,80}$/.test(row.outfit) ? row.outfit : undefined })
    }
    return result
}
export function castForScene(cards: CastMember[], casting?: Casting[]): CastMember[] {
    if (!casting) return cards
    return cards.map(card => {
        const choice = casting.find(pick => pick.id === card.id)
        const outfit = choice?.outfit ?? card.outfit
        return { ...card, enabled: !!choice, outfit: card.outfits?.some(o => o.id === outfit) ? outfit : '' }
    })
}

function mentions(text: string, token: string) {
    const name = token.normalize('NFKC').toLowerCase().trim()
    if (!name) return false
    // Preserve particles in names like "서하가". Avoid matching Ann in Joanne.
    for (let i = text.indexOf(name); i !== -1; i = text.indexOf(name, i + 1)) {
        if (/^[a-z0-9]/.test(name) && /[a-z0-9]/.test(text[i - 1] ?? '')) continue
        if (/[a-z0-9]$/.test(name) && /[a-z0-9]/.test(text[i + name.length] ?? '')) continue
        return true
    }
    return false
}

/** Local only. Do not include aliases or inactive outfits in either request. */
export function matchCast(cards: CastMember[], excerpt: string): Casting[] {
    const text = excerpt.slice(0, 8000).normalize('NFKC').toLowerCase()
    return cards.filter(c => c.enabled && [c.name, ...(c.aliases ?? '').split(/[,，、\n]/)].some(name => mentions(text, name)))
        .map(c => ({ id: c.id }))
}
export function appearance(person: CastMember) {
    const outfit = person.outfits?.find(o => o.id === person.outfit)
    return [person.prompt?.trim(), person.description.trim(), outfit?.tags.trim()].filter(Boolean).join(', ')
}
export function namedPortrait(person: CastMember) {
    const tags = appearance(person)
    if (!person.enabled || !tags) return ''
    const pose = { auto: '', left: 'on the left', center: 'in the center', right: 'on the right' }[person.position ?? 'auto']
    return [person.name.trim(), [tags, pose].filter(Boolean).join(', ')].filter(Boolean).join(': ')
}

export function supportsPortraits(provider: string, model: string) {
    return provider === 'novelai' && /^nai-diffusion-(?:4(?:-5)?|5)-(?:full|curated)(?:-preview)?$/.test(model)
}

/** Same order and coordinates in positive and negative captions. */
export function portraitCaptions(people: Portrait[], limit = legacyCastLimit) {
    const active = people?.filter(p => p?.prompt?.trim()).slice(0, Math.min(limit,maxCast)) ?? []
    const coords = active.some(p => p.position && p.position !== 'auto')
    const centers = active.map((p, i) => {
        const fixed = { left: .2, center: .5, right: .8 }[p.position]
        const x = fixed ?? (coords ? Math.round(100 * (i + 1) / (active.length + 1)) / 100 : .5)
        return [{ x, y: .5 }]
    })
    return {
        coords,
        positive: active.map((p, i) => ({ char_caption: p.prompt, centers: centers[i] })),
        negative: active.map((p, i) => ({ char_caption: p.negative || '', centers: centers[i] })),
    }
}
