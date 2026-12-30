import { bytes, entry, MAX_MEDIA, validKey, type Archive } from './files'

// Source records stay here until the allowlist in prepare.ts constructs new
// RisuPost values. Never run source migrations or call setDatabase on them.
export type Raw = Record<string, any>
export const isObject = (v: any): v is Raw =>
    !!v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Uint8Array)
export const str = (v: any) => (typeof v === 'string' ? v : '')
export const array = (v: any): any[] => (Array.isArray(v) ? v : [])
export const extraKinds = ['personas', 'loreBook', 'modules', 'botPresets', 'themePresets'] as const
export type ExtraKind = (typeof extraKinds)[number]
export type ItemKind = ExtraKind | 'characters' | 'chats'
export interface Item {
    key: string
    id: string
    name: string
    kind: ItemKind
    raw: Raw
}
export interface Room extends Item {
    kind: 'chats'
    count?: number
    blocked?: string
    load: () => Promise<Raw>
}
export interface Card extends Item {
    kind: 'characters'
    rooms: Room[]
    archived: boolean
}
export interface Extra extends Item {
    kind: ExtraKind
}
export interface Catalog {
    format: string
    archive: Archive
    cards: Card[]
    extras: Extra[]
    excluded: number
    missing: number
    media: (key: string) => Promise<Uint8Array | undefined>
    close: () => Promise<void>
}

export function catalog(archive: Archive, format: string): Catalog {
    return {
        format,
        archive,
        cards: [],
        extras: [],
        excluded: 0,
        missing: 0,
        media: async (key) => {
            if (!validKey(key) || !/^(assets|inlay|inlays)\//.test(key)) return
            const file = entry(archive, key)
            return file ? bytes(file, MAX_MEDIA) : archive.fetchKey?.(key)
        },
        close: async () => {
            await archive.close?.()
        }
    }
}
export function addCard(book: Catalog, raw: Raw) {
    if (!isObject(raw) || raw.type === 'group' || Array.isArray(raw.characters)) {
        book.excluded++
        return
    }
    const id = str(raw.chaId) || str(raw.id) || '#' + book.cards.length
    const card: Card = {
        kind: 'characters',
        key: 'c' + book.cards.length,
        id,
        name: str(raw.name) || id,
        raw,
        rooms: [],
        archived: !!(raw.trashTime || raw.trashed || raw.archived)
    }
    book.cards.push(card)
    return card
}
export function addRoom(card: Card, raw: Raw, load?: () => Promise<Raw>, count?: number) {
    const id = str(raw.id) || '#' + card.rooms.length
    const room: Room = {
        kind: 'chats',
        key: card.key + '-' + card.rooms.length,
        id,
        name: str(raw.name) || id,
        raw,
        count: count ?? (Array.isArray(raw.message) ? raw.message.length : undefined),
        load: async () => {
            const r = load ? await load() : raw
            if (
                !isObject(r) ||
                !Array.isArray(r.message) ||
                r._stub ||
                (r.id && r.id !== id) ||
                (count != null && count !== r.message.length) ||
                r.message.some(
                    (m: any) => !isObject(m) || typeof m.data !== 'string' || !['char', 'user'].includes(m.role)
                ) ||
                (r.message.length === 1 && /^\[Chat data could not be loaded\. Chat ID:/.test(r.message[0].data))
            ) {
                throw new Error('missing')
            }
            return r
        }
    }
    if (!load && (raw._stub || !Array.isArray(raw.message))) room.blocked = 'missing'
    card.rooms.push(room)
    return room
}
export function addExtras(book: Catalog, root: Raw) {
    for (const kind of extraKinds) {
        for (const raw of array(root[kind])) {
            if (!isObject(raw)) continue
            const id = str(raw.id) || str(raw.uuid) || '#' + book.extras.length
            book.extras.push({
                kind,
                key: 'x' + book.extras.length,
                id,
                name: str(raw.name) || str(raw.title) || id,
                raw
            })
        }
    }
}
export function requireCatalog(book: Catalog) {
    if (!book.cards.length && !book.extras.length && !book.excluded && !book.missing) throw new Error('empty')
    return book
}
