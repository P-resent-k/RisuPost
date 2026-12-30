<script lang="ts">
    import { onDestroy } from 'svelte'
    import {
        ArrowRightIcon,
        BookOpenIcon,
        ClapperboardIcon,
        LibraryBigIcon,
        SparklesIcon,
        QuoteIcon,
        Settings2Icon,
        MessageSquareIcon
    } from '@lucide/svelte'
    import { roomKey } from 'src/ts/story/library.svelte'
    import { prefs } from 'src/ts/story/preferences'
    import { inChat, openMode } from 'src/ts/story/navigation'
    import { anchor, locate, type Passage } from 'src/ts/story/passages'
    import { turnsOf } from 'src/ts/story/evidence'
    import type { Desk } from 'src/ts/story/desk'
    import { visibleFacts } from 'src/ts/story/wiki'
    import { wikiFor, stillRead } from 'src/ts/story/wikiService'
    import { assist, jobError, submodel } from 'src/ts/story/assist'
    import { briefFor } from 'src/ts/story/briefStore'
    import {
        availableRecap,
        briefEnd,
        briefKey,
        briefPrompt,
        briefScope,
        finalExcerpt,
        parseRecap
    } from 'src/ts/story/briefing'
    import ReadMarker from './ReadMarker.svelte'
    import SendPreview from './SendPreview.svelte'

    let { desk }: { desk: Desk } = $props()
    const ko = $derived(desk.ko)
    const t = (a: string, b: string) => (ko ? a : b)
    const shelf = $derived(desk.shelf)
    const mark = $derived(shelf.mark)
    const room = $derived(roomKey(desk.char.chaId, desk.chat.id))
    const book = $derived(briefFor(room))
    const wiki = $derived(wikiFor(room))
    const cursor = $derived(mark.cursor ? desk.lines[locate(desk.lines, mark.cursor)] : undefined)
    const defaultEnd = $derived(briefEnd(desk.lines, mark, desk.end))
    let expanded = $state(false)
    let setup = $state(false)
    let preview = $state(false)
    let local = $state(false)
    let controller = $state<AbortController>()
    let error = $state('')
    let count = $state(30)
    const end = $derived(expanded ? desk.end : defaultEnd)
    const lines = $derived(desk.lines.filter((p) => p.at <= end))
    const last = $derived(lines.at(-1))
    const next = $derived(desk.lines.find((p) => p.at > end))
    const spot = $derived(
        cursor
            ? anchor(cursor, mark.cursor.offset)
            : next
              ? anchor(next)
              : last
                ? anchor(last, last.text.length)
                : undefined
    )
    const level = $derived(shelf.data.briefSize ?? 1)
    const order = $derived(shelf.data.briefOpen)
    const max = $derived([1, 3, 5][level])
    const sources = $derived(
        turnsOf(lines)
            .slice(-Math.min(3, max + 1))
            .map((i) => lines.findLast((p) => p.at === i))
            .reverse()
    )
    const parts = $derived(briefScope(lines, count))
    const key = $derived(briefKey(parts))
    const input = $derived(briefPrompt(parts, ko))
    const model = $derived(submodel(desk.chat))
    const cached = $derived(availableRecap(book.data, parts))
    const facts = $derived(
        visibleFacts(wiki.data, lines, end).filter((r) => !r.fact.manual && r.fact.status !== 'guess')
    )
    const records = $derived(
        cached.length && !local
            ? cached
            : facts
                  .map(({ fact: f, p }) => ({
                      kind: ['question', 'plan'].includes(f.status)
                          ? 'open'
                          : f.status === 'report'
                            ? 'statement'
                            : f.status === 'conflict'
                              ? 'conflict'
                              : 'event',
                      summary: f.summary,
                      p,
                      source: f.source
                  }))
                  .reverse()
    )
    const events = $derived(records.filter((r) => r.kind !== 'open').slice(-max))
    const open = $derived(records.filter((r) => r.kind === 'open').slice(-2))
    const people = $derived(
        Array.from(
            new Set(facts.flatMap(({ fact: f }) => [f.from, f.to, f.kind === 'person' ? f.title : '']).filter(Boolean))
        ).slice(0, 3)
    )
    const days = $derived(shelf.data.briefDays ?? $prefs.briefDays)
    async function summarize() {
        if (controller || !parts.length) return
        const active = new AbortController(),
            saved = book.data
        const { char, chat } = desk,
            rows = parts,
            stamp = key
        controller = active
        error = ''
        const safe = () => !active.signal.aborted && stamp === key && stillRead(chat, shelf, rows)
        try {
            const answer = await assist({ char, chat, model: model.key, request: input, signal: active.signal, safe })
            const items = parseRecap(answer, rows)
            await book.save({ ...saved, key: stamp, items }, safe)
            local = false
            preview = false
        } catch (e) {
            error = jobError(e, ko)
        } finally {
            controller = undefined
        }
    }
    async function clear() {
        try {
            await book.save({ ...book.data, key: '', items: [] })
        } catch (e) {
            error = jobError(e, ko)
        }
    }
    onDestroy(() => controller?.abort())
