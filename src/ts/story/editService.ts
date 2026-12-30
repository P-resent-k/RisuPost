import { screenRest } from '../sync/screenRest.svelte'
import { get } from 'svelte/store'
import { getTurnSnapshots, replaceTurnSnapshots } from '../chatTools/rpgStateSnapshots'
import { rememberRangeUndo, undoChatEntry } from '../chatManage/undoStack.svelte'
import { getShownCharacter, getShownChat } from '../storage/database.svelte'
import type { Chat } from '../storage/databaseTypes'
import { chatGenKey, generationStates, preparingGenerations } from '../process/generationState'
import { flushSaves } from '../storage/saveLoop.svelte'
import { markThrough, readEnd } from './passages'
import { shelfFor } from './library.svelte'
import { patch, type EditTarget, type PatchResult } from './patches'
import { tick } from 'svelte'
import { toast } from 'svelte-sonner'
import { settingsOpen } from '../stores.svelte'
import { story } from './navigation'

// Preserve the undo stack, but never cover a newly opened toolbar with
// a success action for the screen the reader just left.
let successId: string
function dismissSuccess() {
    if (!successId) return
    toast.dismiss(successId)
    successId = undefined
}
story.subscribe((route) => {
    if (route) dismissSuccess()
})
settingsOpen.subscribe((open) => {
    if (open) dismissSuccess()
})

const active = new Set<string>()
export const editingReply = (id: string) => active.has(id)
export function holdReply(id: string) {
    active.add(id)
    window.dispatchEvent(new CustomEvent('risupost:edit-start', { detail: id }))
    return () => active.delete(id)
}
export function inProgress(id: string) {
    return get(generationStates).has(chatGenKey(id)) || get(preparingGenerations).has(chatGenKey(id))
}
function apply(room: Chat, cha: string, target: EditTarget, text: string): PatchResult {
    if (screenRest.resting || screenRest.browsing || inProgress(room.id)) return { ok: false, reason: 'busy' }
    const shelf = getShownChat() === room && shelfFor(cha, room)
    const mark = shelf?.ready ? shelf.mark : undefined
    const oldEnd = mark ? readEnd(room, mark) : -1
    const result = patch(room, target, text)
    if (result.ok) {
        const snapshots = getTurnSnapshots(room.id)
        replaceTurnSnapshots(
            room.id,
            snapshots.filter((s) => s.turnIndex < result.at)
        )
        if (oldEnd >= result.at && shelf && mark)
            shelf.change({ mark: { ...mark, through: markThrough(room, oldEnd), updated: Date.now() } })
    }
    return result
}

export function saveEdit(
    chat: Chat,
    cha: string,
    target: EditTarget,
    text: string,
    label: string,
    ko: boolean,
    inline = false
) {
    if (getShownChat() !== chat || getShownCharacter()?.chaId !== cha)
        return { ok: false as const, reason: 'missing' as const }
    const result = apply(chat, cha, target, text)
    if (result.ok === false) return result
    const id = rememberRangeUndo(cha, chat.id, label, {
        messageId: target.id,
        apply: (room) => apply(room, cha, result.undo, result.previous).ok
    })
    const settled = tick()
        .then(flushSaves)
        .catch(() => false)
    void settled.then((saved) => {
        if (getShownChat() !== chat) return
        const message = ko ? '이 기기에 반영됨 · 저장 대기 중' : 'Changed locally · save pending'
        const action = {
            label: ko ? '되돌리기' : 'Undo',
            onClick: () => {
                if (!undoChatEntry(id).ok)
                    toast.warning(
                        ko
                            ? '그동안 바뀐 내용이 있어 되돌리지 않았어요.'
                            : 'The reply changed. Nothing was overwritten.'
                    )
            }
        }
        if (!saved) toast.warning(message, { id, duration: 12000, action })
        else if (!inline && !get(story) && !get(settingsOpen)) {
            dismissSuccess()
            successId = id
            toast.success(label, { id, duration: 6000, action })
        }
    })
    return { ...result, id, settled }
}
