import { writable } from 'svelte/store'
import { permission, type Permission } from './automation'
import { roomKey } from './library.svelte'

export type ReviewSession = { room: string; permit: Permission; hold: boolean; attempted?: boolean; replyId?: string }
export function startReview(chaId: string, id: string, continuing: boolean, reroll: boolean) {
    if (!chaId || !id || continuing || typeof document === 'undefined' || document.hidden) return
    const room = roomKey(chaId, id)
    const permit = permission(room, 'repair')
    return permit ? ({ room, permit, hold: permit.mode === 'apply' && !reroll } as ReviewSession) : undefined
}
export interface ReviewNotice {
    id: string
    text: string
    stop?: () => void
    busy?: boolean
    before?: boolean
}
export const reviews = writable(new Map<string, ReviewNotice>())
export function announce(room: string, notice?: ReviewNotice) {
    reviews.update((before) => {
        const next = new Map(before)
        if (notice) next.set(room, notice)
        else next.delete(room)
        return next
    })
}
