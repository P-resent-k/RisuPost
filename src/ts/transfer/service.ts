import { tick } from 'svelte'
import { get } from 'svelte/store'
import { getDatabase } from '../storage/databaseAccess.svelte'
import { normalizeImportedTheme } from '../storage/presets'
import { flushSaves, requestImmediateSave, trackCharacterForSave, trackChatForSave } from '../storage/saveLoop.svelte'
import { ensureChatHydrated, fetchChatFromServer } from '../storage/chatStorage'
import { forageStorage } from '../storage/forageStorage'
import { setInlayAsset } from '../process/files/inlays'
import { chatDeselected, selectedCharID, settingsOpen } from '../stores.svelte'
import { screenRest } from '../sync/screenRest.svelte'
import { isAnyGenerating } from '../process/generationState'
import { transferBusy } from '../postTools/activity'
import { readDevice, updateDevice } from '../story/device'
import { prepare, snapshot, targetKey, type Choice, type Receipt, type Context, type Plan } from './prepare'
import { inlayData, type Attachment } from './media'
import { digest } from './pocket'
import { insert, removeReceipt, verify, undoScope } from './commit'
import type { Catalog } from './catalog'

const ledger = 'transfer:receipts'
export async function receipts() {
    return (await readDevice<Receipt[]>(ledger)) ?? []
}
function remember(item: Receipt) {
    return updateDevice<Receipt[]>(ledger, (prior = []) => [item, ...prior.filter((v) => v.id !== item.id)])
}
function forget(id: string) {
    return updateDevice<Receipt[]>(ledger, (prior = []) => prior.filter((v) => v.id !== id))
}
function checkDestination(valid: () => boolean) {
    if (screenRest.resting || screenRest.browsing || screenRest.switching || get(isAnyGenerating))
        throw new Error('inactive')
    if (!valid()) throw new Error('target')
}
async function locked<T>(work: () => Promise<T>) {
    const execute = async () => {
        if (get(transferBusy)) throw new Error('busy')
        transferBusy.set(true)
        try {
            return await work()
        } finally {
            transferBusy.set(false)
        }
    }
    if (typeof navigator !== 'undefined' && navigator.locks) {
        return navigator.locks.request('risupost-transfer', { ifAvailable: true }, (lock) => {
            if (!lock) throw new Error('busy')
            return execute()
        })
    }
    return execute()
}
async function lookup(id: string, inlay: boolean) {
    const data = await forageStorage.getItem(inlay ? 'inlay/' + id : id)
    if (!data?.length) return
    return inlay ? inlayData(data) : data
}
export async function review(book: Catalog, choice: Choice, signal: AbortSignal, progress: Context['progress']) {
    return prepare(book, choice, getDatabase(), await receipts(), {
        signal,
        progress,
        theme: normalizeImportedTheme,
        lookup
    })
}
async function writeMedia(item: Attachment, check: () => void) {
    const existing = await lookup(item.id, item.inlay)
    if (existing) {
        if (digest(existing) !== item.checksum) throw new Error('target')
        return
    }
    if (item.reuse) throw new Error('target')
    const bytes = await item.read()
    check()
    if (item.inlay) {
        const data = new Blob([new Uint8Array(bytes)], {
            type: item.type + '/' + (item.ext === 'jpg' ? 'jpeg' : item.ext)
        })
        await setInlayAsset(
            item.id,
            { data, name: item.id + '.' + item.ext, type: item.type, ext: item.ext },
            item.owner
        )
    } else {
        await forageStorage.setItem(item.id, bytes)
    }
    const stored = await lookup(item.id, item.inlay)
    if (!stored || digest(stored) !== item.checksum) throw new Error('copy')
}

async function persist(receipt: Receipt, undo = false) {
    for (const line of receipt.lines) {
        if (line.kind === 'characters' && !undo) trackCharacterForSave(line.id)
        if (line.kind === 'chats') {
            if (!undo) trackChatForSave(line.owner, line.id)
            if (!undo || getDatabase().characters.some((c) => c.chaId === line.owner)) trackCharacterForSave(line.owner)
        }
    }
    await tick()
    requestImmediateSave()
    if (!(await flushSaves())) throw new Error('pending')
}

