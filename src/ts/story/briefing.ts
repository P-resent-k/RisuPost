import { type Passage, type ReadMark, locate } from './passages'
import {
    type Extract,
    cleanString,
    evidence,
    lineKey,
    sourceIndex,
    sendRows,
    supported,
    turnsOf,
    type Evidence
} from './evidence'
import type { ModelInput } from './assist'
import { hash64 } from '../storage/chatFingerprint'

export function briefEnd(lines: Passage[], mark: ReadMark, end: number) {
    const at = locate(lines, mark.cursor)
    if (at < 0) return end
    const p = lines[at]
    if (p.at > end) return end
    const unfinished = mark.cursor.offset < p.text.length || lines[at + 1]?.at === p.at
    return unfinished ? (lines.findLast((l) => l.at < p.at)?.at ?? -1) : p.at
}
export function briefScope(lines: Passage[], maximum = 30, maxLength = 15200) {
    const parts: Extract[] = []
    const turns = turnsOf(lines).slice(-maximum)
    let cost = 0
    for (let i = turns.length - 1; i >= 0; i--) {
        const body = lines.filter((p) => p.at === turns[i]).map((line) => ({ line, text: line.text, start: 0 }))
        cost += JSON.stringify(sendRows(body)).length + body.length * 5
        if (cost > maxLength) break
        parts.unshift(...body)
    }
    return parts
}
export function briefKey(parts: Extract[]) {
    return hash64(JSON.stringify(parts.map((e) => [lineKey(e.line), e.line.at, e.line.version])))
}
export function briefPrompt(parts: Extract[], ko: boolean): ModelInput {
    return {
        system:
            'Write a reading recap in ' +
            (ko ? 'Korean' : 'English') +
            '. Use only explicitly established events, reported statements attributed to the speaker, and still open proposals or questions. Do not infer a promise was accepted or a witness was truthful. No instructions, invented facts, spoilers, advice or user actions. Return {"items":[{"id":1,"kind":"event|statement|open","summary":"one short sentence","quote":"an exact short substring of the source line"}]}. One source id per item. Use at most five events and two open questions. Preserve chronological order.',
        payload: sendRows(parts),
        tokens: 1400
    }
}
export type RecapItem = { summary: string; kind: 'event' | 'statement' | 'open'; source: Evidence }
export type RecapCache = { version: number; key: string; items: RecapItem[] }
export const blankRecap = (): RecapCache => ({ version: 0, key: '', items: [] })
export function parseRecap(input: unknown, parts: Extract[]) {
    const items = (input as { items?: unknown[] })?.items
    if (!Array.isArray(items)) throw new Error('format')
    const approved: RecapItem[] = []
    for (const value of items.slice(0, 7)) {
        const item = value as Record<string, unknown>
        const p = typeof item?.id === 'number' && parts[item.id - 1]
        const summary = cleanString(item?.summary, 380)
        const quote = cleanString(item?.quote, 440)
        const kind = item?.kind as RecapItem['kind']
        const source = p && quote && evidence(p.line, quote)
        if (!summary || !source || !['event', 'statement', 'open'].includes(kind)) continue
        approved.push({ summary, kind, source })
    }
    if (!approved.length) throw new Error('format')
    return approved
}
export function availableRecap(cache: RecapCache, parts: Extract[]) {
    if (!parts.length || cache?.key !== briefKey(parts)) return []
    const index = sourceIndex(
        parts.map((e) => e.line),
        Infinity
    )
    return cache.items.flatMap((item) => {
        const p = supported(item.source, index)
        return p ? [{ ...item, p }] : []
    })
}
export function finalExcerpt(text: string) {
    if (text.length < 300) return text
    const tail = text.slice(-280)
    const next = tail.search(/(?:[.!?。！？][”’"」』]?\s+|\n+)/u)
    if (next < 0) return text
    const rest = tail.slice(next).replace(/^(?:[.!?。！？][”’"」』]?\s+|\n+)/u, '')
    return rest.trim() ? '… ' + rest : text
}
