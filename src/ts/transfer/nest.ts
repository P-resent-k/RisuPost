import { addCard, addRoom, addExtras, array, extraKinds, str, type Catalog, type Raw } from './catalog'
import { bytes, decodeText, MAX_MEDIA } from './files'
import { digest } from './pocket'
import type { ReadDatabase, Row } from './sqlite'

const json = (v: any) => JSON.parse(v instanceof Uint8Array ? decodeText(v) : v)

export async function readNest(book: Catalog, db: ReadDatabase) {
    const [meta] = await db.rows("SELECT value FROM meta WHERE key='activeGeneration'")
    if (!meta || !str(json(meta.value))) throw new Error('incomplete')
    const gen = json(meta.value)
    const active = (query: string, ...args: (string | number)[]) => db.rows(query, gen, ...args)
    book.format = 'RisuNest'
    // The record index is authoritative for fields split out of a compact document.
    async function details(row: Row, family: 'character' | 'conversation' | 'preset'): Promise<Raw> {
        const result = json(row.compact_detail ?? row.detail ?? row.compact_value ?? row.value)
        const fields = array(json(row.external_fields || '[]'))
        if (fields.length) {
            const payloads = await active(
                'SELECT * FROM record_fields WHERE generation=? AND family=? AND key1=? AND key2=?',
                family,
                row.character_id ?? row.preset_id,
                row.conversation_id ?? ''
            )
            for (const field of fields) {
                if (['__proto__', 'constructor', 'prototype'].includes(field)) continue
                const data = payloads.find((v) => v.field === field)
                if (!data) throw new Error('missing')
                if (data.kind === 0) result[field] = json(data.payload)
                else {
                    const rows = await active(
                        'SELECT entry_key,value FROM record_entries WHERE generation=? AND field_id=? ORDER BY position',
                        data.field_id
                    )
                    if (rows.length !== data.entry_count) throw new Error('missing')
                    result[field] = Object.fromEntries(rows.map((r) => [r.entry_key, json(r.value)]))
                }
            }
        }
        return result
    }
    const byId = new Map<string, ReturnType<typeof addCard>>()
    for (const r of await active('SELECT * FROM characters WHERE generation=? ORDER BY configured_index')) {
        if (r.archived_object) {
            book.excluded++
            continue
        }
        try {
            const data = await details(r, 'character')
            if (data.chaId && data.chaId !== r.character_id) throw new Error('damaged')
            byId.set(
                r.character_id,
                addCard(book, {
                    ...data,
                    chaId: r.character_id,
                    type: r.type,
                    name: r.name,
                    image: r.image ?? data.image,
                    trashed: r.trashed
                })
            )
        } catch {
            book.missing++
        }
    }
    for (const r of await active(
        'SELECT character_id,conversation_id,name,message_count FROM conversations WHERE generation=? ORDER BY character_id,configured_index'
    )) {
        const owner = byId.get(r.character_id)
        if (!owner) continue
        const id = r.conversation_id
        addRoom(
            owner,
            { id, name: r.name },
            async () => {
                const [row] = await active(
                    'SELECT * FROM conversations WHERE generation=? AND character_id=? AND conversation_id=?',
                    owner.id,
                    id
                )
                const data = await details(row, 'conversation')
                if (data.id && data.id !== id) throw new Error('damaged')
                const rows = await active(
                    'SELECT message_index,message_id,value FROM messages WHERE generation=? AND character_id=? AND conversation_id=? ORDER BY message_index',
                    owner.id,
                    id
                )
                if (db.tables.has('message_page_indexes')) {
                    const pages = await active(
                        'SELECT page_start,message_count FROM message_page_indexes WHERE generation=? AND character_id=? AND conversation_id=? ORDER BY page_start',
                        owner.id,
                        id
                    )
                    let n = 0
                    for (const page of pages) {
                        if (page.page_start !== n || page.message_count <= 0) throw new Error('missing')
                        n += page.message_count
                    }
                    if (pages.length && rows.length !== n) throw new Error('missing')
                }
                const message = rows.map((m, index) => {
                    if (index !== m.message_index) throw new Error('missing')
                    const v = json(m.value)
                    return { ...v, chatId: v.chatId || m.message_id }
                })
                return { ...data, id, name: r.name, message }
            },
            r.message_count
        )
    }
    let root: Raw = {}
    if (db.tables.has('root')) {
        const [row] = await active('SELECT value FROM root WHERE generation=?')
        if (row) root = json(row.value)
    } else if (db.tables.has('library_roots')) {
        const [row] = await active('SELECT raw_value FROM library_roots WHERE generation=?')
        if (row?.raw_value) root = json(row.raw_value)
        else if (db.tables.has('root_fields')) {
            for (const key of extraKinds) {
                const [entry] = await active(
                    'SELECT value FROM root_fields WHERE generation=? AND field=? AND kind=0',
                    key
                )
                if (entry) root[key] = json(entry.value)
            }
        }
    }
    if (db.tables.has('bot_presets')) {
        root.botPresets = []
        for (const row of await active('SELECT * FROM bot_presets WHERE generation=? ORDER BY configured_index')) {
            try {
                root.botPresets.push(await details(row, 'preset'))
            } catch {
                book.missing++
            }
        }
    }
    addExtras(book, root)
    if (db.tables.has('asset_aliases')) {
        book.media = async (key) => {
            const [asset] = await active(
                'SELECT object_hash,size FROM asset_aliases WHERE generation=? AND logical_key=?',
                key
            )
            const hash = asset?.object_hash
            if (!/^[a-f0-9]{64}$/.test(hash)) return
            const file = book.archive.files.get('assets/objects/' + hash.slice(0, 2) + '/' + hash.slice(2))
            if (!file) return
            const data = await bytes(file, MAX_MEDIA)
            if (data.length !== asset.size || digest(data) !== hash) throw new Error('changed')
            return data
        }
    }
    return book
}
