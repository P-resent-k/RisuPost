import { Unpackr } from 'msgpackr/index-no-eval'
import { Sha256 } from '@aws-crypto/sha256-js'
import { DATABASE, decodeText, MAX_DATA, MAX_MEDIA, validKey } from './files'
import { addCard, addRoom, addExtras, str, type Catalog, type Raw } from './catalog'
import { readRisu } from './risu'
import type { ReadDatabase } from './sqlite'

export function digest(data: Uint8Array) {
    const hash = new Sha256()
    hash.update(data)
    return Array.from(hash.digestSync(), (b) => b.toString(16).padStart(2, '0')).join('')
}

async function kv(db: ReadDatabase, key: string) {
    if (!validKey(key) || !db.tables.has('kv')) return
    const max = key === DATABASE || key.startsWith('remotes/') ? MAX_DATA : MAX_MEDIA
    const [row] = await db.rows('SELECT value FROM kv WHERE key=? AND length(value)<=?', key, max)
    if (!(row?.value instanceof Uint8Array)) return
    if (row.value.length !== 13 || decodeText(row.value) !== '\0RISUCHUNKED\0') return row.value as Uint8Array
    if (!db.tables.has('manifest_chunks') || !db.tables.has('chunks')) throw new Error('missing')
    const [summary] = await db.rows(
        'SELECT sum(length(c.data)) n, count(*) pieces FROM manifest_chunks m LEFT JOIN chunks c ON c.hash=m.hash WHERE m.manifest_key=?',
        key
    )
    if (!summary.n || summary.n > max || summary.pieces > 160000) throw new Error(summary.n > max ? 'limit' : 'missing')
    const data = new Uint8Array(summary.n)
    let offset = 0
    for (let i = 0; i < summary.pieces; i += 128) {
        const batch = await db.rows(
            'SELECT m.seq, m.hash, c.data FROM manifest_chunks m LEFT JOIN chunks c ON c.hash=m.hash WHERE m.manifest_key=? AND m.seq>=? ORDER BY m.seq LIMIT 128',
            key,
            i
        )
        if (batch.length !== Math.min(128, summary.pieces - i)) throw new Error('missing')
        for (const [j, item] of batch.entries()) {
            if (!item.data || item.seq !== i + j || digest(item.data) !== item.hash) throw new Error('missing')
            data.set(item.data, offset)
            offset += item.data.length
        }
    }
    if (offset !== data.length) throw new Error('missing')
    return data
}

export async function readPocket(book: Catalog, db: ReadDatabase) {
    const local = book.media
    book.media = async (key) =>
        (await local(key)) || (validKey(key) && /^(assets|inlay)\//.test(key) ? kv(db, key) : undefined)
    if (db.tables.has('app_chats') || db.tables.has('data_state') || db.tables.has('app_data_state')) {
        return readKei(book, db)
    }
    book.format = 'PocketRisu · SQLite KV'
    const data = await kv(db, DATABASE)
    if (!data) throw new Error('missing')
    return readRisu(book, data, (k) => kv(db, k))
}

const unpacker = new Unpackr({ int64AsType: 'number', useRecords: false })
const decode = (value: Uint8Array): Raw => unpacker.decode(value)
async function readKei(book: Catalog, db: ReadDatabase) {
    if (db.tables.has('app_chats') && db.tables.has('chats')) throw new Error('ambiguous')
    const prefix = db.tables.has('app_chats') ? 'app_' : ''
    const has = (name: string) => db.tables.has(prefix + name)
    if (!['characters', 'chats', 'messages', 'data_state'].every(has)) throw new Error('incomplete')
    if (!(await db.rows('SELECT initialized FROM ' + prefix + 'data_state LIMIT 1'))[0]?.initialized)
        throw new Error('incomplete')
    book.format = 'PocketRisu-Kei' + (prefix ? ' · legacy' : '')
    const byOwner = new Map<string, ReturnType<typeof addCard>>()
    for (const r of await db.rows('SELECT character_id,payload FROM ' + prefix + 'characters ORDER BY position')) {
        const raw = decode(r.payload)
        if (raw.chaId && raw.chaId !== r.character_id) throw new Error('damaged')
        byOwner.set(r.character_id, addCard(book, { ...raw, chaId: r.character_id }))
    }
    for (const r of await db.rows(
        'SELECT character_id, chat_id, stub_payload FROM ' + prefix + 'chats ORDER BY character_id, position'
    )) {
        const owner = byOwner.get(r.character_id)
        if (!owner) continue
        const stub = decode(r.stub_payload)
        const id = r.chat_id
        if (stub.id && stub.id !== id) {
            book.missing++
            continue
        }
        addRoom(
            owner,
            { ...stub, id },
            async () => {
                const [body] = await db.rows(
                    'SELECT content_payload FROM ' + prefix + 'chats WHERE character_id=? AND chat_id=?',
                    owner.id,
                    id
                )
                const rows = await db.rows(
                    'SELECT position,payload FROM ' +
                        prefix +
                        'messages WHERE character_id=? AND chat_id=? ORDER BY position',
                    owner.id,
                    id
                )
                const chat = {
                    ...decode(body.content_payload),
                    ...stub,
                    id,
                    _stub: false,
                    message: rows.map((r) => decode(r.payload))
                } as Raw
                if (db.tables.has('bookmarks')) {
                    const marks = await db.rows(
                        'SELECT message_id,custom_name FROM bookmarks WHERE character_id=? AND chat_id=? ORDER BY sort_order',
                        owner.id,
                        id
                    )
                    chat.bookmarks = marks.map((m) => m.message_id)
                    chat.bookmarkNames = Object.fromEntries(
                        marks.filter((m) => str(m.custom_name)).map((m) => [m.message_id, m.custom_name])
                    )
                }
                return chat
            },
            typeof stub.messageCount === 'number' ? stub.messageCount : undefined
        )
    }
    const root: Raw = {}
    for (const key of ['personas', 'modules'])
        if (has(key))
            root[key] = (await db.rows('SELECT payload FROM ' + prefix + key + ' ORDER BY position')).map((r) =>
                decode(r.payload)
            )
    if (has('presets'))
        for (const [k, col] of [
            ['botPresets', 'bot'],
            ['themePresets', 'theme']
        ]) {
            root[k] = (
                await db.rows('SELECT payload FROM ' + prefix + 'presets WHERE collection=? ORDER BY position', col)
            ).map((r) => decode(r.payload))
        }
    if (has('root_fields')) {
        const row = (await db.rows('SELECT payload FROM ' + prefix + "root_fields WHERE field_key='loreBook'"))[0]
        if (row?.payload) root.loreBook = decode(row.payload)
    }
    addExtras(book, root)
    return book
}
