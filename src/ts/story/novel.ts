import type { Passage } from './passages'
import type { Illustration } from '../postTools/illustrations'
import { hash64 } from '../storage/chatFingerprint'
import { boundaries } from './pagination'

export type StageOverride = {
    name?: string
    art?: 'auto' | 'none' | 'cast' | 'scene'
    pos?: 'left' | 'middle' | 'right'
    face?: string
    background?: string
}
export type Beat = {
    line: Passage
    index: number
    offset: number
    text: string
    actor: string
    narration: boolean
    token: string
}
export type StageImage = { asset?: string; art?: Illustration; person?: boolean }
const named = /^([\p{L}\p{N}][\p{L}\p{N} ._·-]{0,32}?)(?:\s*[:：]\s*|\s+(?=[“「『"]))/u
export function speaker(line: Passage) {
    const raw = line.text.trim()
    const explicit = raw.match(named)
    if (
        explicit &&
        !/[.!?。…]/.test(explicit[1]) &&
        !/\s(?:said|says|asked|말했다|가리켰다)$/i.test(explicit[1]) &&
        (raw.includes(':') || raw.includes('：') || /^[^\s]+[ \t]+[“「『"].*[”」』"]$/u.test(raw))
    )
        return { actor: explicit[1].trim(), narration: false }
    if (line.role === 'user') return { actor: line.speaker, narration: false }
    if (/^[“「『"]/u.test(raw)) return { actor: '', narration: false }
    if (
        /^(?:\*|\[|>|\()/.test(raw) ||
        /[“「『"].+[”」』"].*\S/u.test(raw) ||
        /(?:했다|있었다|였다|렸다|었다|았다|졌다|섰다|간다|보았다|건넸다|냈다|켰다|웠다|혔다|췄다|눴다|갔다|왔다|났다|이다|한다)[.。…]?$/.test(
            raw
        )
    )
        return { actor: '', narration: true }
    return { actor: line.speaker, narration: false }
}
/** Nameplates replace explicit speech prefixes on stage. Beat offsets and
 * model inputs continue to refer to the complete unmodified passage. */
export function spoken(beat: Beat) {
    if (!beat.actor || beat.offset || beat.narration) return beat.text
    const raw = beat.text.trimStart()
    const explicit = raw.match(named)
    if (explicit?.[1].trim() !== beat.actor) return beat.text
    return raw.slice(explicit[0].length) || beat.text
}
export function splitBeats(lines: Passage[], limit = 220) {
    const result: Beat[] = []
    lines.forEach((line, index) => {
        const { actor, narration } = speaker(line)
        const edges = line.text.length > limit ? boundaries(line.text) : [0, line.text.length]
        let offset = 0,
            n = 1
        while (offset < line.text.length) {
            let lastBreak = 0
            while (n < edges.length && edges[n] - offset <= limit) {
                if (/[.!?…。”」』\n]/u.test(line.text[edges[n] - 1])) lastBreak = edges[n]
                n++
            }
            let end = edges[Math.max(1, n - 1)]
            if (n < edges.length && lastBreak - offset > limit * 0.35) end = lastBreak
            if (end <= offset) end = edges[n++]
            const token = hash64(JSON.stringify([line.id, line.swipe, line.line, line.paragraph, offset]))
            result.push({ line, index, offset, text: line.text.slice(offset, end), actor, narration, token })
            offset = end
        }
    })
    return result
}
export function beatIndex(beats: Beat[], index: number, offset: number) {
    const n = beats.findLastIndex((b) => b.index === index && b.offset <= offset)
    return n < 0
        ? Math.max(
              0,
              beats.findIndex((b) => b.index === index)
          )
        : n
}
export function sceneHint(data: unknown, allowedNames: string[], assets: string[]) {
    if (!data || typeof data !== 'object') return {}
    const d = data as Record<string, unknown>
    return {
        ...(typeof d.name === 'string' && allowedNames.includes(d.name) ? { name: d.name } : {}),
        ...(typeof d.face === 'string' && assets.includes(d.face) ? { face: d.face } : {}),
        ...(d.pos === 'left' || d.pos === 'right' || d.pos === 'middle' ? { pos: d.pos as StageOverride['pos'] } : {})
    }
}
export function namedChoices(text: string) {
    return [...text.matchAll(/^(?:[ \t]*)(?:[1-9][.)]|[A-D][.)]|[①-⑨])\s+([^\n]{1,300})$/gm)]
        .map((m) => m[1])
        .slice(0, 6)
}
