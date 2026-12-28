import type { Chat } from './database.svelte'
import { performanceFeatures } from '../performanceOptions'
import { createFingerprintReader, createMessageFingerprinter, prefixFingerprint } from './chatFingerprint'
import { yieldTask } from '../gui/yieldTask'

// Chat delta sync — transfer only what changed for long chats.
//
// Loading: the browser keeps a copy of recently opened long chats in
// IndexedDB. Opening one sends the copy's message count and prefix
// fingerprint; the server returns only the messages after it when its own
// first messages fingerprint the same, otherwise the whole chat as before.
//
// Saving: append/truncate and legacy servers use the unchanged prefix as
// before. Servers advertising an edit version also accept replacements at
// specific positions in the same ordered set of messages. These require the
// entire previous sequence AND the server's metadata version to match. A
// conflict must never turn into an unconditional full write.
//
// Nothing here puts a partial chat into memory: a chat is either assembled
// complete (verified prefix + fetched rest) or fetched whole.

export interface ChatSaveBase {
    count: number
    fp: string
    edits?: { version: string, positions: number[], resultFp: string }
}

export type ChatSaveResult = 'ok' | 'base-mismatch' | 'unsupported' | { editVersion: string }
export type ChatFetchResult = { chat: Chat, deltaBase: number | null, editVersion?: string } | null
export class ChatEditConflictError extends Error {
    constructor() {
        super('Chat changed on the server. Reload before saving this edit.')
        this.name = 'ChatEditConflictError'
    }
}

export interface ChatDeltaTransport {
    fetchChatContentDelta(chaId: string, chatIndex: number, chatId: string, base: { count: number, fp: string } | null, discardPrefix?: () => void): Promise<ChatFetchResult>
    saveChatContentDelta(chaId: string, chatIndex: number, chatId: string, chat: any, base: ChatSaveBase | null): Promise<ChatSaveResult>
}

export interface ChatCopyEntry {
    chat: Chat
    fingerprints?: string[]
}

export interface ChatCopyStore {
    get(key: string): Promise<Chat | null>
    put(key: string, chat: Chat, fingerprints?: string[]): Promise<void>
    /** Optional fast path returning stored message fingerprints alongside the copy. */
    getEntry?(key: string): Promise<ChatCopyEntry | null>
    /** True when put() synchronously snapshots chat (e.g. open IDB store.put), avoiding a duplicate structuredClone. */
    readonly syncSnapshotPut?: boolean
}

// Only long chats are worth a local copy; short ones load fast anyway.
export const CACHE_MIN_MESSAGES = 40
export const CACHE_MAX_ENTRIES = 24
const MAX_EDIT_ROWS = 32
const MIN_SAVED_ROWS = 32
const FINGERPRINT_SLICE_MS = 8
// A blocked IndexedDB open/transaction (e.g. during WebView recovery)
// must not keep a server-backed chat stuck behind its optional cache.
const CACHE_READ_TIMEOUT_MS = 500

function chatCopyKey(chaId: string, chatId: string) {
    return `${chaId}|${chatId}`
}

function isUsableCopy(chat: any): chat is Chat {
    return !!chat && typeof chat === 'object' && Array.isArray(chat.message) && chat.message.length > 0 && !chat._placeholder
}

function hasValidFingerprints(fingerprints: unknown, count: number): fingerprints is string[] {
    if (!Array.isArray(fingerprints) || fingerprints.length !== count) return false
    for (const fp of fingerprints) {
        if (typeof fp !== 'string' || !/^[a-f0-9]{16}$/.test(fp)) return false
    }
    return true
}

async function readCopy(copies: ChatCopyStore, key: string): Promise<ChatCopyEntry | null> {
    const read = copies.getEntry ? copies.getEntry(key) : copies.get(key).then(chat => chat ? { chat } : null)
    let timer: ReturnType<typeof setTimeout>
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Chat cache read timed out')), CACHE_READ_TIMEOUT_MS)
    })
    try {
        return await Promise.race([read, timeout])
    } finally {
        clearTimeout(timer!)
    }
}

