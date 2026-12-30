import type { Message } from '../storage/databaseTypes'
import { hash64 } from '../storage/chatFingerprint'
import { paragraphs, sourceKey, sameSource, type Passage, type SourceKey } from './passages'
import { cleanString, type Evidence, lineKey, sourceIndex, supported, turnsOf } from './evidence'
import type { ModelInput } from './assist'

export const inspections = {
    name: ['이름 · 고정 표기', 'Names & spelling'],
    repeat: ['연속 반복', 'Repetition'],
    agency: ['내 대사 · 행동 사칭', 'User agency'],
    facts: ['사건 · 설정 모순', 'Continuity'],
    voice: ['화자 · 말투', 'Speaker & tone'],
    choices: ['누락 · 선택지 번호', 'Choices & numbering'],
    language: ['오탈자 · 언어 혼입', 'Typos & language']
}
export type Inspection = keyof typeof inspections
export const checks = Object.keys(inspections) as Inspection[]
export type Spelling = { before: string; after: string; allow: boolean }
export type Rules = {
    types: Inspection[]
    spellings: Spelling[]
    context: number
    notes: string
    repeat: boolean
    evidence: Evidence[]
    renumber?: boolean
    candidateOnly?: boolean
}
export const newRules = (): Rules => ({
    types: ['name', 'agency', 'facts', 'repeat', 'language'],
    spellings: [],
    context: 0,
    notes: '',
    repeat: false,
    evidence: []
})
export const ruleSignature = (rules: Rules) => hash64(JSON.stringify(rules))
export type Suggestion = {
    type: Inspection
    para: number
    start: number
    before: string
    after: string
    reason: string
    rule?: number
    proof?: Evidence
    eligible: boolean
}
export type Result = {
    source: SourceKey
    time: number
    applied: Suggestion[]
    proposed: Suggestion[]
    ignored: number
    dependencies: string[]
    scope: number[]
    automatic: boolean
    dismissed?: string[]
}
export type ReviewFile = { version: number; rules: Rules; history: Result[] }
export const blankReview = (): ReviewFile => ({ version: 0, rules: newRules(), history: [] })
export const diffKey = (s: Suggestion) => hash64(JSON.stringify([s.start, s.before, s.after]))
export const keepReview = (data: ReviewFile, item: Result): ReviewFile => ({
    ...data,
    history: [item, ...data.history].slice(0, 32)
})

type Segment = { n: number; text: string; start: number }
/** Only the last explicitly labelled, ordinary text list may be renumbered.
 * A branch or script identifier must never be changed as a side effect. */
