import { tick } from 'svelte'
import type { EditTarget } from './patches'
import { sameSource, type SourceKey } from './passages'
import type { Message } from '../storage/databaseTypes'

/** Only this tab knows about an uncommitted paragraph. Never keep a copy
 * of the full response, other variants or the undo history in web storage. */
export type Draft = {
    target: Omit<EditTarget, 'old'>
    text: string
    index: number
    after?: SourceKey
    selected?: boolean
}

const key = 'risupost.paragraph-drafts.2'
const drafts = new Map<string, Draft>()
const opened = new Set<string>()
const capacity = 20
function valid(d: Draft) {
    return (
        typeof d?.text === 'string' &&
        Number.isSafeInteger(d.index) &&
        d.index >= 0 &&
        Number.isSafeInteger(d.target?.start) &&
        d.target.start >= 0 &&
        Number.isSafeInteger(d.target.end) &&
        d.target.end >= d.target.start &&
        typeof d.target.version === 'string' &&
        typeof d.target.id === 'string'
    )
}
try {
    const items = JSON.parse(sessionStorage.getItem(key) || '[]')
    if (Array.isArray(items))
        for (const entry of items.slice(-capacity)) {
            if (Array.isArray(entry) && typeof entry[0] === 'string' && valid(entry[1])) drafts.set(entry[0], entry[1])
        }
} catch {
    /* Private browsing may only allow the in-memory cache. */
}
function update() {
    try {
        if (drafts.size) sessionStorage.setItem(key, JSON.stringify([...drafts]))
        else sessionStorage.removeItem(key)
    } catch {
        // A quota failure must not bring a discarded version back on reload.
        try {
            sessionStorage.removeItem(key)
        } catch {
            /* memory only */
        }
    }
}
export function remember(
    key: string,
    input: { target: EditTarget; text: string; index: number; selected?: boolean },
    after?: EditTarget
) {
    const {
        target: { old: _old, ...target }
    } = input
    const data: Draft = {
        target,
        text: input.text,
        index: input.index,
        selected: input.selected,
        after: after && { id: after.id, version: after.version, swipe: after.swipe }
    }
    drafts.delete(key)
    drafts.set(key, data)
    opened.add(key)
    if (drafts.size > capacity) {
        const first = drafts.keys().next().value
        drafts.delete(first)
        opened.delete(first)
    }
    update()
    return data
}
export function forgetDraft(key: string, expected: Draft) {
    if (!expected || drafts.get(key) !== expected) return
    drafts.delete(key)
    opened.delete(key)
    update()
}
export function recoverDraft(key: string, msg: Message) {
    const data = drafts.get(key)
    if (!data) return
    // On a fresh page the reloaded source is authoritative. During a local
    // save its optimistic copy is not proof that the server has the edit.
    if (data.after && !opened.has(key) && sameSource(data.after, msg)) {
        forgetDraft(key, data)
        return
    }
    opened.add(key)
    return data
}

export function clearParagraphDrafts() {
    drafts.clear()
    opened.clear()
    update()
}

/** Called only after an explicit deletion. Closing an editor for that
 * room may save its interrupted draft as the row unmounts in this tick. */
export async function discardDeletedDrafts(character: string, rooms?: string[]) {
    if (!character || rooms?.length === 0) return
    await tick()
    const selected = rooms && new Set(rooms)
    let changed = false
    for (const key of drafts.keys()) {
        let parts: unknown
        try {
            parts = JSON.parse(key)
        } catch {
            continue
        }
        if (!Array.isArray(parts) || parts[0] !== character || (selected && !selected.has(parts[1]))) continue
        drafts.delete(key)
        opened.delete(key)
        changed = true
    }
    if (changed) update()
}
