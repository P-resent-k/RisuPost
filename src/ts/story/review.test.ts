import { it, expect, describe } from 'vitest'
import type { Chat, Message } from '../storage/databaseTypes'
import { storyLines, anchor } from './passages'
import { splitBeats, spoken, speaker, beatIndex, sceneHint } from './novel'
import { batches, excerpts, evidence, turnKey } from './evidence'
import {
    blankWiki,
    wikiBatch,
    decodeWiki,
    includeFacts,
    visibleFacts,
    clippedWiki,
    fromShared,
    matchingFacts,
    neighborhood,
    edges
} from './wiki'
import { briefEnd, briefScope, parseRecap, availableRecap, briefKey } from './briefing'
import { pickCorrections, newRules, reviewPlan, validateReview, finishReview, reverseReview } from './repair'
import { type Permission, allocation, mergeUsage } from './automation'

const room = (...texts: string[]) =>
    ({ id: 'test', message: texts.map((data, i) => ({ role: 'char', chatId: String(i + 1), data })) }) as Chat
const lines = (...texts: string[]) => storyLines(room(...texts), { user: 'Me', char: 'Narrator' })
const quote = '강이준이 한서윤에게 열쇠를 건넸다.'
const other = '한서윤은 오늘 자정에 함께 가자고 제안했다.'
const sample = {
    id: 1,
    kind: 'event',
    title: '열쇠 인계',
    summary: '열쇠를 건넸다.',
    quote,
    status: 'fact',
    from: '강이준',
    verb: '열쇠 건넴',
    to: '한서윤'
}
describe('evidence and reader boundaries', () => {
    it('keeps VN beats, speaker and positions through large grapheme clusters', () => {
        const line = lines('서윤: 열차는 오지 않아. ' + '긴 이야기 한 🪼 마리. 장면 👩‍🚀 바뀜! '.repeat(200))[0]
        const beats = splitBeats([line], 43)
        expect(beats.length).toBeGreaterThan(10)
        expect(beats.map((b) => b.text).join('')).toBe(line.text)
        beats.forEach((b, i) => expect(beatIndex(beats, 0, b.offset)).toBe(i))
        expect(speaker(line).actor).toBe('서윤')
        expect(beats.map(spoken).join('')).toBe(line.text.slice(4))
        expect(spoken(splitBeats(lines('“서윤: 이건 인용이야.”'))[0])).toBe('“서윤: 이건 인용이야.”')
        expect(sceneHint({ name: '없는 인물', face: 'unknown', pos: 'left' }, ['이준'], ['base'])).toEqual({
            pos: 'left'
        })
    })
    it('limits wiki batches without losing text inside long paragraphs', () => {
        const parts = excerpts(lines('🌊'.repeat(7000)), 3999)
        expect(parts.map((p) => p.text).join('')).toBe('🌊'.repeat(7000))
        expect(batches(parts, 6000)).toHaveLength(parts.length)
    })
    it('only indexes eight completed and confirmed messages under a single grant', () => {
        const rows = lines(...Array.from({ length: 12 }, (_, i) => '발자국 ' + i))
        const keys = rows.map(turnKey)
        const all = excerpts(rows)
        const first = wikiBatch(blankWiki(), all, keys.slice(1, 9), 7, 23)
        expect(first.keys).toEqual([])
        expect(first.next.pending).toHaveLength(8)
        const second = wikiBatch(first.next, all, keys.slice(7, 11), 9, 23)
        expect(second.keys).toEqual(keys.slice(1, 9))
        expect(second.next.pending).toEqual(keys.slice(9, 11))
        expect(wikiBatch(second.next, all, keys.slice(1, 11), 11, 23)).toBeUndefined()
        expect(wikiBatch(first.next, all, keys.slice(9, 11), 9, 24).next.pending).toEqual(keys.slice(9, 11))
    })
    it('leaves long batches to manual review without blocking subsequent turns', () => {
        const rows = lines('a'.repeat(19000), ...Array.from({ length: 15 }, (_, i) => 'text ' + i))
        const all = excerpts(rows),
            keys = rows.map(turnKey)
        const first = wikiBatch(blankWiki(), all, keys.slice(0, 8), 7, 123)
        expect(first.tooLong).toBe(true)
        expect(first.next.pending).toEqual([])
        expect(first.next.complete).toEqual([])
        expect(wikiBatch(first.next, all, keys.slice(8), 15, 123).keys).toEqual(keys.slice(8))
    })
    it('requires exact evidence, all sources of each model batch and the chosen time', () => {
        const full = lines(quote, other)
        const result = decodeWiki(
            { facts: [sample, { ...sample, id: 2 }, { ...sample, quote: '절대 없음' }] },
            excerpts(full)
        )
        expect(result.rejected).toBe(2)
        const wiki = includeFacts(blankWiki(), result)
        expect(visibleFacts(wiki, full, 1)).toHaveLength(1)
        expect(visibleFacts(wiki, full, 0)).toHaveLength(0)
        expect(visibleFacts(wiki, lines(quote, '새로운 내용'), 1)).toHaveLength(0)
        expect(fromShared(clippedWiki(wiki, full, 1), full, 1).facts).toHaveLength(1)
        expect(fromShared(clippedWiki(wiki, full, 1), full, 0).facts).toHaveLength(0)
        expect(() => decodeWiki({ facts: [{ ...sample, id: 0 }] }, excerpts(full))).toThrow('format')
    })
    it('preserves manual notes, excludes speculation and does not send notes to other devices', () => {
        const data = lines(quote)
        const result = decodeWiki({ facts: [sample] }, excerpts(data))
        const wiki = includeFacts(blankWiki(), result)
        wiki.facts[0] = { ...wiki.facts[0], summary: '내 해석', manual: true, note: '개인용' }
        const again = includeFacts(wiki, result)
        expect(again.facts[0].summary).toBe('내 해석')
        expect(clippedWiki(wiki, data, 0).facts).toHaveLength(0)
        expect(JSON.stringify(clippedWiki(wiki, data, 0, true))).not.toContain('개인용')
        const rows = visibleFacts(wiki, data, 0)
        expect(neighborhood(edges(rows), '강이준', 4).people).toEqual(['강이준', '한서윤'])
        expect(edges(rows, true)).toHaveLength(0)
        wiki.facts[0].status = 'guess'
        expect(matchingFacts(rows, '열쇠', '', false)).toHaveLength(0)
        expect(matchingFacts(rows, '열쇠', '', true)).toHaveLength(1)
    })
    it('never uses the unseen tail of a partial turn, and invalidates a cached summary after edits', () => {
        const data = lines(quote, other + '\n\n아직 안 읽은 반전')
        expect(briefEnd(data, { cursor: anchor(data[1], 4) }, 1)).toBe(0)
        const parts = briefScope(data.slice(0, 1))
        expect(briefScope(data, 3, 50)).toHaveLength(0)
        const items = parseRecap({ items: [{ id: 1, kind: 'event', summary: '인계', quote }] }, parts)
        const cache = { version: 1, key: briefKey(parts), items }
        expect(availableRecap(cache, parts)).toHaveLength(1)
        expect(availableRecap(cache, briefScope(lines(quote + ' 아니다')))).toHaveLength(0)
    })
})
describe('bounded correction', () => {
    const pair = { before: '한서연', after: '한서윤', allow: true }
    const rules = { ...newRules(), spellings: [pair], repeat: true }
    const change = { type: 'name', paragraph: 1, before: pair.before, after: pair.after, reason: '표기 확인' }
    const msg = (data: string): Message => ({ role: 'char', chatId: 'new', data })
    const review = (text: string, changes: unknown[], apply = true) => {
        const plan = reviewPlan(text, rules, [], 0, true)
        return finishReview(msg(text), plan, validateReview({ changes }, plan), apply, true)
    }
    it('corrects only authorized, unambiguous, unquoted text and retains a verified inverse', () => {
        const text = '한서연 기록관이 등대에 도착했다.'
        const r = review(text, [change])
        expect(r.next).toBe('한서윤 기록관이 등대에 도착했다.')
        expect(reverseReview(msg(r.next), r.result)).toBe(text)
        expect(reverseReview(msg(r.next + '!'), r.result)).toBeUndefined()
        expect(review(text, [change], false).next).toBe(text)
        for (const protectedText of [
            '“한서연, 봤어?”',
            '한서연 기록관은 가명으로 불렀다.',
            '한서연희가 왔다.',
            '한서연 씨.\n\n한서연 씨.'
        ]) {
            expect(review(protectedText, [change]).next).toBe(protectedText)
        }
    })
    it('does not accept code, invented references, ambiguous targets, overlaps or a rule from a future turn', () => {
        const text = '한서연 기록관이 도착했다.'
        for (const c of [
            { after: '{{setvar::foo::1}}' },
            { before: '아무개' },
            { paragraph: 2 },
            { evidence: 34 },
            { type: 'facts' }
        ]) {
            expect(() => review(text, [{ ...change, ...c }])).toThrow('format')
        }
        expect(review(text, [change, change]).next).toBe(text)
        expect(() => review('한서연 그리고 한서연', [change])).toThrow('format')
        const future = lines(quote, other)
        const r = reviewPlan(text, { ...rules, evidence: [evidence(future[1], other)] }, future, 1, true)
        expect(r.proof).toHaveLength(0)
        expect(JSON.stringify(r.request.payload)).not.toContain(quote)
        const narrowed = reviewPlan(
            '앞 대목\n\n' + text + '\n\n<think>숨김</think>\n\n마지막',
            rules,
            [],
            1,
            true,
            [2, 2]
        )
        expect(narrowed.segments.map((p) => p.text)).toEqual([text])
    })
    it('keeps only verified repeats and can roll back shifted positions together', () => {
        const copy = '오래된 시계가 멈춰 있었다.'
        const old = copy + ' ' + copy
        const text = old + '\n\n한서연 기록관이 들어왔다.'
        const r = review(text, [
            { ...change, type: 'repeat', before: old, after: copy },
            { ...change, paragraph: 2 }
        ])
        expect(r.result.applied).toHaveLength(2)
        expect(reverseReview(msg(r.next), r.result)).toBe(text)
    })
    it('passes candidate paragraphs only and skips the request on a clean reply', () => {
        const local = { ...rules, candidateOnly: true }
        const text = '멀쩡한 문장.\n\n한서연이 떠났다.\n\n다른 이야기.'
        const before = reviewPlan(text, local, [], 0, true, undefined, true)
        expect(before.segments.map((s) => s.n)).toEqual([2])
        expect(JSON.stringify(before.request.payload)).not.toContain('다른 이야기')
        expect(reviewPlan('이상이 없다.', local, [], 0, true, undefined, true).segments).toEqual([])
        expect(reviewPlan(text, local, [], 0, true).segments).toHaveLength(3)
    })
    it('checks plain final choice lists locally and never changes option text or scripted branches', () => {
        const local = { ...rules, types: [...rules.types, 'choices' as const], renumber: true }
        const list = '1. 잠시 기다린다\n1. 집에 간다\n3. 문을 연다'
        const choice = { ...change, type: 'choices', paragraph: 3, before: '1. 집에 간다', after: '2. 집에 간다' }
        const run = (text: string, after = choice.after) => {
            const plan = reviewPlan(text, local, [], 0, true)
            return finishReview(msg(text), plan, validateReview({ changes: [{ ...choice, after }] }, plan), true, true)
        }
        const text = '선택지\n' + list
        const { result, next } = run(text)
        expect(next).toBe(text.replace(choice.before, choice.after))
        expect(reverseReview(msg(next), result)).toBe(text)
        for (const t of ['일기\n' + list, text + '\n4. 1번으로 간다', text + '\n{{goto::1}}', text + '\n뒷이야기']) {
            expect(run(t).next).toBe(t)
        }
        expect(run(text, '2. 일을 마친다').next).toBe(text)
    })
    it('applies disjoint suggestions together and preserves the inverse of earlier auto edits', () => {
        const text = '등대에 갔다.\n\n한서연은 쪽지를 찾았다.\n\n배를 불렀다.'
        const r = review(text, [
            change,
            { ...change, type: 'language', before: '등대에', after: '오래된 등대에' },
            { ...change, paragraph: 2 },
            { ...change, type: 'language', paragraph: 3, before: '배를', after: '작은 배를' }
        ])
        const reply = msg(r.next)
        const edits = r.result.proposed
        expect(edits).toHaveLength(2)
        expect(pickCorrections(reply, r.result, [edits[0], edits[0]])).toBeUndefined()
        const batch = pickCorrections(reply, r.result, edits)
        const after = msg(r.next.slice(0, batch.start) + batch.replacement + r.next.slice(batch.end))
        expect(after.data).toBe('오래된 등대에 갔다.\n\n한서윤은 쪽지를 찾았다.\n\n작은 배를 불렀다.')
        expect(reverseReview(after, batch.result)).toBe(after.data.replace('한서윤', '한서연'))
        expect(batch.result.proposed).toEqual([])
    })
    it('counts a synchronized request once, using the original time zone and the lower total ceiling', () => {
        const now = Date.parse('2026-12-31T18:00:00Z')
        const seen = ['wiki/abcd0123abcd0123']
        const remote = { zone: 'Asia/Seoul', day: '2027-01-01', seen }
        const local = { ...remote, seen: [...seen, 'repair/0123abcd0123abcd'] }
        const merged = mergeUsage(local, remote, now)
        expect(merged).toMatchObject({ zone: 'Asia/Seoul', day: '2027-01-01', wiki: 1, repair: 1 })
        const grant: Permission = { worker: 'wiki', model: 'test', mode: 'wiki', cap: 3, since: 2, rules: '' }
        expect(() => allocation(grant, merged, 'new', merged.day, 2)).toThrow('limit')
        expect(() => allocation(grant, merged, seen[0], merged.day, 10)).toThrow('duplicate')
        expect(mergeUsage(undefined, remote, now + 86400000).seen).toEqual([])
        expect(mergeUsage(undefined, { ...remote, seen: ['do not persist', ...seen] }, now).seen).toEqual(seen)
    })
    it('counts before dispatch and rejects duplicate, per-feature and combined excess', () => {
        const p: Permission = { worker: 'wiki', model: 'test', mode: 'wiki', cap: 3, since: 0, rules: '' }
        let counts = allocation(p, undefined, 'a', 'test')
        expect(() => allocation(p, counts, 'a', 'test')).toThrow('duplicate')
        for (let i = 0; i < 2; i++) counts = allocation(p, counts, 'b' + i, 'test')
        expect(() => allocation(p, counts, 'next', 'test')).toThrow('limit')
        const r: Permission = { ...p, worker: 'repair', mode: 'apply', cap: 10 }
        for (let i = 0; i < 7; i++) counts = allocation(r, counts, 'x' + i, 'test')
        expect(() => allocation(r, counts, 'last', 'test')).toThrow('limit')
        expect(allocation(p, counts, 'a', 'tomorrow').wiki).toBe(1)
    })
})