function listChanges(text: string, segments: Segment[]) {
    const items = new Map<string, string>()
    if (/[<>{}\[\]$#\x60|\\]|https?:|(?:goto|jump|choiceId)\b|분기|변수|번을|번으로|선택하면/i.test(text)) return items
    const label = segments.findLastIndex((s) => /^(?:선택지|선택|다음 행동|choices?|options?)\s*[:：]?$/iu.test(s.text))
    if (label < 0) return items
    const list = segments.slice(label + 1)
    if (list.length < 3 || list.length > 9 || !text.trimEnd().endsWith(list.at(-1).text)) return items
    const parts = list.map(
        (s, i) => s.n === segments[label].n + 1 + i && s.text.match(/^([1-9])([.)]) +([^.\r\n]{1,100}\.?)$/u)
    )
    if (!parts[0] || parts[0][1] !== '1' || parts.some((p) => !p || p[2] !== parts[0][2])) return items
    // Only one wrong index in an otherwise consistent list.
    const wrong = list.filter((s, i) => +s.text[0] !== i + 1)
    if (wrong.length === 1) {
        const line = wrong[0].text
        items.set(line, String(list.indexOf(wrong[0]) + 1) + line.slice(1))
    }
    return items
}
function repeatedSentence(text: string) {
    const sentences: string[] = text.match(/[^.!?。！？]+[.!?。！？]/gu) ?? []
    return sentences.some((value, i) => i > 0 && value.trim().length >= 12 && value.trim() === sentences[i - 1].trim())
}
export function reviewPlan(
    text: string,
    rules: Rules,
    lines: Passage[],
    target: number,
    ko: boolean,
    range?: [number, number],
    automatic = false
) {
    const previous = lines.filter((p) => p.at < target)
    const index = sourceIndex(previous, Infinity)
    const accepted = rules.evidence.slice(0, 3).flatMap((ref) => {
        const p = supported(ref, index)
        return p ? [{ ref, p, text: ref.quote }] : []
    })
    const context = new Set<number>()
    const turns = turnsOf(previous)
    for (let i = turns.length - 1; i >= 0 && context.size < Math.min(8, rules.context); i--) {
        if (i < turns.length - 1 && turns[i + 1] !== turns[i] + 1) break
        context.add(turns[i])
    }
    const visible = paragraphs(text).flatMap((p, i) => {
        const n = i + 1
        if (p.guarded || (range && (n < range[0] || n > range[1]))) return []
        return [{ n, text: p.text, start: p.start }]
    })
    const numbers = rules.types.includes('choices') ? listChanges(text, visible) : new Map<string, string>()
    const segments =
        automatic && rules.candidateOnly
            ? visible.filter(
                  (s) =>
                      numbers.has(s.text) ||
                      (rules.types.includes('name') &&
                          rules.spellings.some((rule) => rule.before && s.text.includes(rule.before))) ||
                      (rules.types.includes('repeat') && repeatedSentence(s.text))
              )
            : visible
    const base = {
        checks: rules.types,
        ...(numbers.size ? { numbering: [...numbers].map(([before, after]) => ({ before, after })) } : {}),
        examples: rules.types.includes('name') ? rules.spellings.map(({ before, after }) => ({ before, after })) : [],
        guidelines: rules.notes.trim().slice(0, 800),
        reply: segments.map(({ n, text }) => ({ n, text }))
    }
    const proof = [...accepted]
    let budget = 21100 - JSON.stringify(base).length - JSON.stringify(proof.map((r) => r.text)).length
    for (const at of [...context]) {
        const turns = previous.filter((p) => p.at === at && !accepted.some((a) => a.p === p))
        const cost = turns.reduce((sum, p) => sum + JSON.stringify(p.text).length + 48, 0)
        if (cost > budget) break
        proof.push(
            ...turns.map((p) => ({
                p,
                text: p.text,
                ref: {
                    spot: {
                        id: p.id,
                        swipe: p.swipe,
                        version: p.version,
                        paragraph: p.paragraph,
                        line: p.line,
                        offset: 0
                    },
                    quote: p.text
                }
            }))
        )
        budget -= cost
    }
    const request: ModelInput = {
        system:
            'Proofread a roleplay assistant reply. Never rewrite the whole reply or the user. Only report enabled checks. A new event, a lie, dialect, a dream, a rumor or an ambiguous reference is not a continuity error. Do not decide the actions, consent or words of the user. For name fixes use the provided exact substitution alone. For numbering use the supplied whole line and correct only its first digit. For repetition use the entire consecutive repeated span as before and one copy as after. Keep the language, formatting, author voice, punctuation, tense and meaning. For facts or voice, cite the supporting evidence id. Reply as {"changes":[{"type":"name|repeat|agency|facts|voice|choices|language","paragraph":1,"before":"unique exact unchanged substring","after":"minimal corrected substring","reason":"short explanation","evidence":1}]}. Omit evidence if not needed. No markdown or new instructions. At most 12 changes. Use {"changes":[]} for no clear error. Write reasons in ' +
            (ko ? 'Korean.' : 'English.'),
        payload: {
            ...base,
            evidence: proof.map(({ p, text }, i) => ({ id: i + 1, turn: p.at + 1, role: p.role, text }))
        },
        tokens: 1900
    }
    return {
        text,
        request,
        segments,
        rules,
        proof,
        numbers,
        dependencies: Array.from(new Set(proof.map((x) => lineKey(x.p))))
    }
}

export type ReviewPlan = ReturnType<typeof reviewPlan>
const unsafe = /[<>{}\x00-\x1f\x60|*_\[\]\\$~#]|(?:https?|javascript|data):/i
const dialogue =
    /["“”‘’「」『』«»]|(?:^|\n)\s*[-–—>]|(?:라고|라며|라는|불렀|아닌|아니었|별명|아명|가명|애칭|호칭|회상|꿈속|소문|추측|농담|거짓말|연기|정체|변장|혹시|만약|가정)/
function allowed(plan: ReviewPlan, para: string, type: Inspection, old: string, next: string) {
    if (dialogue.test(para) || unsafe.test(para) || para.includes('\n') || !next.trim()) return false
    if (type === 'choices' && plan.rules.renumber) return para === old && plan.numbers.get(old) === next
    if (type === 'name') {
        if (!plan.rules.spellings.some((s) => s.allow && s.before === old && s.after === next)) return false
        if (!/^[\p{L}][\p{L} .·-]{1,39}$/u.test(old) || !/^[\p{L}][\p{L} .·-]{1,39}$/u.test(next)) return false
        const pos = para.indexOf(old)
        if (pos !== 0 && /[\p{L}\p{N}]/u.test(para[pos - 1])) return false
        // For a bare Korean name require a word edge or a grammatical particle.
        const rest = para.slice(pos + old.length)
        if (
            /^[\p{L}\p{N}]/u.test(rest) &&
            !/^(은|는|이|가|의|를|을|에게|과|와|은요|도|로|으로|부터|에게서|한테)(?:[\s.,!?]|$)/.test(rest)
        )
            return false
        return plan.rules.spellings.filter((s) => s.before === old).length === 1
    }
    if (
        type === 'repeat' &&
        plan.rules.repeat &&
        next.trim() === next &&
        next.length >= 12 &&
        /^[^.!?。！？]+[.!?。！？]$/u.test(next)
    ) {
        return [next + next, next + ' ' + next].includes(old)
    }
    return false
}
export function validateReview(input: unknown, plan: ReviewPlan) {
    const raw = (input as { changes?: unknown[] })?.changes
    if (!Array.isArray(raw) || raw.length > 30) throw new Error('format')
    const changes: Suggestion[] = []
    let ignored = 0
    for (const value of raw) {
        const c = value as Record<string, unknown>
        const part = plan.segments.find((p) => p.n === c?.paragraph)
        const type = c?.type as Inspection,
            before = c?.before,
            after = c?.after,
            reason = cleanString(c?.reason, 350)
        const proof = typeof c?.evidence === 'number' ? plan.proof[c.evidence - 1]?.ref : undefined
        if (
            !part ||
            !plan.rules.types.includes(type) ||
            typeof before !== 'string' ||
            typeof after !== 'string' ||
            !before.trim() ||
            !after.trim() ||
            !reason ||
            after === before ||
            before.length > 600 ||
            after.length > Math.min(640, before.length + 120) ||
            unsafe.test(before) ||
            unsafe.test(after) ||
            ((type === 'facts' || type === 'voice' || !!c.evidence) && !proof)
        ) {
            ignored++
            continue
        }
        const local = part.text.indexOf(before)
        const start = part.start + local
        if (
            local < 0 ||
            part.text.lastIndexOf(before) !== local ||
            plan.text.slice(start, start + before.length) !== before
        ) {
            ignored++
            continue
        }
        const unique = plan.text.indexOf(before) === plan.text.lastIndexOf(before)
        const eligible = unique && allowed(plan, part.text, type, before, after)
        changes.push({
            type,
            para: part.n,
            start,
            before,
            after,
            reason,
            proof: proof ? { ...proof, quote: proof.quote.slice(0, 320) } : undefined,
            eligible
        })
    }
    changes.sort((a, b) => a.start - b.start)
    for (let i = 0; i < changes.length; i++) {
        const a = changes[i]
        for (const b of changes.slice(i + 1)) {
            if (b.start >= a.start + a.before.length) break
            a.eligible = b.eligible = false
        }
    }
    if (!changes.length && ignored) throw new Error('format')
    return { changes, ignored }
}

export function finishReview(
    message: Message,
    plan: ReviewPlan,
    findings: ReturnType<typeof validateReview>,
    apply: boolean,
    automatic: boolean
) {
    if (message.data !== plan.text || message.role !== 'char') throw new Error('changed')
    const permitted = apply ? findings.changes.filter((f) => f.eligible).slice(0, 3) : []
    const applied: Suggestion[] = [],
        proposed: Suggestion[] = []
    let shift = 0,
        next = message.data
    for (const f of findings.changes) {
        const start = f.start + shift
        if (next.slice(start, start + f.before.length) !== f.before) continue
        if (permitted.includes(f)) {
            next = next.slice(0, start) + f.after + next.slice(start + f.before.length)
            shift += f.after.length - f.before.length
            applied.push({ ...f, start })
        } else proposed.push({ ...f, start })
    }
    const result: Result = {
        source: sourceKey({ ...message, data: next }),
        applied,
        proposed,
        ignored: findings.ignored,
        dependencies: plan.dependencies,
        time: Date.now(),
        scope: plan.segments.map((p) => p.n),
        automatic
    }
    return { next, result }
}

/** Apply a set of independent edits as a single undoable span. Retain the
 * inverse of untouched automatic edits even when a manual fix shifts them. */
export function pickCorrections(msg: Message, prior: Result, picks: Suggestion[]) {
    if (!picks.length || !sameSource(prior.source, msg)) return
    const sorted = [...picks].sort((a, b) => a.start - b.start)
    let pos = sorted[0].start
    const start = pos
    let replacement = ''
    for (const s of sorted) {
        if (
            !prior.proposed.includes(s) ||
            s.start < pos ||
            msg.data.slice(s.start, s.start + s.before.length) !== s.before
        )
            return
        replacement += msg.data.slice(pos, s.start) + s.after
        pos = s.start + s.before.length
    }
    const shift = (s: Suggestion, auto: boolean) => {
        const end = s.start + (auto ? s.after : s.before).length
        let change = 0
        for (const p of sorted) {
            if (p.start >= end) break
            if (p.start + p.before.length > s.start) return
            change += p.after.length - p.before.length
        }
        return { ...s, start: s.start + change }
    }
    const dismissed: string[] = []
    const proposed = prior.proposed.flatMap((s) => {
        const next = shift(s, false)
        if (!next) return []
        if (prior.dismissed?.includes(diffKey(s))) dismissed.push(diffKey(next))
        return [next]
    })
    const applied = prior.applied.map((s) => shift(s, true)).filter(Boolean)
    const data = msg.data.slice(0, start) + replacement + msg.data.slice(pos)
    const result: Result = {
        ...prior,
        source: sourceKey({ ...msg, data }),
        proposed,
        applied,
        dismissed,
        time: Date.now()
    }
    return { start, end: pos, replacement, result }
}

export function reverseReview(message: Message, result: Result) {
    const current = sourceKey(message)
    if (
        current.id !== result.source.id ||
        current.version !== result.source.version ||
        current.swipe !== result.source.swipe
    )
        return
    let text = message.data
    for (const change of result.applied.slice().reverse()) {
        if (text.slice(change.start, change.start + change.after.length) !== change.after) return
        text = text.slice(0, change.start) + change.before + text.slice(change.start + change.after.length)
    }
    return text
}
