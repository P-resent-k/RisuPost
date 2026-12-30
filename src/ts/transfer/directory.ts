import { bytes, decodeText, MAX_MEDIA, validKey } from './files'
import { addCard, addRoom, addExtras, array, str, type Catalog, type Raw } from './catalog'
import { digest } from './pocket'

export async function readDirectory(book: Catalog) {
    const files = book.archive.files
    const read = async (path: string) => {
        if (!validKey(path)) throw new Error('damaged')
        return decodeText(await bytes(files.get(path)))
    }
    const json = async (path: string) => JSON.parse(await read(path))
    const index = await json('index/sidebar.json')
    if (!Array.isArray(index?.characters) || !index.collections) throw new Error('format')
    book.format = 'RisuBard / RisuVault'
    const mapping = 'index/character-directories.json'
    const directories = files.has(mapping) ? array((await json(mapping)).characters) : []
    const getDirectory = (id: string, entries: any[]) => {
        const leaf = str(entries.find((e) => e.id === id)?.directory) || str(id)
        if (!validKey(leaf) || leaf.includes('/')) throw new Error('damaged')
        return leaf
    }
    for (const summary of index.characters) {
        const id = summary.id
        const path = 'characters/' + getDirectory(id, directories) + '/'
        const refs = array(directories.find((item) => item.id === id)?.chats)
        if (!files.has(path + 'metadata.json')) {
            book.missing++
            continue
        }
        const data = await json(path + 'metadata.json')
        if (data.chaId && data.chaId !== id) {
            book.missing++
            continue
        }
        const card = addCard(book, { ...data, chaId: id })
        if (!card) continue
        for (const info of array(summary.chats)) {
            const base = path + 'chats/' + getDirectory(info.id, refs) + '/'
            const room = addRoom(
                card,
                info,
                async () => {
                    const meta = await json(base + 'metadata.json')
                    if (meta.id && meta.id !== info.id) throw new Error('damaged')
                    const contents = (await read(base + 'messages.jsonl'))
                        .split(/\r?\n/)
                        .filter((line) => line.trim())
                        .map((line) => JSON.parse(line))
                    return { ...meta, id: info.id, message: contents }
                },
                Number.isSafeInteger(info.messageCount) ? info.messageCount : undefined
            )
            if (
                info.legacyMessagePresent === false ||
                !files.has(base + 'metadata.json') ||
                !files.has(base + 'messages.jsonl')
            )
                room.blocked = 'missing'
        }
    }
    const collections: Raw = {}
    for (const [key, folder] of Object.entries({
        personas: 'personas',
        modules: 'modules',
        loreBook: 'lorebooks',
        botPresets: 'presets'
    })) {
        collections[key] = []
        for (const id of array(index.collections[key])) {
            const file = folder + '/' + getDirectory(id, []) + '.json'
            if (files.has(file)) collections[key].push(await json(file))
            else book.missing++
        }
    }
    addExtras(book, collections)
    const local = book.media
    book.media = async (key) => {
        const match = /^assets\/([0-9a-f]{64})\.([a-z0-9]{1,16})$/.exec(key)
        if (match) {
            const file = files.get('asset-store/' + match[1].slice(0, 2) + '/' + key.slice(7))
            if (file) {
                const data = await bytes(file, MAX_MEDIA)
                if (digest(data) !== match[1]) throw new Error('changed')
                return data
            }
        }
        return local(key)
    }
    return book
}