async function messageFingerprintsChunked(
    messages: readonly unknown[],
    nulls: Map<number, string>,
    { expected, signal, offset = 0 }: { expected?: string[], signal?: AbortSignal, offset?: number } = {},
): Promise<string[]> {
    let out = expected ?? new Array<string>(messages.length)
    const read = createFingerprintReader()
    let sliceStart = typeof performance !== 'undefined' ? performance.now() : 0
    for (let i = 0; i < messages.length; i++) {
        const { fingerprint: fp, nullFingerprint } = read(messages[i])
        if (nullFingerprint) nulls.set(offset + i, nullFingerprint)
        if (expected) {
            if ((nullFingerprint || fp) !== expected[i]) throw new Error('Cached chat does not match its fingerprints')
            // IDB stores exact hashes for GET. Ordinary POST still uses the
            // legacy ones, so copy only if the two representations differ.
            if (nullFingerprint) {
                if (out === expected) out = expected.slice()
                out[i] = fp
            }
        } else out[i] = fp
        if (typeof performance !== 'undefined' && performance.now() - sliceStart >= FINGERPRINT_SLICE_MS) {
            await yieldTask()
            if (signal?.aborted) throw new Error('Cached chat no longer needed')
            sliceStart = performance.now()
        }
    }
    return out
}

interface SavedChat {
    fingerprints: string[]
    edits?: { version: string, ids: string[], nulls: Map<number, string> }
}

// Capture immutable IDs alongside fingerprints before encoding. Do not retain
// any message objects or duplicate the text of a long conversation.
function captureIds(messages: Chat['message']): string[] | undefined {
    if (messages.length < CACHE_MIN_MESSAGES) return
    const ids = new Array<string>(messages.length)
    for (let i = 0; i < messages.length; i++) {
        const id = messages[i]?.chatId
        if (typeof id !== 'string' || !id) return
        ids[i] = id
    }
    return ids
}

function sameRow(known: SavedChat, next: string[], nulls: Map<number, string>, i: number) {
    const previous = known.edits?.nulls
    return next[i] === known.fingerprints[i]
        && (!previous || (!previous.size && !nulls.size) || previous.get(i) === nulls.get(i))
}

function editBase(known: SavedChat, ids: string[], next: string[], nulls: Map<number, string>, shared: number): ChatSaveBase | undefined {
    const old = known.fingerprints
    const count = next.length
    // Keep small tails, reorders, appends and bulk edits on the original path.
    if (!known.edits || count !== old.length || count - shared <= MIN_SAVED_ROWS) return
    const positions: number[] = []
    for (let i = shared; i < count; i++) {
        if (ids[i] !== known.edits.ids[i]) return
        if (!sameRow(known, next, nulls, i)) {
            if (positions.length === MAX_EDIT_ROWS) return
            positions.push(i)
        }
    }
    if (count - shared - positions.length < MIN_SAVED_ROWS || new Set(ids).size !== count) return
    return {
        count,
        fp: prefixFingerprint(old, count, known.edits.nulls),
        edits: { version: known.edits.version, positions, resultFp: prefixFingerprint(next, count, nulls) },
    }
}

