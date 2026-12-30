import { hash64 } from '../storage/chatFingerprint'
import {
    batches,
    turnKey,
    cleanString,
    type Evidence,
    type Extract,
    evidence,
    excerptKey,
    lineKey,
    sendRows,
    sourceIndex,
    supported
} from './evidence'
import type { Passage } from './passages'
import type { ModelInput } from './assist'

export const kinds = ['person', 'place', 'object', 'group', 'event', 'relation'] as const
export const certainty = ['fact', 'report', 'plan', 'question', 'conflict', 'guess'] as const
export type Kind = (typeof kinds)[number]
export type Status = (typeof certainty)[number]
export interface Fact {
    id: string
    title: string
    summary: string
    kind: Kind
    status: Status
    source: Evidence
    from?: string
    to?: string
    verb?: string
    when?: string
    order?: number
    aliases?: string
    known?: string
    note?: string
    manual?: boolean
    group?: string
}
export interface Wiki {
    version: number
    facts: Fact[]
    complete: string[]
    groups: Record<string, string[]>
    settings?: WikiOptions
    pending?: string[]
    pendingSince?: number
    seen?: string[]
    log?: string
}
export type WikiOptions = { focus: string; language: 'auto' | 'ko' | 'en'; full: boolean }
export const defaultWikiOptions: WikiOptions = { focus: '', language: 'auto', full: false }
export const blankWiki = (): Wiki => ({ version: 0, facts: [], groups: {}, complete: [] })
export type Row = { fact: Fact; p: Passage }
/** Queue complete, newly read turns only. A new approval never inherits an
 * earlier queue. Keep oversized and partial batches available for manual use. */
