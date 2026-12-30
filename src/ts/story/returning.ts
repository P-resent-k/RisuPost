import type { Chat } from '../storage/databaseTypes'
import type { LocalShelf } from './library.svelte'
import { paragraphs, readEnd, safeText, sameSource, type ReadMark } from './passages'

const day = 86400000

/** A recap may describe only *finished* messages. A reader returning to an
 * earlier point in an already-read chat can still be midway through a turn. */
export function stoppedAt(chat: Chat, mark: ReadMark) {
    const end = readEnd(chat, mark)
    const spot = mark.cursor
    if (end < 0 || !spot) return end
    const i = chat.message.findIndex((m) => m.chatId === spot.id)
    if (i < 0 || i > end || !sameSource(spot, chat.message[i])) return end
    const parts = paragraphs(chat.message[i].data)
    return spot.paragraph === parts.length && spot.offset >= (parts.at(-1)?.text.length ?? Infinity) ? i : i - 1
}

export interface Arrival {
    days: number
    // If there is a known earlier point, render only through it until the
    // reader asks for the next message. Leave the actual message array intact.
    limit?: number
}

export function arrivalFor(
    chat: Chat,
    data: LocalShelf,
    mark: ReadMark,
    settings: { remember: boolean; briefDays: number },
    now = Date.now()
): Arrival | null {
    const days = data.briefDays ?? settings.briefDays
    if (!days || !(data.automatic ?? settings.remember) || chat.isStreaming || !chat.message.length) return null
    const recent = Math.max(data.visitedAt || 0, mark.visited || 0)
    if (!recent) {
        // The timestamp of an imported reply is not a visit by this reader.
        // Don't interrupt new conversations or guess a number of days away.
        if (data.introduced || data.dismissed || (chat.lastDate && now - chat.lastDate < day)) return null
        return chat.message.some((m) => m.chatId && m.role === 'char' && !m.disabled && !m.isComment)
            ? { days: 0 }
            : null
    }
    if ((data.dismissed || 0) >= recent || now < recent || now - recent < days * day) return null
    const end = stoppedAt(chat, mark)
    if (end < 0 && !mark.cursor && !mark.through) return { days: 0 }
    const arrival: Arrival = { days: Math.floor((now - recent) / day) }
    if (end + 1 < chat.message.length) arrival.limit = end + 1
    return arrival
}

export function homeExcerpt(chat: Chat, mark: ReadMark) {
    if (chat._placeholder || chat.isStreaming || !chat.message.length) return ''
    const last = chat.message.length - 1
    if (stoppedAt(chat, mark) < last) return ''
    const text = safeText(chat.message[last].data).replace(/\s+/g, ' ').trim()
    return text.length > 180 ? text.slice(0, 180) + '…' : text
}