export function createChatDeltaSync(transport: ChatDeltaTransport, copies: ChatCopyStore) {
    const serverFingerprints = new Map<string, SavedChat>()
    // Independent of LRU eviction: an evicted conflict must not silently
    // turn the next queued write into a full replacement.
    const conflicts = new Set<string>()
    const activeReads = new Map<string, AbortController>()
    const forSave = createMessageFingerprinter()
    let retained = 0
    function remember(key: string, fingerprints: string[], nulls: Map<number, string>, ids?: string[], version?: string) {
        retained -= serverFingerprints.get(key)?.fingerprints.length ?? 0
        serverFingerprints.delete(key)
        retained += fingerprints.length
        serverFingerprints.set(key, { fingerprints, edits: ids && version ? { ids, version, nulls } : undefined })
        while (serverFingerprints.size > 1 && (serverFingerprints.size > 64 || retained > 100_000)) {
            const [old, list] = serverFingerprints.entries().next().value!
            serverFingerprints.delete(old)
            retained -= list.fingerprints.length
        }
    }

    async function fetchChat(chaId: string, chatIndex: number, chatId: string): Promise<Chat | null> {
        const key = chatCopyKey(chaId, chatId)
        activeReads.get(key)?.abort()
        const read = new AbortController()
        activeReads.set(key, read)
        try {
            // Do not start a read against a superseded write. An open already
            // underway when a conflict occurs must not clear that conflict.
            const save = saveQueues.get(key)
            if (save) {
                await save
                if (read.signal.aborted || conflicts.has(key)) return null
            }
            return await fetchCurrentChat(key, chaId, chatIndex, chatId, read.signal)
        } catch (error) {
            if (read.signal.aborted) return null
            throw error
        } finally {
            if (activeReads.get(key) === read) activeReads.delete(key)
        }
    }

    async function fetchCurrentChat(key: string, chaId: string, chatIndex: number, chatId: string, signal: AbortSignal): Promise<Chat | null> {
        let copy: Chat | null = null
        let copyFingerprints: string[] | null = null
        const copyNulls = new Map<number, string>()
        let cachedFingerprints = false
        let cacheAvailable = true
        try {
            const entry = conflicts.has(key) ? null : await readCopy(copies, key)
            if (signal.aborted) return null
            if (entry && isUsableCopy(entry.chat)) {
                copy = entry.chat
                if (hasValidFingerprints(entry.fingerprints, copy.message.length)) {
                    copyFingerprints = entry.fingerprints
                    cachedFingerprints = true
                } else {
                    copyFingerprints = await messageFingerprintsChunked(copy.message, copyNulls, { signal })
                }
            }
        } catch {
            // Do not retain large pending writes behind a blocked database.
            cacheAvailable = !!copy
            copy = null
            copyFingerprints = null
        }
        if (signal.aborted) return null
        const base = copy && copyFingerprints
            ? { count: copy.message.length, fp: prefixFingerprint(copyFingerprints, copy.message.length, copyNulls) }
            : null

        // The server verifies the stored hashes, not the bytes read out of
        // IDB. Check those concurrently. Never expose a stale or partial
        // prefix, even when the server accepted its advertised fingerprints.
        const check = cachedFingerprints ? new AbortController() : null
        if (check) signal.addEventListener('abort', () => check.abort(), { once: true })
        const discard = check && performanceFeatures.cancelUnusedCopyCheck ? () => check.abort() : undefined
        const request = transport.fetchChatContentDelta(chaId, chatIndex, chatId, base, discard)
        const verified = check && copy && copyFingerprints
            ? messageFingerprintsChunked(copy.message, copyNulls, { expected: copyFingerprints, signal: check.signal }).catch(() => null)
            : copyFingerprints
        let result: ChatFetchResult
        let retryFull = false
        try {
            result = await request
            if (check && !performanceFeatures.cancelUnusedCopyCheck) await verified
            if (signal.aborted) return null
            // A whole response, a missing chat and a failed request never use
            // the local prefix. Stop checking it at the next yield. Only a
            // matching partial response must wait for every cached message.
            if (result && result.deltaBase !== null) {
                if (result.deltaBase === base?.count) copyFingerprints = await verified
                retryFull = result.deltaBase !== base?.count || !copyFingerprints
            }
        } finally {
            check?.abort()
        }
        if (signal.aborted) return null
        if (retryFull) {
            if (base) result = await transport.fetchChatContentDelta(chaId, chatIndex, chatId, null)
            if (result && result.deltaBase !== null) throw new Error('Unexpected chat delta on full request')
        }
        if (!result || signal.aborted) return null

        let full: Chat = result.chat
        let fingerprints: string[]
        const nulls = result.deltaBase === null ? new Map<number, string>() : copyNulls
        if (result.deltaBase !== null && copy && copyFingerprints && result.deltaBase === copy.message.length) {
            full = { ...result.chat, message: copy.message.concat(result.chat.message) }
            const tail = result.chat.message.length > 0
                ? await messageFingerprintsChunked(result.chat.message, nulls, { offset: copy.message.length, signal })
                : []
            fingerprints = tail.length > 0 ? copyFingerprints.concat(tail) : copyFingerprints
        } else {
            fingerprints = await messageFingerprintsChunked(full.message ?? [], nulls, { signal })
        }
        if (signal.aborted) return null
        remember(key, fingerprints, nulls, result.editVersion ? captureIds(full.message) : undefined, result.editVersion)
        conflicts.delete(key)

        // The copy supplies only the prefix. If the server returned no
        // extra lines and the stored entry already carries fingerprints,
        // there is no reason to write an identical multi-MB prefix back to IDB.
        const unchangedWithFingerprints = !!(
            copy && cachedFingerprints &&
            result.deltaBase === copy.message.length &&
            full.message.length === copy.message.length
        )
        if (cacheAvailable && (full.message?.length ?? 0) >= CACHE_MIN_MESSAGES && !unchangedWithFingerprints) {
            const exact = nulls.size ? fingerprints.slice() : fingerprints
            for (const [i, fp] of nulls) exact[i] = fp
            if (copies.syncSnapshotPut) {
                // IndexedDB store.put() runs structured clone synchronously at
                // call time, so cloning beforehand would clone the multi-MB chat twice.
                void copies.put(key, full, exact).catch(() => {})
            } else {
                // Clone now, while `full` is still a plain object (it becomes
                // reactive state once the caller applies it).
                let snapshot: Chat | null = null
                try {
                    snapshot = structuredClone(full)
                } catch {
                    snapshot = null
                }
                if (snapshot) void copies.put(key, snapshot, exact).catch(() => {})
            }
        }
        return full
    }

    // Saves of one chat run one at a time, in call order: autosave, job
    // recovery and plugin writes all save through here, and a slower earlier
    // request finishing last would replace the newer chat on the server.
    // With nothing in flight a save starts at once, so its content is taken
    // at the call as before.
    const saveQueues = new Map<string, Promise<void>>()

    function saveChat(chaId: string, chatIndex: number, chatId: string, chat: Chat): Promise<void> {
        const key = chatCopyKey(chaId, chatId)
        activeReads.get(key)?.abort()
        const previous = saveQueues.get(key)
        const run = previous
            ? previous.then(() => saveChatNow(chaId, chatIndex, chatId, chat))
            : saveChatNow(chaId, chatIndex, chatId, chat)
        const settled = run.then(() => {}, () => {})
        saveQueues.set(key, settled)
        void settled.then(() => {
            if (saveQueues.get(key) === settled) saveQueues.delete(key)
        })
        return run
    }

    async function saveChatNow(chaId: string, chatIndex: number, chatId: string, chat: Chat, mode: 'auto' | 'prefix' | 'full' = 'auto'): Promise<void> {
        const key = chatCopyKey(chaId, chatId)
        if (conflicts.has(key)) throw new ChatEditConflictError()
        const known = mode === 'full' ? undefined : serverFingerprints.get(key)
        const messages = chat.message ?? []
        // Fingerprints, delta body and encoding are all taken synchronously
        // below, so they describe the same chat content even if it keeps
        // changing (streaming) while the request is in flight.
        const nulls = new Map<number, string>()
        const fingerprints = forSave(messages, nulls)
        const ids = chat.id === chatId ? captureIds(messages) : undefined
        let shared = 0
        if (known) {
            const max = Math.min(known.fingerprints.length, fingerprints.length)
            while (shared < max && sameRow(known, fingerprints, nulls, shared)) shared++
        }
        const sparse = performanceFeatures.sparseChatEdits && mode === 'auto' && known && ids
            ? editBase(known, ids, fingerprints, nulls, shared) : undefined
        const base: ChatSaveBase | null = sparse ?? (shared > 0 ? { count: shared, fp: prefixFingerprint(fingerprints, shared) } : null)
        const body = !base ? chat : {
            ...chat,
            message: base.edits ? base.edits.positions.map(i => messages[i]) : messages.slice(shared),
        }
        const outcome = await transport.saveChatContentDelta(chaId, chatIndex, chatId, body, base)
        if (outcome === 'unsupported') {
            // A downgraded server rejected PATCH before processing it.
            if (!sparse) throw new Error('Server rejected a regular chat save')
            return saveChatNow(chaId, chatIndex, chatId, chat, 'prefix')
        }
        if (outcome === 'base-mismatch') {
            if (sparse || mode === 'prefix') {
                conflicts.add(key)
                throw new ChatEditConflictError()
            }
            if (!base) throw new Error('Server rejected a full chat save')
            // Legacy prefix mismatch. Take a fresh snapshot in case the
            // conversation changed during the first request.
            return saveChatNow(chaId, chatIndex, chatId, chat, 'full')
        }
        remember(key, fingerprints, nulls, ids, typeof outcome === 'object' ? outcome.editVersion : undefined)
    }

    return { fetchChat, saveChat }
}

