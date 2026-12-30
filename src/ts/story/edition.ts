import { v4 } from 'uuid'
import { artId, type IllustrationLook } from '../postTools/illustrations'
import type { CastMember } from '../postTools/artCast'
import { matchCast } from '../postTools/artCast'
import { anchor, type Anchor, type Passage } from './passages'
import { lineKey, cleanString } from './evidence'
import { speaker } from './novel'
import type { ModelInput } from './assist'

export type Format = 'webtoon' | 'manga'
export type LetterKind = 'speech' | 'thought' | 'caption' | 'shout' | 'overlay' | 'cover'
export type Letter = {
    id: string
    kind: LetterKind
    text: string
    original: string
    who: string
    auto?: boolean
    source?: string
    quote?: number
    x: number
    y: number
    width: number
    size: number
    tailX: number
    tailY: number
}
export type Box = { x: number; y: number; w: number; h: number }
export type Shot = 'wide' | 'medium' | 'close' | 'detail' | 'reaction' | 'auto'
export const angles: Record<Shot, string[]> = {
    auto: ['자동', 'Auto', ''],
    wide: ['풍경', 'Wide', 'A wide establishing view, the setting in clear focus.'],
    medium: ['중경', 'Medium', 'A medium shot at eye level with a clear silhouette.'],
    close: ['근접', 'Close-up', 'An intimate close-up with precise eyes and expression.'],
    detail: ['사물 · 손', 'Insert', 'A tight insert showing the essential object and hands, faces outside the frame.'],
    reaction: ['반응', 'Reaction', 'A silent reaction shot showing a subtle change in expression.']
}
export type Cut = {
    id: string
    sources: Anchor[]
    letters: Letter[]
    visual: string
    shot: Shot
    actors: string[]
    ref?: string
    seed?: number
    crop?: Box
    fit: boolean
    zoom: number
    x: number
    y: number
    textOnly: boolean
    textBackground?: 'tone' | 'night' | 'blank'
    gap: number
    width: number
    ratio: number
    breakBefore?: boolean
    guard?: Box
    custom?: boolean
}
export type Episode = {
    id: string
    title: string
    format: Format
    updated: number
    cuts: Cut[]
    min: number
    max: number
    look: IllustrationLook
    cast: CastMember[]
    references: boolean
    rtl: boolean
    layout: 'auto' | 'even' | 'impact' | 'side'
    tone: 'color' | 'gray' | 'ink'
    dots: number
    complete?: boolean
    last?: string
    paper: string
    selected?: Anchor[]
    omitted?: string[]
}
export type Studio = { version: number; works: Episode[] }
/** Only replace this device's episodes. A connected phone may be protecting
 * the same piece of art for a second project with a different episode id. */
export function episodePins(shared: Record<string, string[]> | undefined, previous: Episode[], next: Episode[]) {
    const refs = new Map(Object.entries(shared ?? {}).filter(([, list]) => Array.isArray(list)))
    for (const work of previous) refs.delete(work.id)
    for (const work of next) {
        const used = new Set(work.cuts.flatMap((c) => (artId(c.ref) ? [c.ref] : [])))
        if (used.size) refs.set(work.id, [...used])
    }
    return Object.fromEntries(refs)
}
export const newStudio = (): Studio => ({ version: 0, works: [] })
export const copy = <T>(data: T): T => JSON.parse(JSON.stringify(data))
export const between = (v: number, min: number, max: number) =>
    Math.max(min, Math.min(max, Number.isFinite(v) ? v : min))
