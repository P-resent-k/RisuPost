import type { Chat, Message } from '../storage/databaseTypes'
import { hash64 } from '../storage/chatFingerprint'
import { hiddenTurns } from './hiddenTurns'

export type Source = { id: string, hash: string }

export function cleanSceneText(text: string) {
    return text.replace(/<(think|thinking|thoughts?|analysis|script|style)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ')
        .replace(/<[^>\n]{1,256}>|\{\{[^{}\n]{0,512}\}\}|data:\S+/gi, ' ')
        .replace(/\s+/g, ' ').trim()
}

// Match existing saved illustrations. A swipe or edit may leave both
// message identity and chatId unchanged.
const sourceHashes = new WeakMap<Message, { role: string, data: string, hash: string }>()
export function sourceOf(msg: Message): Source {
    const { role, data, chatId } = msg
    const cached = sourceHashes.get(msg)
    if (cached && cached.role === role && cached.data === data) return { id: chatId, hash: cached.hash }
    const hash = hash64(role + '\n' + data)
    sourceHashes.set(msg, { role, data, hash })
    return { id: chatId, hash }
}

export function recentScenes(chat: Chat, end = chat.message.length - 1, limit = 12, maxChars = 8000) {
    const lines: { at: number, role: Message['role'], text: string, source?: Source }[] = []
    const hidden = hiddenTurns(chat)
    for (let i = chat.message.length - 1; i > end; i--) {
        if (chat.message[i].disabled === 'allBefore') return lines
    }
    let left = maxChars
    for (let i = Math.min(end, chat.message.length - 1); i >= 0 && left > 0 && lines.length < limit; i--) {
        const m = chat.message[i]
        if (m.disabled === 'allBefore') break
        if (m.disabled || m.isComment || hidden.has(m.chatId) || (m.role !== 'char' && m.role !== 'user')) continue
        const text = cleanSceneText(m.data).slice(-Math.min(left, 3000))
        if (!text) continue
        left -= text.length
        lines.push({ at: i, role: m.role, text, source: m.chatId ? sourceOf(m) : undefined })
    }
    return lines.reverse()
}