// ── IndexedDB copy store ────────────────────────────────────────────────────

const DB_NAME = 'pocketrisu-chat-copies'
const STORE = 'chats'

let dbPromise: Promise<IDBDatabase> | null = null
let openedDb: IDBDatabase | null = null

function openCopyDb(): Promise<IDBDatabase> {
    if (dbPromise) return dbPromise
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
        if (typeof indexedDB === 'undefined') {
            reject(new Error('IndexedDB unavailable'))
            return
        }
        const request = indexedDB.open(DB_NAME, 1)
        request.onupgradeneeded = () => {
            const db = request.result
            if (!db.objectStoreNames.contains(STORE)) {
                const store = db.createObjectStore(STORE, { keyPath: 'key' })
                store.createIndex('usedAt', 'usedAt')
            }
        }
        request.onsuccess = () => {
            const db = request.result
            openedDb = db
            const reset = () => {
                if (openedDb === db) {
                    openedDb = null
                    dbPromise = null
                }
            }
            db.onclose = reset
            db.onversionchange = () => { reset(); db.close() }
            resolve(db)
        }
        request.onerror = () => reject(request.error)
    })
    dbPromise.catch(() => { dbPromise = null; openedDb = null })
    return dbPromise
}

function done(tx: IDBTransaction): Promise<void> {
    return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error)
        tx.onabort = () => reject(tx.error)
    })
}

