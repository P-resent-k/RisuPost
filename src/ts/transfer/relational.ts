import { addCard, addRoom, addExtras, array, str, type Catalog, type Raw } from './catalog'
import type { ReadDatabase, Row } from './sqlite'

const json = (v: unknown): Raw => (typeof v === 'string' ? JSON.parse(v) : {})

export async function readFastify(book: Catalog, db: ReadDatabase) {
    book.format = 'Risuai Fastify'
    const owners = new Map<string, ReturnType<typeof addCard>>()
    for (const row of await db.rows('SELECT id,data_json FROM characters ORDER BY position')) {
        const data = json(row.data_json)
        if (data.chaId && data.chaId !== row.id) throw new Error('damaged')
        owners.set(row.id, addCard(book, { ...data, chaId: row.id }))
    }
    for (const row of await db.rows('SELECT id,character_id,data_json FROM chats ORDER BY character_id,position')) {
        const card = owners.get(row.character_id)
        if (!card) continue
        const body = json(row.data_json)
        if (body.id && body.id !== row.id) {
            book.missing++
            continue
        }
        addRoom(card, { ...body, id: row.id }, async () => {
            if (!db.tables.has('messages')) return body
            const messages = await db.rows(
                'SELECT seq,json FROM messages WHERE chat_id=? AND alternate=0 ORDER BY seq',
                row.id
            )
            if (!messages.length && body.message?.length > 0) throw new Error('ambiguous')
            return { ...body, id: row.id, _stub: false, message: messages.map((r) => json(r.json)) }
        })
    }
    for (const [key, table] of Object.entries({
        personas: 'personas',
        modules: 'modules',
        loreBook: 'lore_books',
        botPresets: 'bot_presets'
    })) {
        if (!db.tables.has(table)) continue
        addExtras(book, {
            [key]: (await db.rows('SELECT data_json FROM ' + table + ' ORDER BY position')).map((r) =>
                json(r.data_json)
            )
        })
    }
    return book
}

function lore(r: Row) {
    return {
        id: r.lore_id,
        key: r.primary_key,
        secondkey: r.secondary_key,
        insertorder: r.insert_order,
        comment: r.comment,
        content: r.content,
        mode: r.mode,
        alwaysActive: !!r.always_active,
        selective: !!r.selective,
        activationPercent: r.activation_percent,
        useRegex: !!r.use_regex
    }
}

// Haejeok v4 also stores non-active branches. Never stitch different paths together.
function activeBranch(rows: Row[], links: Row[], head: string) {
    if (!links.length) return rows
    const parents = new Map(links.map((r) => [r.message_id, r.parent_message_id]))
    const messages = new Map(rows.map((r) => [r.id, r]))
    const seen = new Set<string>()
    const path: Row[] = []
    if (!head && rows.length) throw new Error('ambiguous')
    while (head) {
        if (seen.has(head) || !messages.has(head) || !parents.has(head)) throw new Error('missing')
        path.push(messages.get(head))
        seen.add(head)
        head = parents.get(head)
    }
    return path.reverse()
}

