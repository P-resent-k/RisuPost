import type { Chat, Message } from '../storage/databaseTypes'
import { sourceOf, paragraphText } from '../postTools/sceneSources'
import { type Span, swipe, sameSource, sourceKey, type SourceKey } from './passages'

export interface EditTarget extends Span, SourceKey {
    chat: string
    old: string
    owner: Message['role']
}
export function targetFor(chat: Chat, message: Message, span: Span): EditTarget {
    return {
        ...sourceKey(message),
        chat: chat.id,
        owner: message.role,
        old: message.data,
        start: span.start,
        end: span.end
    }
}
function occurrences(text: string, part: string) {
    if (!part) return 0
    let count = 0
    for (let i = text.indexOf(part); i >= 0; i = text.indexOf(part, i + part.length)) count++
    return count
}
function safePoint(text: string, pos: number) {
    if (pos === 0 || pos === text.length) return true
    return !(
        /[\uD800-\uDBFF]/.test(text[pos - 1]) ||
        /[\p{M}\u200d\ufe0f]/u.test(text[pos]) ||
        text[pos - 1] === '\u200d' ||
        (text[pos - 1] === '\r' && text[pos] === '\n')
    )
}
// Rebase only across a change wholly before or after this exact span.
// A second copy or an overlapping run of identical words is ambiguous.
export function rebase(old: string, now: string, span: Span): Span | null {
    const { start, end } = span
    if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(end) ||
        start < 0 ||
        end < start ||
        end > old.length ||
        !safePoint(old, start) ||
        !safePoint(old, end)
    )
        return null
    if (old === now) return { start, end }
    if (start === end) return null
    const selected = old.slice(start, end)
    if (occurrences(old, selected) !== occurrences(now, selected)) return null
    let prefix = 0,
        suffix = 0
    const limit = Math.min(now.length, old.length)
    while (prefix < limit && now[prefix] === old[prefix]) prefix++
    while (suffix < limit && now[now.length - suffix - 1] === old[old.length - suffix - 1]) suffix++
    const left = end <= prefix,
        right = old.length - start <= suffix
    if (left === right) return null
    const shift = left ? 0 : now.length - old.length
    if (!safePoint(now, start + shift) || !safePoint(now, end + shift)) return null
    return { start: start + shift, end: end + shift }
}

export type PatchResult =
    | { ok: false; reason: 'changed' | 'missing' | 'busy' | 'empty' | 'same' }
    | { ok: true; undo: EditTarget; previous: string; at: number; before: string; replacement: string }
export function patch(chat: Chat, target: EditTarget, replacement: string): PatchResult {
    if (!chat?.id || target.chat !== chat.id || !target.id || chat._placeholder) return { ok: false, reason: 'missing' }
    if (chat.isStreaming) return { ok: false, reason: 'busy' }
    const at = chat.message.findIndex((m) => m?.chatId === target.id)
    const message = chat.message[at]
    if (
        !message ||
        message.role !== target.owner ||
        message.isComment ||
        swipe(message) !== target.swipe ||
        chat.message.findLastIndex((m) => m?.chatId === target.id) !== at
    )
        return { ok: false, reason: 'missing' }
    const before = message.data
    const range = rebase(target.old, before, target)
    if (!range || (!sameSource(target, message) && before === target.old)) return { ok: false, reason: 'changed' }
    if (target.swipe >= 0 && (!message.swipes || message.swipes[target.swipe] !== before))
        return { ok: false, reason: 'changed' }
    const previous = before.slice(range.start, range.end)
    if (previous === replacement) return { ok: false, reason: 'same' }
    const after = before.slice(0, range.start) + replacement + before.slice(range.end)
    if (!after.trim()) return { ok: false, reason: 'empty' }

    const source = sourceOf(message)
    message.data = after
    if (target.swipe >= 0) message.swipes[target.swipe] = after
    // Preserve the link to unchanged illustrated paragraphs. A message-wide
    // cover or ambiguous line remains in the gallery under its old revision.
    if (
        chat.postArt?.items?.some(
            (item) => item?.source?.id === source.id && item.source.hash === source.hash && item.paragraph
        )
    ) {
        const oldParts = paragraphText(before),
            parts = paragraphText(after),
            fresh = sourceOf(message)
        const items = chat.postArt.items.map((item) => {
            if (item?.source?.id !== source.id || item.source.hash !== source.hash || !item.paragraph) return item
            const text = oldParts[item.paragraph - 1]
            if (!text) return item
            let index = item.paragraph - 1
            if (oldParts.length !== parts.length || parts[index] !== text) {
                index = parts.indexOf(text)
                if (
                    index < 0 ||
                    index !== parts.lastIndexOf(text) ||
                    oldParts.indexOf(text) !== oldParts.lastIndexOf(text)
                )
                    return item
            }
            return { ...item, source: fresh, paragraph: index + 1 }
        })
        chat.postArt = { ...chat.postArt, items }
    }
    return {
        ok: true,
        at,
        before,
        previous,
        replacement,
        undo: targetFor(chat, message, { start: range.start, end: range.start + replacement.length })
    }
}