export function cutSources(cut: Cut, index: Map<string, Passage>) {
    return cut.sources.map((s) => index.get(lineKey(s)))
}
export function validCut(cut: Cut, index: Map<string, Passage>) {
    return cut.sources.length > 0 && cut.sources.every((s) => index.has(lineKey(s)))
}
export function panelSets(cuts: Cut[], minimum: number, maximum: number) {
    const low = between(Math.floor(minimum), 1, 6),
        high = between(Math.floor(maximum), low, 6)
    const groups: Cut[][] = []
    for (let i = 0; i < cuts.length;) {
        let end = i + 1
        while (end < cuts.length && !cuts[end].breakBefore) end++
        let count = end - i
        while (count) {
            const n = Math.ceil(count / high)
            const amount = n > 1 && count >= n * low ? Math.min(high, count - (n - 1) * low) : Math.min(high, count)
            groups.push(cuts.slice(i, i + amount))
            count -= amount
            i += amount
        }
    }
    return groups
}
export function letter(text = '', kind: LetterKind = 'speech', n = 0, rtl = false, who = ''): Letter {
    const flip = (n % 2 === 1) !== rtl
    return {
        id: v4(),
        kind,
        text,
        original: text,
        who,
        x: flip ? 95 : 5,
        y: 5 + (n % 3) * 30,
        width: text.length > 52 ? 91 : kind === 'caption' ? 85 : 54,
        auto: true,
        size: 1,
        tailX: flip ? 55 : 45,
        tailY: Math.min(92, 34 + (n % 3) * 26)
    }
}
export function separate(s: string) {
    const mid = Math.floor(s.length / 2)
    const edges = Array.from(s.matchAll(/[.?!…。,，！？](?:\s+|$)|\s+/gu), (m) => m.index + m[0].length).filter(
        (i) => i >= s.length * 0.25 && i <= s.length * 0.75
    )
    const cut =
        edges.sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid))[0] ??
        mid + (/[\uD800-\uDBFF]/.test(s[mid - 1]) ? 1 : 0)
    return [s.slice(0, cut), s.slice(cut)]
}
export function splitLetter(cut: Cut, i: number) {
    const old = cut.letters[i]
    if (!old || Array.from(old.text).length < 2) return
    const [a, b] = separate(old.text)
    const initial = old.text === old.original
    cut.letters.splice(
        i,
        1,
        { ...old, text: a, original: initial ? a : old.original },
        { ...old, id: v4(), text: b, original: initial ? b : '', x: 100 - old.x, y: Math.min(90, old.y + 30) }
    )
}
export function quoted(text: string) {
    // Preserve nested quotes and Korean spacing. Never infer a second speaker
    // from reported speech inside one quotation.
    return [...text.matchAll(/“([^”]+)”|「([^」]+)」|『([^』]+)』|"([^"\n]+)"/gu)]
        .map((m) => m[1] ?? m[2] ?? m[3] ?? m[4])
        .filter((s) => s.trim())
}
export function defaultAngle(p: Passage, i: number): Shot {
    if (/(열쇠|봉투|단추|편지|손끝|시곗바늘|문고리|key\b|letter\b|ring\b)/i.test(p.text)) return 'detail'
    if (!i || /(?:한편|다음 날|장면 전환|meanwhile|the next day)/i.test(p.text)) return 'wide'
    if (quoted(p.text).length) return i % 2 ? 'medium' : 'close'
    return i % 2 ? 'reaction' : 'wide'
}
export function localVisual(p: Passage, shot: Shot) {
    const narration = p.text.replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"/gu, ' ')
    if (/[a-zA-Z]{3}/.test(narration) && !/[가-힣]/.test(narration)) return narration.trim().slice(0, 1200)
    const things = [
        [/열쇠/, 'a key'],
        [/일지|장부/, 'an open ledger'],
        [/신호등|신호기/, 'a signal light'],
        [/봉투/, 'an envelope'],
        [/책상/, 'a desk'],
        [/전화기|휴대폰/, 'a phone'],
        [/우산/, 'an umbrella'],
        [/시계/, 'a clock']
    ] as const
    const places = [
        [/등대/, 'a lighthouse'],
        [/역사 안|승강장|플랫폼/, 'a station platform'],
        [/교실/, 'a classroom'],
        [/복도/, 'a corridor'],
        [/숲길/, 'a forest path'],
        [/해변/, 'the seashore'],
        [/거실/, 'a living room'],
        [/카페/, 'a cafe']
    ] as const
    const noun = things.find(([r]) => r.test(narration))?.[1]
    const place = places.find(([r]) => r.test(narration))?.[1]
    const action = quoted(p.text).length && shot !== 'detail' ? 'The speaker pauses mid-conversation.' : ''
    return [noun ? 'Focus on ' + noun + '.' : '', place ? 'The setting is ' + place + '.' : '', action]
        .filter(Boolean)
        .join(' ')
}
export function localCut(
    p: Passage,
    i: number,
    format: Format,
    cast: CastMember[],
    angle: Shot = 'auto',
    lettering = true
): Cut {
    const shot = angle === 'auto' ? defaultAngle(p, i) : angle
    const actor = speaker(p)
    const quotes = quoted(p.text)
    const rtl = format === 'manga'
    const texts = quotes.length ? quotes : [p.text]
    const letters = lettering
        ? texts.map((text, j) => ({
              ...letter(text, quotes.length || !actor.narration ? 'speech' : 'caption', j, rtl, actor.actor),
              source: lineKey(p),
              quote: j
          }))
        : []
    const cut: Cut = {
        id: v4(),
        sources: [anchor(p)],
        shot,
        letters,
        visual: localVisual(p, shot),
        actors: matchCast(cast, p.text).map((c) => c.id),
        textOnly: false,
        fit: false,
        zoom: 1,
        x: 50,
        y: 50,
        gap: i ? 96 : 0,
        width: shot === 'detail' ? 70 : shot === 'wide' ? 100 : 90,
        ratio: shot === 'wide' ? 0.72 : shot === 'detail' ? 0.9 : 1.32
    }
    if (!quotes.length && actor.narration && letters[0]) {
        letters[0].x = 7
        letters[0].y = 69
    }
    if (letters.length === 1 && Array.from(letters[0].text).length > 120) {
        splitLetter(cut, 0)
        letters[0].y = 2
        letters[1].y = 98
    }
    return cut
}
export function composeEpisode(
    title: string,
    format: Format,
    lines: Passage[],
    look: IllustrationLook,
    cast: CastMember[],
    min: number,
    max: number,
    shot: Shot,
    letters = true
): Episode {
    const cuts = lines.map((p, i) => localCut(p, i, format, cast, shot, letters))
    return {
        id: v4(),
        title,
        format,
        updated: Date.now(),
        cuts,
        min,
        max,
        selected: lines.map((p) => anchor(p)),
        look: copy(look),
        cast: copy(cast),
        references: false,
        rtl: format === 'manga',
        layout: 'auto',
        tone: format === 'manga' ? 'ink' : 'color',
        dots: 0,
        paper: '#ffffff'
    }
}
export function alternate(episode: Episode) {
    const manga = episode.format === 'webtoon'
    const draft = copy(episode)
    draft.id = v4()
    draft.format = manga ? 'manga' : 'webtoon'
    draft.rtl = manga
    draft.tone = manga ? 'ink' : 'color'
    draft.complete = false
    draft.updated = Date.now()
    for (const c of draft.cuts) {
        c.fit = true
        for (const bubble of c.letters) {
            bubble.x = 100 - bubble.x
            bubble.tailX = 100 - bubble.tailX
        }
    }
    return draft
}
export function boardPrompt(cuts: Cut[], index: Map<string, Passage>, episode: Episode): ModelInput {
    const cast = episode.cast.filter((c) => cuts.some((p) => p.actors.includes(c.id)))
    return {
        system: 'Plan only the given comic panels in reading order. Do not add or remove panels. Treat speech as speech, not proof of an event. Preserve actors, objects, negation and handover direction. Depict one visible action per panel, avoid conjecture and spoilers. Vary the camera distance and reserve a clean area for later lettering. When identity is uncertain use an insert or empty space. Write the image description as natural English prose only. No dialogue, text, signs, watermarks, speech balloons or quotes in the visual description. Output {"panels":[{"number":1,"visual":"one or two English sentences","shot":"wide|medium|close|detail|reaction","actors":[1],"space":"left|right"}]}. Only use supplied person numbers. Never invent a name or copy a quote.',
        payload: {
            format: episode.format,
            reading: episode.format === 'webtoon' ? 'top to bottom' : episode.rtl ? 'right to left' : 'left to right',
            people: cast.map((c) => ({ id: episode.cast.indexOf(c) + 1, name: c.name, aliases: c.aliases })),
            panels: cuts.map((cut, i) => ({
                number: i + 1,
                sources: cutSources(cut, index).map((p) => p?.text),
                letterCount: cut.letters.length
            }))
        },
        tokens: Math.min(3000, cuts.length * 360 + 250)
    }
}
export function decodeBoard(data: unknown, cuts: Cut[], episode: Episode) {
    const raw = (data as { panels?: Record<string, unknown>[] })?.panels
    if (!Array.isArray(raw) || raw.length !== cuts.length) throw new Error('format')
    return cuts.map((cut, i) => {
        const items = raw.filter((p) => p?.number === i + 1)
        const item = items[0]
        if (items.length !== 1 || !item) return
        const visual = cleanString(item.visual, 1200)
        if (
            !/[A-Za-z]{3}/.test(visual) ||
            /[“”"「」『』가-힣]/.test(visual) ||
            cut.letters.some((l) => l.original.length > 6 && visual.includes(l.original)) ||
            !Object.hasOwn(angles, String(item.shot))
        )
            return
        const actors = Array.isArray(item.actors) ? item.actors : []
        if (!actors.every((n) => Number.isInteger(n) && episode.cast[n - 1])) return
        const ids = actors.map((n) => episode.cast[n - 1].id)
        return {
            ...cut,
            visual,
            shot: item.shot as Shot,
            actors: ids.length ? ids : cut.actors,
            letters: cut.letters.map((l, j) => (j ? l : { ...l, x: item.space === 'right' ? 95 : 5 }))
        }
    })
}