</script>

{#snippet source(p: Passage)}
    <button class="evidence" onclick={() => inChat('show', { spot: anchor(p) })}
        >#{p.at + 1} · ¶{p.paragraph}<ArrowRightIcon size={12} /></button
    >
{/snippet}
{#snippet openItems()}
    {#if open.length && level > 0}
        <section class="st-note st-stack">
            <h3>{t('약속과 남은 질문', 'Plans & open questions')}</h3>
            {#each open as r}<p>{r.summary} {@render source(r.p)}</p>{/each}
        </section>
    {/if}
{/snippet}
<div class="st-scroll">
    <div class="st-stack catchup">
        <div class="st-row">
            <ReadMarker {desk} />
            <button
                class="st-icon st-push"
                aria-label={t('분량과 알림', 'Length and reminders')}
                aria-pressed={setup}
                onclick={() => (setup = !setup)}><Settings2Icon size={18} /></button
            >
        </div>
        {#if setup}
            <div class="st-card st-stack">
                <label
                    >{t('이 채팅에서 복귀 제안', 'Offer a recap in this chat')}
                    <select value={days} onchange={(e) => shelf.change({ briefDays: +e.currentTarget.value })}>
                        {#each [0, 1, 3, 7, 14, 30] as n}<option value={n}
                                >{n ? n + t('일 뒤', ' days later') : t('끄기', 'Off')}</option
                            >{/each}
                    </select>
                </label>
                <label
                    ><input
                        type="checkbox"
                        checked={order}
                        onchange={(e) => shelf.change({ briefOpen: e.currentTarget.checked })}
                    />{t('남은 일 먼저', 'Open questions first')}</label
                >
                {#if book.data.items.length}<button disabled={!!controller} onclick={clear}
                        >{t('이 기기의 모델 요약 삭제', 'Delete cached summary')}</button
                    >{/if}
            </div>
        {/if}
        {#if desk.missing}<p class="st-warning">
                {t(
                    '읽던 문단이 바뀌었어요. 기준을 확인해 주세요.',
                    'The paragraph you left changed. Check your place.'
                )}
            </p>{/if}
        {#if defaultEnd < desk.end}
            <button onclick={() => (expanded = !expanded)} aria-pressed={expanded}
                >{expanded
                    ? t('멈춘 곳까지만', 'Only up to where I stopped')
                    : t('예전에 읽은 끝까지', 'Include previously read text')} · #{desk.end + 1}</button
            >
        {/if}
        {#if last}
            <div class="st-row">
                <h2>#{end + 1} {t('까지의 이야기', 'so far')}</h2>
                <div class="st-row st-push sizes">
                    {#each [t('짧게', 'Short'), t('기본', 'Regular'), t('자세히', 'Full')] as name, i}<button
                            aria-pressed={level === i}
                            onclick={() => shelf.change({ briefSize: i })}>{name}</button
                        >{/each}
                </div>
            </div>
            {#if order}{@render openItems()}{/if}
            {#if events.length}
                <div class="st-stack events">
                    <div class="st-row">
                        <span class="st-tag"
                            >{cached.length && !local
                                ? t('저장된 모델 요약', 'Saved model recap')
                                : t('위키에서', 'From your wiki')}</span
                        >
                        {#if cached.length}<button onclick={() => (local = !local)}
                                >{local
                                    ? t('저장한 요약', 'Show summary')
                                    : t('기기 자료로 보기', 'Use local sources')}</button
                            >{/if}
                    </div>
                    {#each events as r}
                        <div>
                            <p>
                                {#if r.kind !== 'event'}<small
                                        >{r.kind === 'conflict'
                                            ? t('엇갈림', 'Disputed')
                                            : t('발언 · 기록', 'Statement')}　</small
                                    >{/if}{r.summary}
                                {@render source(r.p)}
                            </p>
                            <details>
                                <summary>{t('근거', 'Evidence')}</summary>
                                <p class="st-quote">{r.source.quote}</p>
                            </details>
                        </div>
                    {/each}
                </div>
            {/if}
            <section class="st-stack excerpts">
                <h3 class="st-row">
                    <QuoteIcon size={18} />{events.length
                        ? t('마지막 장면', 'Last scene')
                        : t('최근 원문', 'In their words')}
                </h3>
                {#each sources.slice(0, events.length ? 1 : 3).reverse() as p}
                    <div>
                        <div class="st-row"><strong>{p.speaker}</strong>{@render source(p)}</div>
                        <p>{finalExcerpt(p.text)}</p>
                    </div>
                {/each}
            </section>
            {#if !order}{@render openItems()}{/if}
            {#if level === 2 && people.length}
                <div class="st-row">
                    <strong>{t('함께 나온 인물', 'People')}</strong>
                    {#each people as name}<button onclick={() => openMode({ mode: 'wiki', selection: name })}
                            >{name}</button
                        >{/each}
                </div>
            {/if}
            <div class="st-row">
                <button onclick={() => openMode({ mode: 'wiki' })}
                    ><LibraryBigIcon size={15} />{t('세계관 위키', 'World wiki')}</button
                >
                <button class="st-push" aria-pressed={preview} onclick={() => (preview = !preview)}
                    ><SparklesIcon size={15} />{t('보조 모델로 1회 요약', 'Summarize once')}</button
                >
            </div>
            {#if preview}
                <section class="st-card st-stack">
                    <label
                        >{t('최근 본문 최대', 'Up to')}<select disabled={!!controller} bind:value={count}
                            >{#each [3, 8, 15, 30] as n}<option value={n}>{n}</option>{/each}</select
                        ></label
                    >
                    {#if parts.length}
                        <small
                            >#{parts[0].line.at + 1} – {end + 1} · {turnsOf(parts.map((e) => e.line)).length}{t(
                                '개 본문 · 온전한 메시지만 포함',
                                ' whole messages'
                            )}</small
                        >
                        <SendPreview {ko} {model} requests={[input]} />
                        {#if controller}<button onclick={() => controller.abort()}>{t('중지', 'Stop')}</button>
                        {:else}<button
                                class="st-primary"
                                disabled={!book.ready || book.failed || !model.key}
                                onclick={summarize}>{t('요약 요청', 'Request summary')}</button
                            >{/if}
                    {:else}<small
                            >{t(
                                '마지막 본문이 너무 길어 원문으로만 표시해요.',
                                'The last reply is too long to include. Showing the original text.'
                            )}</small
                        >{/if}
                </section>
            {/if}
        {:else if desk.end < 0}
            <section class="st-stack st-note">
                <h3>{t('지난 이야기에는 무엇이 나오나요?', 'What appears here?')}</h3>
                <p>
                    {t(
                        '읽은 글을 지정하면 마지막 대화와 위키의 사건, 아직 답이 없는 질문을 한곳에서 볼 수 있어요.',
                        'Set your place for the last conversation, events from your wiki and unanswered questions.'
                    )}
                </p>
                <small
                    >{t(
                        '원문만으로 바로 시작해요. 보조 모델 요약은 직접 요청할 때만 실행돼요.',
                        'Start with excerpts. The secondary model runs only on request.'
                    )}</small
                >
            </section>
        {:else if cursor}<p>{t('아직 첫 메시지를 읽고 있어요.', 'You are still in the first message.')}</p>{/if}
        {#if error}<p class="st-warning" role="status">{error}</p>{/if}
    </div>
</div>
{#if spot}
    <footer class="st-foot">
        <button class="st-primary" onclick={() => openMode({ mode: 'reader', spot })}
            ><BookOpenIcon size={16} />#{(cursor ?? next ?? last).at + 1}
            {desk.end < 0 && !cursor ? t('처음부터 읽기', 'Start reading') : t('이어 읽기', 'Resume')}</button
        >
        <button onclick={() => openMode({ mode: 'vn', spot })}
            ><ClapperboardIcon size={16} />{t('비주얼노벨', 'Novel')}</button
        >
        <button class="st-push" onclick={() => inChat('focus')}
            ><MessageSquareIcon size={16} />{t('답장', 'Reply')}</button
        >
    </footer>
{/if}

<style>
    .catchup {
        max-width: 760px;
        margin: auto;
        gap: 20px;
    }
    .excerpts {
        padding: clamp(16px, 4vw, 30px);
        border-radius: 18px;
        background: var(--st-raise);
    }
    .excerpts p,
    .events p {
        font-size: 16px;
        line-height: 1.9;
        white-space: pre-wrap;
    }
    .excerpts p {
        font-family: var(--risu-theme-font-family, inherit);
        max-height: 35dvh;
        overflow: auto;
    }
    .excerpts strong {
        font-size: 13px;
        color: var(--st-tone);
    }
    .sizes {
        gap: 3px;
    }
    .sizes button {
        padding: 6px 10px;
    }
    button.evidence {
        padding: 3px 8px;
        min-height: 28px;
        display: inline-flex;
        font-size: 12px;
        color: var(--st-tone);
        vertical-align: middle;
    }
    summary {
        cursor: pointer;
        color: var(--st-muted);
        font-size: 12px;
    }
    .st-foot {
        flex-wrap: wrap;
        justify-content: center;
    }
    @media (max-width: 520px) {
        .st-foot {
            gap: 5px;
            padding-inline: 10px;
        }
        .st-foot button {
            padding-inline: 8px;
            font-size: 12px;
        }
    }
</style>
