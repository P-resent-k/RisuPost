import { v4 as uuid } from 'uuid'
import { artId, imageExtension, normalizeLook, type Illustration } from '../postTools/illustrations'
import { comicPage } from '../postTools/comic'
import { sourceOf } from '../postTools/sceneSources'
import type { Chat } from '../storage/databaseTypes'
import { array, str, type Catalog, type Raw } from './catalog'
import { bytes, decodeText, MAX_MEDIA, validKey } from './files'
import { digest } from './pocket'
import { prose } from './project'

export interface Attachment {
    id: string
    checksum: string
    inlay: boolean
    ext: string
    type: 'image' | 'video' | 'audio'
    owner?: { charId: string; chatId?: string }
    size: number
    read: () => Promise<Uint8Array>
    reuse: boolean
}
export type Lookup = (id: string, inlay: boolean) => Promise<Uint8Array | undefined>
const token = /\{\{(inlay|inlayed|inlayeddata)::([^{}]+?)\}\}/gi
const idPattern = /^[A-Za-z0-9_-]{1,160}$/

function format(data: Uint8Array): Pick<Attachment, 'type' | 'ext'> | undefined {
    const ext = imageExtension(data)
    if (ext) return { type: 'image', ext }
    const head = String.fromCharCode(...data.subarray(0, 12))
    if (/^GIF8[79]a/.test(head)) return { type: 'image', ext: 'gif' }
    if (head.startsWith('RIFF') && head.endsWith('WAVE')) return { type: 'audio', ext: 'wav' }
    if (head.startsWith('OggS')) return { type: 'audio', ext: 'ogg' }
    if (head.startsWith('ID3') || (data[0] === 255 && (data[1] & 0xe0) === 224)) return { type: 'audio', ext: 'mp3' }
    if (head.slice(4, 8) === 'ftyp') return { type: 'video', ext: 'mp4' }
    if (head.startsWith('\x1a\x45\xdf\xa3')) return { type: 'video', ext: 'webm' }
}
export function embeddedData(url: string) {
    if (!/^data:(image|video|audio)\/[\w+.-]+;base64,/i.test(url) || url.length > MAX_MEDIA * 1.4) return
    try {
        const bin = atob(url.slice(url.indexOf(',') + 1))
        return Uint8Array.from(bin, (v) => v.charCodeAt(0))
    } catch {
        return
    }
}
export function inlayData(data: Uint8Array) {
    if (data?.[0] !== 123) return data
    try {
        return embeddedData(str(JSON.parse(decodeText(data)).data))
    } catch {
        return
    }
}

export class Attachments {
    readonly items = new Map<string, Attachment>()
    readonly absent = new Set<string>()
    private refs = new Map<string, string>()
    private diskInlays = new Map<string, string>()
    private indexed = false
    private cached = 0
    constructor(
        private source: Catalog,
        private lookup: Lookup,
        private signal: AbortSignal,
        private progress: (n: number) => void,
        private cacheLimit = 48 * 1024 ** 2
    ) {}

    private async inlay(id: string) {
        if (!idPattern.test(id)) return
        if (!this.indexed) {
            for (const name of this.source.archive.files.keys()) {
                const m = /^inlays\/([\w-]+)\.(?:jpe?g|webp|gif|png|avif|wav|mp3|mp4|ogg|webm)$/i.exec(name)
                if (m) this.diskInlays.set(m[1], name)
            }
            this.indexed = true
        }
        const path = this.diskInlays.get(id)
        if (path) return bytes(this.source.archive.files.get(path), MAX_MEDIA)
        const data = await this.source.media('inlay/' + id)
        return data ? inlayData(data) : undefined
    }
    private async read(key: string, inlay: boolean) {
        if (inlay) return this.inlay(key)
        if (key.startsWith('data:')) return embeddedData(key)
        if (validKey(key) && key.startsWith('assets/')) return this.source.media(key)
    }

    // Only local sources can be read again. Keep account downloads and small
    // selections, and re-check a disk-backed item just before it is written.
    private reader(key: string, inlay: boolean, data: Uint8Array, checksum: string, reuse: boolean) {
        if (!reuse && (this.source.archive.fetchKey || this.cached + data.length <= this.cacheLimit)) {
            this.cached += data.length
            const copy = new Uint8Array(data)
            return async () => copy
        }
        return this.verifiedReader(key, inlay, checksum)
    }
    private verifiedReader(key: string, inlay: boolean, checksum: string) {
        return async () => {
            const data = await this.read(key, inlay)
            if (!data || digest(data) !== checksum) throw new Error('changed')
            return data
        }
    }

