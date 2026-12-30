import { toast } from 'svelte-sonner'
import { get } from 'svelte/store'
import { DBState } from 'src/ts/stores.svelte'
import type { Message } from 'src/ts/storage/databaseTypes'
import { chatGenKey, generationStates } from 'src/ts/process/generationState'
import { cloneVars, getTurnSnapshots, replaceTurnSnapshots, type ScriptStateMap, type TurnVarSnapshot } from 'src/ts/chatTools/rpgStateSnapshots'

export interface ChatUndoEntry {
    id: string
    chaId: string
    chatId: string
    label: string
    messages: Message[]
    scriptstate?: ScriptStateMap
    snapshots: TurnVarSnapshot[]
    at: number
    // Partial corrections use a checked inverse patch. Restoring a whole
    // chat snapshot here would also remove later replies.
    range?: { messageId: string, apply:(room:import('../storage/databaseTypes').Chat)=>boolean }
}

const MAX_UNDO = 10
const TOAST_MS = 10_000

let stack: ChatUndoEntry[] = []
let seq = 0

function cloneMessages(messages: Message[]): Message[] {
    try {
        // Unwrap Svelte 5 proxies cleanly without losing nested fields.
        return JSON.parse(JSON.stringify(messages)) as Message[]
    } catch {
        return messages.map(m => ({ ...m }))
    }
}

function isKo(): boolean {
    return DBState.db?.language === 'ko'
}

/**
 * Snapshots a chat's messages before a destructive mutation (delete, edit overwrite,
 * swipe delete) and shows an undo toast for 10 seconds.
 */
export function pushChatUndo(
    chaId: string | undefined,
    chatId: string | undefined,
    messages: Message[],
    label: string,
    opts: { showToast?: boolean } = {},
): ChatUndoEntry | null {
    if (!chaId || !chatId || !Array.isArray(messages)) return null
    const id = `chat-undo-${++seq}`
    let savedScriptstate: ScriptStateMap | undefined
    const chara = DBState.db?.characters?.find(c => c?.chaId === chaId)
    const chat = chara?.chats?.find(c => c?.id === chatId)
    if (chat?.scriptstate) {
        savedScriptstate = cloneVars(chat.scriptstate as ScriptStateMap)
    }
    const entry: ChatUndoEntry = {
        id,
        chaId,
        chatId,
        label,
        messages: cloneMessages(messages),
        scriptstate: savedScriptstate,
        snapshots: getTurnSnapshots(chatId),
        at: Date.now(),
    }
    stack.push(entry)
    if (stack.length > MAX_UNDO) {
        stack.splice(0, stack.length - MAX_UNDO)
    }

    if (opts.showToast !== false && typeof window !== 'undefined') {
        const ko = isKo()
        toast(label, {
            id,
            duration: TOAST_MS,
            action: {
                label: ko ? '되돌리기' : 'Undo',
                onClick: () => {
                    undoChatEntry(id)
                },
            },
        })
    }
    return entry
}

export function rememberRangeUndo(chaId:string,chatId:string,label:string,range:ChatUndoEntry['range']) {
    const id = 'chat-range-'+(++seq)
    stack.push({id,chaId,chatId,label,messages:[],snapshots:[],at:Date.now(),range})
    if(stack.length>20)stack.splice(0,stack.length-20)
    return id
}

export function latestRangeUndo(chaId:string,chatId:string,messageId:string) {
    return stack.findLast(e=>e.chaId===chaId && e.chatId===chatId && e.range?.messageId===messageId)?.id
}

function applyEntry(entry: ChatUndoEntry): boolean {
    const chars = DBState.db?.characters
    if (!Array.isArray(chars)) return false
    const chara = chars.find(c => c?.chaId === entry.chaId)
    if (!chara) return false
    const chat = chara.chats?.find(c => c?.id === entry.chatId)
    if (!chat || chat._placeholder) return false
    if (get(generationStates).has(chatGenKey(entry.chatId))) {
        return false
    }
    if(entry.range)return entry.range.apply(chat)
    chat.message = cloneMessages(entry.messages)
    chat.scriptstate = entry.scriptstate && cloneVars(entry.scriptstate)
    replaceTurnSnapshots(entry.chatId, entry.snapshots)
    chara.reloadKeys = (chara.reloadKeys ?? 0) + 1
    return true
}

export function undoChatEntry(entryId: string, showToast = true): { ok: boolean; label?: string } {
    const idx = stack.findIndex(e => e.id === entryId)
    if (idx < 0) return { ok: false }
    const entry = stack[idx]
    const ok = applyEntry(entry)
    if(ok || !entry.range)stack.splice(idx,1)
    if (typeof window !== 'undefined') {
        toast.dismiss(entry.id)
        if (ok && showToast) {
            toast.success(isKo() ? `되돌렸어요: ${entry.label}` : `Undone: ${entry.label}`, { duration: 2500 })
        }
    }
    return { ok, label: entry.label }
}

/**
 * Undoes the most recent action, preferring the currently open chat if supplied.
 */
export function undoLastChatAction(
    preferredChaId?: string,
    preferredChatId?: string,
): { ok: boolean; label?: string } {
    if (stack.length === 0) return { ok: false }
    let idx = stack.length - 1
    if (preferredChaId && preferredChatId) {
        for (let i = stack.length - 1; i >= 0; i--) {
            if (stack[i].chaId === preferredChaId && stack[i].chatId === preferredChatId) {
                idx = i
                break
            }
        }
    }
    return undoChatEntry(stack[idx].id)
}

export function canUndoChat(chaId?: string, chatId?: string): boolean {
    if (stack.length === 0) return false
    if (!chaId || !chatId) return true
    return stack.some(e => e.chaId === chaId && e.chatId === chatId)
}

export function getUndoStackSize(): number {
    return stack.length
}

export function clearUndoStack() {
    stack = []
}