export async function readSea(book: Catalog, db: ReadDatabase, meta: string) {
    const current = meta === 'system__storage_meta'
    const historic = meta === 'storage_meta'
    const chars = current ? 'character__characters' : 'characters'
    const chats = current ? 'chat__chats' : 'chats'
    const messages = current ? 'chat__messages' : 'messages'
    const [info] = await db.rows('SELECT * FROM ' + meta)
    if (!info || info.initialized === 0) throw new Error('incomplete')
    book.format = 'Haejeok · ' + (info.schema_version || meta)
    const byOwner = new Map<string, ReturnType<typeof addCard>>()
    for (const r of await db.rows('SELECT * FROM ' + chars + ' ORDER BY position')) {
        const data = json(r.data_json)
        if (data.chaId && data.chaId !== r.id) throw new Error('damaged')
        const card = addCard(book, {
            ...data,
            chaId: r.id,
            type: r.kind,
            name: r.name,
            image: r.image ?? data.image,
            firstMessage: r.first_message ?? data.firstMessage,
            desc: r.description ?? data.desc,
            notes: r.notes ?? data.notes,
            creatorNotes: r.creator_notes ?? data.creatorNotes,
            exampleMessage: r.example_message ?? data.exampleMessage,
            personality: r.personality ?? data.personality,
            scenario: r.scenario ?? data.scenario,
            trashTime: r.trash_time
        })
        if (!card) continue
        byOwner.set(r.id, card)
        if (current) {
            if (db.tables.has('character__emotions'))
                card.raw.emotionImages = (
                    await db.rows(
                        'SELECT emotion,asset FROM character__emotions WHERE character_id=? ORDER BY position',
                        r.id
                    )
                ).map((e) => [e.emotion, e.asset])
            if (db.tables.has('character__assets'))
                card.raw.additionalAssets = (
                    await db.rows(
                        "SELECT * FROM character__assets WHERE character_id=? AND asset_source='additional' ORDER BY position",
                        r.id
                    )
                ).map((a) => [a.name, a.uri, a.extension])
            if (db.tables.has('character__lore_entries'))
                card.raw.globalLore = (
                    await db.rows('SELECT * FROM character__lore_entries WHERE character_id=? ORDER BY position', r.id)
                ).map(lore)
        }
    }
    for (const r of await db.rows('SELECT * FROM ' + chats + ' ORDER BY character_id,position')) {
        const card = byOwner.get(r.character_id)
        if (!card) continue
        const data = json(r.data_json)
        const meta = {
            ...data,
            id: r.id,
            name: r.name,
            note: r.note ?? data.note,
            bindedPersona: r.bound_persona_id ?? data.bindedPersona,
            lastDate: r.last_message_time
        }
        const room = addRoom(card, meta, async () => {
            if ((data.id && data.id !== r.id) || r.messages_loaded === 0) throw new Error('missing')
            let rows = await db.rows('SELECT * FROM ' + messages + ' WHERE chat_id=? ORDER BY position', r.id)
            if (current && db.tables.has('chat__message_branch_links')) {
                const links = await db.rows('SELECT * FROM chat__message_branch_links WHERE chat_id=?', r.id)
                if (links.length) {
                    const [branch] = await db.rows(
                        'SELECT b.head_message_id FROM chat__branches b JOIN chat__active_branches a ON a.chat_id=b.chat_id AND a.branch_id=b.id WHERE b.chat_id=?',
                        r.id
                    )
                    rows = activeBranch(rows, links, branch?.head_message_id)
                }
            }
            const message = rows.map((m) => {
                const v = historic ? json(m.data_json) : {}
                if (m.content_text == null && typeof v.data !== 'string') throw new Error('unsupported')
                return {
                    ...v,
                    chatId: m.id,
                    role: m.role,
                    data: m.content_text ?? v.data,
                    time: m.sent_time ?? v.time,
                    name: m.sender_name ?? v.name,
                    saying: m.saying_character_id ?? v.saying,
                    isComment: !!(m.is_comment ?? v.isComment),
                    disabled:
                        m.disabled_scope == null
                            ? v.disabled
                            : m.disabled_scope === 'allBefore'
                              ? 'allBefore'
                              : m.disabled_scope === 'true'
                }
            })
            if (data.message?.length && !message.length) throw new Error('missing')
            const chat: Raw = { ...meta, message, _stub: false }
            if (current && db.tables.has('chat__bookmarks')) {
                const marks = await db.rows('SELECT * FROM chat__bookmarks WHERE chat_id=? ORDER BY position', r.id)
                chat.bookmarks = marks.map((m) => m.message_id)
                chat.bookmarkNames = Object.fromEntries(
                    marks.filter((m) => str(m.name)).map((m) => [m.message_id, m.name])
                )
            }
            if (current && db.tables.has('chat__lore_entries'))
                chat.localLore = (
                    await db.rows('SELECT * FROM chat__lore_entries WHERE chat_id=? ORDER BY position', r.id)
                ).map(lore)
            return chat
        })
        if (r.messages_loaded === 0) room.blocked = 'missing'
    }
    if (current) {
        const root: Raw = {}
        if (db.tables.has('system__personas'))
            root.personas = (await db.rows('SELECT * FROM system__personas ORDER BY position')).map((r) => ({
                id: r.persona_id,
                name: r.name,
                icon: r.icon,
                note: r.note,
                personaPrompt: r.prompt
            }))
        if (db.tables.has('system__modules'))
            root.modules = (
                await db.rows('SELECT module_id,name,description FROM system__modules ORDER BY position')
            ).map((r) => ({ id: r.module_id, name: r.name, description: r.description }))
        if (db.tables.has('system__global_lorebooks') && db.tables.has('system__global_lore_entries')) {
            root.loreBook = []
            for (const row of await db.rows('SELECT * FROM system__global_lorebooks ORDER BY position')) {
                const items = await db.rows(
                    'SELECT * FROM system__global_lore_entries WHERE setting_key=? AND book_position=? ORDER BY position',
                    row.setting_key,
                    row.position
                )
                root.loreBook.push({ name: row.name, data: items.map(lore) })
            }
        }
        addExtras(book, root)
    }
    return book
}