export function wikiBatch(wiki: Wiki, all: Extract[], stamps: string[], lastUser: number, since: number) {
    const seen = new Set(wiki.seen ?? [])
    const pending = new Set(wiki.pendingSince === since ? wiki.pending : [])
    const visible = new Set(all.map((e) => turnKey(e.line)))
    let fresh = false
    for (const stamp of stamps) {
        if (!visible.has(stamp) || seen.has(stamp)) continue
        fresh = true
        seen.add(stamp)
        pending.add(stamp)
    }
    if (!fresh) return
    const queue = Array.from(visible).filter((k) => pending.has(k))
    const confirmed = new Set(all.filter((e) => e.line.at <= lastUser).map((e) => turnKey(e.line)))
    const ready = queue.filter((k) => confirmed.has(k))
    const keys = ready.length < 8 ? [] : ready.slice(0, 8)
    const eligible = all.filter((e) => keys.includes(turnKey(e.line)))
    const tooLong = keys.length > 0 && batches(eligible).length !== 1
    return {
        keys,
        eligible,
        tooLong,
        next: {
            ...wiki,
            seen: [...seen],
            pendingSince: since,
            pending: queue.filter((k) => !keys.includes(k)),
            log: tooLong ? 'long' : wiki.log
        }
    }
}
export function wikiQuery(parts: Extract[], options: WikiOptions): ModelInput {
    return {
        system:
            'Create a factual story index from the extracts. Output {"facts":[{"id":1,"quote":"exact verbatim substring of that extract","kind":"person|place|object|group|event|relation","title":"entity or event","summary":"one concise statement","status":"fact|report|plan|question|conflict|guess","from":"actor","verb":"short label","to":"target","when":"time exactly as stated","known":"direct witnesses separated by commas","aliases":"explicit aliases"}]}. id is the extract id, not the turn number. Output at most 18 items. Use only statements directly evidenced by their quoted line (max 320 characters), never infer a continuing state from a past action. Label speech and testimony report, offers plan, unresolved questions question, opposing accounts conflict, speculation guess. Distinguish lasting relation from one-time event. Do not invent characters, motives, aliases, knowledge, dates, acceptance or outcomes. Omit uncertain fields. Keep all names and evidence verbatim. Write summaries in ' +
            { ko: 'Korean', en: 'English', auto: 'the language of the story' }[options.language] +
            '. ' +
            (options.full ? 'Include specific detail where explicit.' : 'Keep summaries under 90 characters.'),
        payload: { topics: options.focus.slice(0, 260), extracts: sendRows(parts) },
        tokens: 3400
    }
}
export function decodeWiki(input: unknown, parts: Extract[]) {
    const items = (input as { facts?: unknown[] })?.facts
    if (!Array.isArray(items) || items.length > 80) throw new Error('format')
    const dependencies = Array.from(new Set(parts.map((part) => lineKey(part.line))))
    const group = hash64(JSON.stringify(dependencies))
    const facts: Fact[] = []
    let rejected = 0
    for (const item of items) {
        const raw = item as Record<string, unknown>
        const row = typeof raw?.id === 'number' && parts[raw.id - 1]
        const quote = cleanString(raw?.quote, 480)
        const title = cleanString(raw?.title, 90),
            summary = cleanString(raw?.summary, 420)
        const source = row && row.text.includes(quote) && evidence(row.line, quote)
        const kind = raw?.kind as Kind,
            status = raw?.status as Status
        if (!source || !title || !summary || !kinds.includes(kind) || !certainty.includes(status)) {
            rejected++
            continue
        }
        const named = (field: unknown) => {
            const name = cleanString(field, 72)
            return name && quote.includes(name) ? name : ''
        }
        const names = (s: unknown) => cleanString(s, 180).split(/[,、]/).map(named).filter(Boolean).join(', ')
        const from = named(raw.from),
            to = named(raw.to),
            verb = cleanString(raw.verb, 40)
        const id = hash64(JSON.stringify([lineKey(source.spot), kind, title, quote]))
        if (!facts.some((f) => f.id === id))
            facts.push({
                id,
                title,
                summary,
                source,
                status,
                kind,
                group,
                from,
                to,
                verb,
                when: named(raw.when),
                known: names(raw.known),
                aliases: names(raw.aliases)
            })
    }
    if (!facts.length && rejected) throw new Error('format')
    return { group, dependencies, facts, rejected, done: rejected ? [] : parts.map(excerptKey) }
}
export function includeFacts(wiki: Wiki, result: ReturnType<typeof decodeWiki>): Wiki {
    const present = new Set(wiki.facts.map((f) => f.id))
    return {
        ...wiki,
        facts: [...wiki.facts, ...result.facts.filter((f) => !present.has(f.id))],
        complete: Array.from(new Set([...wiki.complete, ...result.done])),
        groups: { ...wiki.groups, [result.group]: result.dependencies }
    }
}
export function visibleFacts(wiki: Wiki, lines: Passage[], end: number) {
    const index = sourceIndex(lines, end),
        groups = new Map<string, boolean>()
    const rows: Row[] = []
    for (const fact of wiki.facts) {
        const p = supported(fact.source, index)
        if (!p) continue
        // A batch summary can disclose later context. Only show it when ALL
        // paragraphs supplied to that model are still available and read.
        if (fact.group) {
            if (!groups.has(fact.group))
                groups.set(fact.group, !!wiki.groups[fact.group]?.every((k) => index.rows.has(k)))
            if (!groups.get(fact.group)) continue
        }
        rows.push({ fact, p })
    }
    return rows.sort((a, b) => b.p.at - a.p.at || b.p.paragraph - a.p.paragraph)
}
export const witnesses = (f: Fact) =>
    f.known
        ?.split(/[,、]/)
        .map((s) => s.trim())
        .filter(Boolean) ?? []