async function confirm(receipt: Receipt) {
    const db = getDatabase()
    for (const ref of receipt.lines) {
        if (ref.kind !== 'chats') continue
        const card = db.characters.find((c) => c.chaId === ref.owner)
        const i = card?.chats.findIndex((r) => r.id === ref.id) ?? -1
        if (i < 0) throw new Error('pending')
        const chat = await ensureChatHydrated(card.chats, i, ref.owner)
        const saved = await fetchChatFromServer(ref.owner, i, ref.id)
        if (!chat || !saved || saved.id !== chat.id || snapshot('chats', saved) !== ref.snapshot) {
            throw new Error('pending')
        }
    }
    if (!verify(db, receipt)) throw new Error('pending')
    receipt.status = 'saved'
    await remember(receipt)
}

export async function commit(
    book: Catalog,
    plan: Plan,
    signal: AbortSignal,
    progress: (n: number) => void,
    valid: () => boolean
) {
    return locked(async () => {
        const check = () => {
            signal.throwIfAborted()
            checkDestination(valid)
        }
        check()
        if (!plan.additions.length) throw new Error('empty')
        const db = getDatabase()
        if (!(await flushSaves()) || plan.target !== targetKey(db)) throw new Error('target')
        await book.archive.verify?.()
        let done = 0
        for (const item of plan.media.items.values()) {
            check()
            await writeMedia(item, check)
            progress(++done)
        }
        await book.archive.verify?.()
        check()
        const receipt = plan.receipt
        receipt.time = Date.now()
        await remember(receipt)
        try {
            check()
            if (db !== getDatabase()) throw new Error('target')
            insert(db, plan)
        } catch (error) {
            await forget(receipt.id)
            throw error
        }
        // After a synchronous insert an offline server can still be saving
        // changes. Keep the pending receipt and retry verification, never insert twice.
        try {
            await persist(receipt)
            await confirm(receipt)
        } catch {
            throw new Error('pending')
        }
        return receipt
    })
}
export async function retryConfirmation(receipt: Receipt) {
    return locked(async () => {
        if (!(await flushSaves())) throw new Error('pending')
        await confirm(receipt)
    })
}
export async function previewUndo(receipt: Receipt, signal: AbortSignal) {
    if (!(await flushSaves())) throw new Error('target')
    const db = getDatabase()
    for (const line of receipt.lines) {
        signal.throwIfAborted()
        if (line.kind !== 'chats') continue
        const card = db.characters.find((c) => c.chaId === line.owner)
        const i = card?.chats.findIndex((c) => c.id === line.id) ?? -1
        if (i >= 0 && !(await ensureChatHydrated(card.chats, i, line.owner))) throw new Error('edited')
    }
    if (getDatabase() !== db) throw new Error('target')
    return undoScope(db, receipt)
}
export async function undoTransfer(receipt: Receipt, approved: Receipt, signal: AbortSignal, valid: () => boolean) {
    return locked(async () => {
        checkDestination(valid)
        const { remove, retained } = await previewUndo(receipt, signal)
        signal.throwIfAborted()
        checkDestination(valid)
        if (
            approved.id !== remove.id ||
            approved.lines.length !== remove.lines.length ||
            approved.lines.some((line, i) => line.id !== remove.lines[i].id)
        )
            throw new Error('edited')
        const db = getDatabase()
        const current = db.characters[get(selectedCharID)]?.chaId
        removeReceipt(db, remove)
        if (current) selectedCharID.set(db.characters.findIndex((c) => c.chaId === current))
        await persist(remove, true)
        if (retained.lines.length) await remember(retained)
        else await forget(receipt.id)
    })
}

export async function openImported(target: Receipt['target']) {
    const db = getDatabase()
    const idx = db.characters.findIndex((c) => c.chaId === target?.owner)
    const card = db.characters[idx]
    const room = card?.chats.findIndex((r) => r.id === target.id) ?? -1
    if (room < 0 || !(await ensureChatHydrated(card.chats, room, card.chaId))) throw new Error('missing')
    card.chatPage = room
    selectedCharID.set(idx)
    chatDeselected.set(false)
    settingsOpen.set(false)
}