    async resolve(key: string, inlay: boolean, owner?: Attachment['owner']) {
        if (!key) return ''
        this.signal.throwIfAborted()
        const ref = (inlay ? 'i:' : 'a:') + key
        if (this.refs.has(ref)) return this.refs.get(ref)
        if (this.absent.has(ref)) return ''
        const data = await this.read(key, inlay)
        const mime = data && format(data)
        if (!mime || !data || data.length > MAX_MEDIA) {
            this.absent.add(ref)
            return ''
        }
        const checksum = digest(data)
        const index = (inlay ? 'inlay:' : 'asset:') + checksum
        const known = this.items.get(index)
        if (known) {
            this.refs.set(ref, known.id)
            return known.id
        }
        const candidate = inlay ? (/^[a-f0-9-]{36}$/i.test(key) ? key : '') : 'assets/' + checksum + '.' + mime.ext
        const existing = candidate ? await this.lookup(candidate, inlay) : undefined
        const reuse = !!existing && existing.length === data.length && digest(existing) === checksum
        const id = reuse ? candidate : inlay ? uuid() : existing ? 'assets/' + uuid() + '.' + mime.ext : candidate
        const read = this.reader(key, inlay, data, checksum, reuse)
        this.items.set(index, { ...mime, id, inlay, checksum, reuse, owner, size: data.length, read })
        this.refs.set(ref, id)
        this.progress(this.items.size)
        return id
    }
    async rewrite(raw: Raw, owner?: Attachment['owner']) {
        for (const k of ['image', 'icon', 'customBackground']) {
            if (typeof raw[k] === 'string') raw[k] = await this.resolve(raw[k], false, owner)
        }
        for (const field of ['emotionImages', 'additionalAssets', 'assets']) {
            if (!Array.isArray(raw[field])) continue
            for (const row of raw[field]) row[1] = await this.resolve(row[1], false, owner)
            raw[field] = raw[field].filter((row: string[]) => !!row[1])
        }
        const fields: Array<[Raw, string]> = []
        function scan(v: Raw) {
            for (const [key, value] of Object.entries(v)) {
                if (typeof value === 'string' && value.includes('{{')) fields.push([v, key])
                else if (value && typeof value === 'object') scan(value)
            }
        }
        scan(raw)
        for (const [item, key] of fields) {
            for (const m of item[key].matchAll(token)) await this.resolve(m[2], true, owner)
            item[key] = item[key].replace(token, (_v: string, kind: string, id: string) => {
                const renamed = this.refs.get('i:' + id)
                return renamed ? '{{' + kind + '::' + renamed + '}}' : '[image unavailable]'
            })
        }
    }
    async art(raw: Raw, chat: Chat, ids: Map<string, string>, charId: string) {
        const items: Illustration[] = []
        const mapped = async (ref: string) => {
            const old = artId(ref)
            if (!old) return ''
            const id = await this.resolve(old, true, { charId, chatId: chat.id })
            return id ? '{{inlay::' + id + '}}' : ''
        }
        for (const art of array(raw.postArt?.items)) {
            const ref = await mapped(art?.ref)
            if (!ref) continue
            let comic = comicPage(art.comic)
            if (comic) {
                for (const f of comic.frames) f.ref = await mapped(f.ref)
                comic = comicPage(comic)
            }
            const source = chat.message.find((m) => m.chatId === ids.get(art.source?.id))
            const original = source ? raw.message.find((m: Raw) => m.chatId === art.source.id) : null
            const attached = !!(art.attached && source && original && sourceOf(original).hash === art.source.hash)
            items.push({
                ...normalizeLook(),
                ref,
                at: Number(art.at) || 0,
                provider: str(art.provider),
                scene: prose(art.scene),
                width: Number(art.width) || 0,
                height: Number(art.height) || 0,
                comic,
                favorite: art.favorite === true,
                caption: prose(art.caption),
                attached,
                paragraph: typeof art.paragraph === 'number' ? art.paragraph : undefined,
                source: source ? sourceOf(source) : undefined
            })
        }
        if (items.length) chat.postArt = { items }
    }
}