export function matchingFacts(rows: Row[], search: string, who: string, review: boolean) {
    const query = search.toLocaleLowerCase().trim()
    const first = /^(처음|계기|그날|first)(\s|$)/i.test(query)
    const term = query.replace(/^(처음|계기|그날|지금|현재|마지막|first|last|now)(\s|$)/i, '').trim()
    const filtered = rows.filter(({ fact: f }) => {
        if ((!review && f.status === 'guess') || (review && !['conflict', 'guess', 'question'].includes(f.status)))
            return false
        if (who && !witnesses(f).includes(who)) return false
        return (
            !term ||
            [f.title, f.aliases, f.summary, f.from, f.to, f.verb, f.when, f.note, f.source.quote].some((field) =>
                field?.toLocaleLowerCase().includes(term)
            )
        )
    })
    return first ? filtered.reverse() : filtered
}
export function chronology(rows: Row[], story: boolean) {
    return [...rows].sort((a, b) => {
        if (story) {
            const d = (a.fact.order ?? Infinity) - (b.fact.order ?? Infinity)
            if (d) return d
        }
        return a.p.at - b.p.at || a.p.paragraph - b.p.paragraph
    })
}
export function edges(rows: Row[], onlyRelations = false) {
    return rows.filter(
        ({ fact: f }) => f.from && f.to && f.verb && f.from !== f.to && (!onlyRelations || f.kind === 'relation')
    )
}
export function neighborhood(rows: Row[], center: string, max: number, depth = 1) {
    const selected = new Set([center])
    for (let i = 0; i < depth; i++) {
        const known = new Set(selected)
        for (const { fact: f } of rows) {
            if (selected.size >= max + 1) break
            if (known.has(f.from)) selected.add(f.to)
            if (known.has(f.to)) selected.add(f.from)
        }
    }
    const shown = rows.filter(({ fact: f }) => selected.has(f.from) && selected.has(f.to))
    return { people: [...selected], shown }
}
export function coalesce(rows: Row[], a: string, b: string) {
    const changes = new Map<string, Fact>()
    for (const { fact: f } of rows) {
        if (![f.title, f.from, f.to].includes(a)) continue
        const name = (s: string) => (a === s ? b : s)
        changes.set(f.id, {
            ...f,
            title: name(f.title),
            from: name(f.from),
            to: name(f.to),
            manual: true,
            aliases: f.title === a ? [f.aliases, a].filter(Boolean).join(', ') : f.aliases
        })
    }
    return changes
}

export const kindLabels: Record<Kind, string[]> = {
    person: ['인물', 'Person'],
    place: ['장소', 'Place'],
    object: ['물건', 'Object'],
    group: ['단체 · 설정', 'Group / lore'],
    event: ['사건', 'Event'],
    relation: ['관계', 'Relationship']
}
export const statusLabels: Record<Status, string[]> = {
    fact: ['행동 · 사실', 'Action / fact'],
    report: ['발언 · 기록', 'Statement'],
    plan: ['약속 · 계획', 'Plan'],
    question: ['미해결', 'Open'],
    conflict: ['엇갈림', 'Conflicting'],
    guess: ['추정', 'Unverified']
}

export function clippedWiki(wiki: Wiki, lines: Passage[], end: number, manual = false) {
    const facts = visibleFacts(wiki, lines, end)
        .map((r) => r.fact)
        .filter((f) => !f.manual || manual)
        .map((f) => ({ ...f, note: undefined }))
    const groups = Object.fromEntries(facts.filter((f) => f.group).map((f) => [f.group, wiki.groups[f.group]]))
    const index = sourceIndex(lines, end)
    const complete = wiki.complete.filter((key) => index.rows.has(key.split('/')[0]))
    return { facts, groups, complete }
}
export function fromShared(input: Pick<Wiki, 'facts' | 'groups' | 'complete'>, lines: Passage[], end: number): Wiki {
    const wiki = blankWiki()
    if (
        !Array.isArray(input?.facts) ||
        !input.groups ||
        (!Array.isArray(input.groups) && typeof input.groups !== 'object')
    )
        return wiki
    const groups: Wiki['groups'] = {}
    for (const [id, group] of Object.entries(input.groups)) {
        if (
            /^[\da-f]+$/i.test(id) &&
            Array.isArray(group) &&
            group.length &&
            group.every((key) => typeof key === 'string')
        )
            groups[id] = group
    }
    const facts: Fact[] = []
    for (const f of input.facts) {
        if (
            !f ||
            typeof f.id !== 'string' ||
            !kinds.includes(f.kind) ||
            !certainty.includes(f.status) ||
            typeof f.title !== 'string' ||
            typeof f.summary !== 'string' ||
            !f.source?.spot ||
            [f.group, f.from, f.to, f.verb, f.known, f.aliases, f.when].some(
                (v) => v != null && typeof v !== 'string'
            ) ||
            (f.order != null && !Number.isFinite(f.order))
        )
            continue
        if (f.group && !Object.hasOwn(groups, f.group)) continue
        facts.push({ ...f, note: undefined })
    }
    const complete = Array.isArray(input.complete) ? input.complete.filter((v) => typeof v === 'string') : []
    return { ...wiki, ...clippedWiki({ ...wiki, groups, facts, complete }, lines, end, true) }
}
