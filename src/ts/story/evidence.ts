import { hash64 } from '../storage/chatFingerprint'
import { anchor, type Anchor, type Passage, type SourceKey } from './passages'

export function turnKey(source: SourceKey) {
    return JSON.stringify([source.id, source.swipe, source.version])
}
export const lineKey = (p: Anchor) => hash64(JSON.stringify([p.id, p.swipe, p.paragraph, p.line]))
export const turnsOf = (lines: Passage[]) => Array.from(new Set(lines.map((p) => p.at)))
export function sourceIndex(lines: Passage[], end: number) {
    const rows = new Map<string, Passage>()
    const turns = new Set<string>()
    for (const p of lines)
        if (p.at <= end) {
            rows.set(lineKey(p), p)
            turns.add(turnKey(p))
        }
    return { rows, turns }
}
export type Evidence = { spot: Anchor; quote: string }
export function evidence(p: Passage, quote: string) {
    const offset = p.text.indexOf(quote)
    if (!quote.trim() || offset < 0) return
    return { spot: anchor(p, offset), quote }
}
export function supported(source: Evidence, index: ReturnType<typeof sourceIndex>) {
    if (!source?.spot || typeof source.quote !== 'string' || !source.quote.trim()) return
    const p = index.rows.get(lineKey(source.spot))
    return p?.text.includes(source.quote) ? p : undefined
}
export type Extract = { line: Passage; start: number; text: string }
export const excerptKey = ({ line, start }: Extract) => lineKey(line) + '/' + start
export function excerpts(lines: Passage[], max = 4000) {
    const result: Extract[] = []
    for (const line of lines) {
        let start = 0
        while (start < line.text.length) {
            let end = Math.min(line.text.length, start + max)
            if (end < line.text.length) {
                const space = line.text.lastIndexOf(' ', end)
                if (space > start + max * 0.7) end = space
                if (/[\uD800-\uDBFF]/.test(line.text[end - 1])) end--
            }
            result.push({ line, start, text: line.text.slice(start, end) })
            start = end
        }
    }
    return result
}
export function sendRows(parts: Extract[]) {
    return parts.map(({ line, text }, i) => ({
        id: i + 1,
        turn: line.at + 1,
        paragraph: line.paragraph,
        role: line.role,
        text
    }))
}
export function batches(parts: Extract[], maxLength = 15000, maxTurns = 30) {
    const groups: Extract[][] = []
    let batch: Extract[] = [],
        size = 0,
        turns = 0
    for (const row of parts) {
        const cost = JSON.stringify(sendRows([row])).length + 12
        const extra = +(row.line.at !== batch.at(-1)?.line.at)
        if (batch.length && (size + cost > maxLength || turns + extra > maxTurns || batch.length >= 200)) {
            groups.push(batch)
            batch = []
            size = 0
            turns = 0
        }
        turns += +(row.line.at !== batch.at(-1)?.line.at)
        batch.push(row)
        size += cost
    }
    if (batch.length) groups.push(batch)
    return groups
}
export function cleanString(value: unknown, max = 300) {
    if (
        typeof value !== 'string' ||
        value.length > max ||
        /[<>\x00-\x08\x0b\x0c\x0e-\x1f]|\{\{|\}\}|(?:data|https?|javascript):/i.test(value)
    )
        return ''
    return value.trim()
}