function writeCopyRecord(db: IDBDatabase, key: string, chat: Chat, fingerprints?: string[]): Promise<void> {
    const tx = db.transaction(STORE, 'readwrite')
    const store = tx.objectStore(STORE)
    store.put(fingerprints ? { key, chat, fingerprints, usedAt: Date.now() } : { key, chat, usedAt: Date.now() })
    // Evict least recently written copies. A hit never rewrites a blob.
    const countRequest = store.count()
    countRequest.onsuccess = () => {
        let excess = countRequest.result - CACHE_MAX_ENTRIES
        if (excess <= 0) return
        const cursorRequest = store.index('usedAt').openCursor()
        cursorRequest.onsuccess = () => {
            const cursor = cursorRequest.result
            if (!cursor || excess <= 0) return
            if (cursor.primaryKey !== key) {
                cursor.delete()
                excess--
            }
            cursor.continue()
        }
    }
    return done(tx)
}

export const indexedDbChatCopies: ChatCopyStore = {
    // Both the open transaction and the reopen fallback below snapshot
    // synchronously. Even a connection closing mid-request needs only one clone.
    syncSnapshotPut: true,
    async getEntry(key) {
        const db = await openCopyDb()
        const tx = db.transaction(STORE, 'readonly')
        const store = tx.objectStore(STORE)
        const record = await new Promise<any>((resolve, reject) => {
            const request = store.get(key)
            request.onsuccess = () => resolve(request.result)
            request.onerror = () => reject(request.error)
        })
        await done(tx)
        if (!record?.chat) return null
        return { chat: record.chat, fingerprints: record.fingerprints }
    },
    async get(key) {
        const entry = await indexedDbChatCopies.getEntry!(key)
        return entry?.chat ?? null
    },
    put(key, chat, fingerprints) {
        // When the DB is already open (always true right after getEntry), start
        // the transaction synchronously so store.put() snapshots the plain chat
        // before the caller wraps/mutates it — no separate structuredClone needed.
        if (openedDb) {
            try {
                return writeCopyRecord(openedDb, key, chat, fingerprints)
            } catch {
                openedDb = null
                dbPromise = null
            }
        }
        let snapshot: Chat
        try {
            snapshot = structuredClone(chat)
        } catch {
            return Promise.resolve()
        }
        return openCopyDb().then((db) => writeCopyRecord(db, key, snapshot, fingerprints))
    },
}
