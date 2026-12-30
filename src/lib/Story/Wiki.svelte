<script lang="ts">
    import { tick, untrack } from 'svelte'
    import {
        ArrowLeftIcon,
        ArrowRightIcon,
        NetworkIcon,
        LibraryBigIcon,
        HistoryIcon,
        PlusIcon,
        PencilIcon,
        SearchIcon,
        SparklesIcon,
        Settings2Icon,
        Undo2Icon,
        BookOpenIcon,
        XIcon
    } from '@lucide/svelte'
    import type { Desk } from 'src/ts/story/desk'
    import { roomKey } from 'src/ts/story/library.svelte'
    import { anchor } from 'src/ts/story/passages'
    import { composerStatus, inChat, openMode } from 'src/ts/story/navigation'
    import { appendPostDraft } from 'src/ts/postTools/panel'
    import { studioModel } from 'src/ts/postTools/model'
    import { turnsOf, lineKey } from 'src/ts/story/evidence'
    import { wikiFor, unfinished, cancelWiki } from 'src/ts/story/wikiService'
    import { authorize } from 'src/ts/story/automation'
    import { jobError } from 'src/ts/story/assist'
    import {
        visibleFacts,
        matchingFacts,
        witnesses,
        kindLabels,
        statusLabels,
        kinds,
        chronology,
        coalesce,
        blankWiki,
        clippedWiki,
        fromShared,
        type Row,
        type Fact,
        type Wiki
    } from 'src/ts/story/wiki'
    import ReadMarker from './ReadMarker.svelte'
    import WikiTools from './WikiTools.svelte'
    import FactEditor from './FactEditor.svelte'
    import Relations from './Relations.svelte'

    let { desk }: { desk: Desk } = $props()
    const ko = $derived(desk.ko)
    const t = (a: string, b: string) => (ko ? a : b)
    const room = $derived(roomKey(desk.char.chaId, desk.chat.id))
    const book = $derived(wikiFor(room))
    const wiki = $derived(book.data)
    const tabs = $derived([
        [t('문서', 'Entries'), LibraryBigIcon],
        [t('관계도', 'Graph'), NetworkIcon],
        [t('사건 연표', 'Timeline'), HistoryIcon],
        [t('검토', 'Review'), SearchIcon],
        [t('정리', 'Index'), SparklesIcon],
        [t('관리', 'Manage'), Settings2Icon]
    ] as const)
    let tab = $state(0)
    let root: HTMLElement
    let q = $state(untrack(() => desk.page.selection || ''))
    let cutoff = $state<number>()
    let who = $state('')
    let category = $state('')
    let storyOrder = $state(false)
    let selected = $state('')
    let compare = $state('')
    let editing = $state<{ version: number; id?: string }>()
    let destination = $state('')
    let origin = $state('')
    let confirm = $state('')
    let manual = $state(false)
    let limit = $state(48)
    let message = $state('')
    let undo = $state.raw<Wiki>()
    const end = $derived(Math.min(desk.end, cutoff ?? desk.end))
    const all = $derived(desk.lines.filter((p) => p.at <= desk.end))
    const turns = $derived(turnsOf(all))
    const lines = $derived(all.filter((p) => p.at <= end))
    const latest = $derived(
        lines.find((p) => p.at === desk.page.at && (!desk.page.paragraph || desk.page.paragraph === p.paragraph)) ??
            lines.at(-1)
    )
    const rows = $derived(visibleFacts(wiki, lines, end))
    const shared = $derived(fromShared(desk.chat.storyWiki, lines, end))
    const names = $derived(
        Array.from(new Set(rows.flatMap((r) => [r.fact.title, r.fact.from, r.fact.to]).filter(Boolean)))
    )
    const speakers = $derived(
        Array.from(new Set(rows.filter((r) => r.fact.status !== 'guess').flatMap((r) => witnesses(r.fact))))
    )
    const allMatches = $derived(matchingFacts(rows, q, speakers.includes(who) ? who : '', tab === 3))
    const matches = $derived(category && tab === 0 ? allMatches.filter((r) => r.fact.kind === category) : allMatches)
    const shown = $derived(
        tab === 2
            ? chronology(
                  matches.filter(
                      (r) =>
                          r.fact.kind === 'event' ||
                          !!r.fact.verb ||
                          !!r.fact.when ||
                          ['plan', 'question'].includes(r.fact.status)
                  ),
                  storyOrder
              )
            : matches
    )
    const selectedRow = $derived(rows.find((r) => r.fact.id === selected))
    const other = $derived(rows.find((r) => r.fact.id === compare))
    const editRow = $derived(rows.find((r) => r.fact.id === editing?.id))
    const missing = $derived(new Set(unfinished(lines, wiki).map((e) => e.line.at)).size)
    const changed = $derived(coalesce(rows, origin, destination))
    const index = $derived(ko ? 0 : 1)
    const arrow = $derived(t('원문', 'Source'))
    const reference = $derived(selectedRow?.fact.source.quote)
    const share = $derived(clippedWiki(wiki, lines, end, manual))
    const docs = $derived.by(() => {
        const groups = new Map<string, Row[]>()
        for (const row of matches) {
            const key = JSON.stringify([row.fact.kind, row.fact.title])
            if (!groups.has(key)) groups.set(key, [])
            groups.get(key).push(row)
        }
        return [...groups.values()]
    })
    function reset() {
        selected = ''
        editing = undefined
        compare = ''
        confirm = ''
        message = ''
    }
    function switchTo(i: number) {
        reset()
        tab = i
        limit = 48
        void tick().then(() => root?.scrollTo(0, 0))
    }
    function select(r: Row) {
        reset()
        selected = r.fact.id
        void tick().then(() => root?.scrollTo(0, 0))
    }
    function edit(id?: string) {
        editing = { version: wiki.version, id }
        confirm = ''
        root?.scrollTo(0, 0)
    }
    function find(text = '') {
        switchTo(0)
        q = text
        category = ''
        who = ''
    }
    async function store(next: Wiki, restore = true) {
        const previous = wiki
        try {
            await book.save(next)
            undo = restore ? previous : undefined
            reset()
            return true
        } catch (e) {
            message = jobError(e, ko)
            return false
        }
    }
    async function save(f: Fact) {
        if (
            editing.version !== wiki.version ||
            !lines.some((p) => lineKey(p) === lineKey(f.source.spot) && p.text.includes(f.source.quote))
        ) {
            message = t(
                '원문이나 위키가 바뀌었어요. 대목을 다시 선택해 주세요.',
                'The text or wiki changed. Select a source again.'
            )
            return
        }
        if (await store({ ...wiki, facts: [f, ...wiki.facts.filter((i) => i.id !== f.id)] })) find(f.title)
    }
    function shareNow() {
        desk.chat.storyWiki = JSON.parse(JSON.stringify(share))
        confirm = ''
        message = t('이 채팅에 위키 사본을 저장했어요.', 'A snapshot was added to this chat.')
    }
    async function pull() {
        const known = new Set(wiki.facts.map((f) => f.id))
        await store({
            ...wiki,
            facts: [...wiki.facts, ...shared.facts.filter((f) => !known.has(f.id))],
            groups: { ...shared.groups, ...wiki.groups },
            complete: Array.from(new Set([...wiki.complete, ...shared.complete]))
        })
    }
    async function clear() {
        authorize(room, 'wiki')
        cancelWiki(room)
        await store({ ...blankWiki(), version: wiki.version }, false)
    }
    function insert() {
        if (!reference || /[{}<>]/.test(reference) || composerStatus()?.draft.includes(reference)) return
        if (appendPostDraft(desk.chat.id, '“' + reference + '”')) void inChat('focus')
        else message = t('작성 중인 입력창을 확인해 주세요.', 'Check the composer.')
    }
    $effect(() => {
        const back = (event: Event) => {
            if (confirm || editing || selected) {
                event.preventDefault()
                if (confirm) confirm = ''
                else if (editing) editing = undefined
                else reset()
            }
        }
        window.addEventListener('risupost:story-back', back)
        return () => window.removeEventListener('risupost:story-back', back)
    })
</script>

<nav class="st-tabs">
    {#each tabs as [name, Icon], i}
        <button aria-pressed={tab === i} onclick={() => switchTo(i)}><Icon size={15} />{name}</button>
    {/each}
</nav>
{#snippet record(r: Row)}
    {@const f = r.fact}
    <section class="st-card st-stack record">
        <div class="st-row">
            <span class="st-tag">{kindLabels[f.kind][index]}</span>
            <strong>{statusLabels[f.status][index]}</strong>
            <small>{f.manual ? t('내가 작성', 'My entry') : t('모델 정리', 'Model summary')}</small>
            <button class="st-push" onclick={() => edit(f.id)}><PencilIcon size={14} />{t('수정', 'Edit')}</button>
        </div>
        <h2>{f.title}</h2>
        <p>{f.summary}</p>
        {#if f.aliases}<small>{t('별칭', 'Aliases')} · {f.aliases}</small>{/if}
        {#if f.from && f.to}
            <div class="st-row">
                <button onclick={() => find(f.from)}>{f.from}</button>{f.verb}
                <ArrowRightIcon size={15} /><button onclick={() => find(f.to)}>{f.to}</button>
            </div>
        {/if}
        {#if f.known}<small>{t('직접 보고 들은 사람', 'Witnessed by')} · {f.known}</small>{/if}
        {#if f.when}<small>{t('당시', 'Story time')} · {f.when}</small>{/if}
        {#if f.note}<p class="st-note">{f.note}</p>{/if}
        <h4>{arrow}　#{r.p.at + 1} · ¶{r.p.paragraph}</h4>
        <p class="st-quote">{f.source.quote}</p>
        <details>
            <summary>{t('문단 전체 보기', 'Full paragraph')}</summary>
            <p class="st-quote">{r.p.text}</p>
        </details>
        <div class="st-row">
            <button onclick={() => inChat('show', { spot: anchor(r.p) })}
                ><BookOpenIcon size={15} />{t('채팅에서 보기', 'Open in chat')}</button
            >
            <button
                onclick={() => {
                    cutoff = r.p.at
                    reset()
                }}>{t('이때로 이동', 'As of this turn')}</button
            >
            {#if !f.manual && f.status === 'fact' && r === selectedRow && !/[{}<>]/.test(reference)}
                <button onclick={() => (confirm = 'quote')}>{t('원문을 입력창에', 'Quote in draft')}</button>
                <button onclick={() => openMode({ mode: 'repair', spot: anchor(r.p), selection: f.source.quote })}
                    >{t('교정 기준으로 검토', 'Review as a rule')}</button
                >
            {/if}
            <button onclick={() => (confirm = 'drop/' + f.id)}>{t('삭제', 'Remove')}</button>
        </div>
        {#if confirm === 'drop/' + f.id}
            <div class="st-row st-warning">
                {t('이 항목과 메모를 지울까요?', 'Delete this entry and note?')}
                <button onclick={() => (confirm = '')}>{t('취소', 'Cancel')}</button>
                <button onclick={() => store({ ...wiki, facts: wiki.facts.filter((i) => i.id !== f.id) })}
                    >{t('삭제', 'Delete')}</button
                >
            </div>
        {:else if confirm === 'quote' && r === selectedRow}
            <div class="st-stack st-note">
                <span>{studioModel(desk.chat, 'model').label}　·　+{reference.length + 2}{t('자', ' chars')}</span>
                <p>“{reference}”</p>
                <small
                    >{t(
                        '과거 기록을 초안에 추가해요. 보내기 전까지 수정하거나 지울 수 있어요.',
                        'Adds a historical quote to your draft for review. You can edit or remove it before sending.'
                    )}</small
                >
                <button disabled={composerStatus()?.draft.includes(reference)} onclick={insert}
                    >{t('초안에 추가', 'Insert in draft')}</button
                >
            </div>
        {/if}
    </section>
{/snippet}
<div class="st-scroll st-stack" bind:this={root}>
    {#if !book.ready}<p role="status">{t('위키를 여는 중…', 'Opening wiki…')}</p>
    {:else if book.failed}<button onclick={() => book.reload()}
            >{t('기기 저장소 다시 열기', 'Retry device storage')}</button
        >
    {:else}
        {#if message}<p class="st-note" role="status">{message}</p>{/if}
        {#if undo && wiki.version === undo.version + 1}
            <div class="st-row">
                <button onclick={() => store({ ...undo, version: wiki.version }, false)}
                    ><Undo2Icon size={14} />{t('위키 변경 되돌리기', 'Undo wiki change')}</button
                >
            </div>
        {/if}
        {#if !editing && !selectedRow}
            <div class="st-row bounds">
                <ReadMarker {desk} />
                {#if desk.end >= 0 && tab !== 4}
                    <label class="st-push"
                        >{t('기준 시점', 'As of')}
                        <select
                            value={end}
                            onchange={(e) => {
                                cutoff = +e.currentTarget.value
                                reset()
                                who = ''
                                origin = ''
                                destination = ''
                                q = ''
                            }}
                        >
                            {#each turns as i}<option value={i}
                                    >#{i + 1}{i === desk.end ? t(' · 최근', ' · Latest') : ''}</option
                                >{/each}
                        </select>
                    </label>
                {/if}
            </div>
        {/if}
        {#if !lines.length}
            {#if cutoff != null}<button onclick={() => (cutoff = undefined)}
                    >{t('읽은 시점으로', 'Return to read marker')}</button
                >{/if}
        {:else if editing}
            {#if editing.id && !editRow}<button onclick={reset}
                    >{t('근거가 바뀌었어요 · 돌아가기', 'Source changed · Back')}</button
                >
            {:else}<FactEditor
                    {ko}
                    {lines}
                    row={editRow}
                    start={editRow?.p ?? latest}
                    close={() => (editing = undefined)}
                    {save}
                />{/if}
        {:else if selectedRow}
            <div class="st-row">
                <button onclick={reset}><ArrowLeftIcon size={15} />{tabs[tab][0]}</button>
                <label class="st-push"
                    >{t('근거 비교', 'Compare')}
                    <select bind:value={compare}
                        ><option value="">{t('다른 기록 선택', 'Choose another')}</option>
                        {#each rows.filter((r) => r !== selectedRow) as r}<option value={r.fact.id}
                                >#{r.p.at + 1} {r.fact.title} · {r.fact.summary.slice(0, 22)}</option
                            >{/each}
                    </select>
                </label>
            </div>
            <div class="record-grid">
                {@render record(selectedRow)}{#if other}{@render record(other)}{/if}
            </div>
            {#each rows.filter((r) => r !== selectedRow && r.fact.title === selectedRow.fact.title) as r}
                <button class="related" onclick={() => select(r)}>#{r.p.at + 1}　{r.fact.summary}</button>
            {/each}
        {:else if tab === 4}
            <WikiTools {desk} {end} close={() => find('')} />
        {:else if tab === 5}
            <div class="st-card st-stack">
                <h3>{t('이름 묶기', 'Merge names')}</h3>
                <p>
                    {t(
                        '현재 시점에 보이는 문서와 관계만 바꿔요. 동명이인이라면 각각의 기록을 수정해 구분하세요.',
                        'Only visible entries change. Edit individual records to distinguish namesakes.'
                    )}
                </p>
                <div class="st-row">
                    <select bind:value={origin} aria-label={t('이전 이름', 'Old name')}
                        ><option value="">—</option>{#each names as name}<option>{name}</option>{/each}</select
                    >
                    <ArrowRightIcon size={15} /><input
                        list="wiki-names"
                        maxlength="72"
                        bind:value={destination}
                        placeholder={t('묶을 이름', 'New name')}
                    />
                    <datalist id="wiki-names"
                        >{#each names as name}<option value={name}></option>{/each}</datalist
                    >
                </div>
                {#if origin && destination.trim() && origin !== destination && names.includes(origin)}
                    {#each rows
                        .filter((r) => changed.has(r.fact.id) || r.fact.title === destination)
                        .slice(0, 10) as r}<p class="st-quote">#{r.p.at + 1} · {r.fact.source.quote}</p>{/each}
                    <button onclick={() => store({ ...wiki, facts: wiki.facts.map((f) => changed.get(f.id) ?? f) })}
                        >{changed.size}{t('개 항목 이름 변경', ' entries to rename')}</button
                    >
                {/if}
            </div>
            <div class="st-card st-stack">
                <h3>{t('다른 기기에서 이어 보기', 'Read on another device')}</h3>
                <p>
                    {t(
                        '기본은 이 기기 저장이에요. 위키 사본을 채팅에 포함하면 채팅 동기화나 백업에도 함께 들어가요. 개인 메모와 자동 요청 설정은 제외해요.',
                        'By default entries stay here. A snapshot follows this chat in sync and backups. Private notes and automation settings stay here.'
                    )}
                </p>
                <label
                    ><input type="checkbox" bind:checked={manual} />{t(
                        '내가 작성·수정한 항목도 포함',
                        'Include my entries and edits'
                    )}</label
                >
                <div class="st-row">
                    <button disabled={!share.facts.length} onclick={() => (confirm = 'share')}
                        >{t('사본 저장', 'Save snapshot')} · {share.facts.length}</button
                    >
                    {#if desk.chat.storyWiki}
                        <button disabled={!shared.facts.length} onclick={pull}
                            >{t('사본에서 빠진 항목 추가', 'Add missing from snapshot')} · {shared.facts.length}</button
                        >
                        <button onclick={() => (confirm = 'unshare')}>{t('채팅의 사본 삭제', 'Delete snapshot')}</button
                        >
                    {/if}
                </div>
                <button onclick={() => (confirm = 'clear')}
                    >{t('이 기기에서 이 위키 지우기', 'Delete this local wiki')}</button
                >
                {#if confirm}
                    <div class="st-row st-warning">
                        {confirm === 'share'
                            ? t(
                                  '이 시점까지의 문장과 인용을 사본으로 저장해요. 기존 사본은 교체돼요.',
                                  'Replace the snapshot with entries and quotes through this point.'
                              )
                            : confirm === 'unshare'
                              ? t('채팅에 첨부한 사본만 지울까요?', 'Remove the shared snapshot only?')
                              : t(
                                    '이 기기의 문서와 메모, 자동 정리 설정을 모두 지울까요?',
                                    'Permanently erase local entries, notes and automation settings?'
                                )}
                        <button onclick={() => (confirm = '')}>{t('취소', 'Cancel')}</button>
                        <button
                            onclick={() => {
                                if (confirm === 'share') shareNow()
                                else if (confirm === 'unshare') {
                                    delete desk.chat.storyWiki
                                    confirm = ''
                                } else void clear()
                            }}>{t('확인', 'Confirm')}</button
                        >
                    </div>
                {/if}
            </div>
        {:else}
            <div class="st-row filter">
                <label
                    ><SearchIcon size={16} /><input
                        type="search"
                        bind:value={q}
                        placeholder={t('이름, 별칭, 물건, 사건 찾기', 'Find a person, alias, object or event')}
                    /></label
                >
                {#if speakers.length}
                    <select bind:value={who} aria-label={t('시점 인물', 'Witness')}
                        ><option value="">{t('독자 시점', 'Reader view')}</option>{#each speakers as name}<option
                                >{name}</option
                            >{/each}</select
                    >
                {/if}
                <button onclick={() => edit()}><PlusIcon size={16} />{t('직접 등록', 'Add entry')}</button>
                <button class="st-primary" onclick={() => switchTo(4)}
                    ><SparklesIcon size={15} />{t('정리하기', 'Index')}</button
                >
            </div>
            {#if !rows.length && !q}
                <div class="st-message">
                    <LibraryBigIcon size={32} />
                    <h3>{t('이 시점에 확인된 기록이 없어요.', 'No verified entries at this point.')}</h3>
                    <p>
                        {t(
                            '원문에서 직접 등록하거나 읽은 대화만 보조 모델로 정리해 보세요.',
                            'Record a passage yourself or index read text with a submodel.'
                        )}
                    </p>
                    {#if shared.facts.length}<button onclick={pull}
                            >{t('채팅에 저장한 사본 열기', 'Read from the chat snapshot')}</button
                        >{/if}
                </div>
            {:else if tab === 1}
                <Relations {ko} rows={matches} {select} />
            {:else}
                {#if tab === 0}
                    <div class="st-row">
                        <button aria-pressed={!category} onclick={() => (category = '')}>{t('전체', 'All')}</button>
                        {#each kinds.filter((k) => allMatches.some((r) => r.fact.kind === k)) as k}<button
                                aria-pressed={category === k}
                                onclick={() => (category = k)}>{kindLabels[k][index]}</button
                            >{/each}
                    </div>
                {:else if tab === 2}
                    <div class="st-row">
                        <button aria-pressed={!storyOrder} onclick={() => (storyOrder = false)}
                            >{t('알게 된 순서', 'Discovery order')}</button
                        >
                        <button aria-pressed={storyOrder} onclick={() => (storyOrder = true)}
                            >{t('사건 순서', 'Story order')}</button
                        >
                        {#if storyOrder}<small
                                >{t(
                                    '수정에서 사건 순서를 정해 주세요. 시점 미상은 뒤에 모아요.',
                                    'Set event order in Edit. Unknown times follow.'
                                )}</small
                            >{/if}
                    </div>
                {:else}<small
                        >{t(
                            '추정, 미해결, 엇갈리는 증언을 원문과 비교해 주세요.',
                            'Compare hypotheses, open questions and conflicts with their sources.'
                        )}</small
                    >{/if}
                {#if !shown.length}<p class="st-message">{t('일치하는 근거가 없어요.', 'No matching sources.')}</p>
                {:else if tab === 0}
                    <div class="cards">
                        {#each docs.slice(0, limit) as group}
                            {@const r = group[0]}
                            <button class="doc" onclick={() => select(r)}>
                                <span class="st-row"
                                    ><span class="st-tag">{kindLabels[r.fact.kind][index]}</span><small
                                        >{statusLabels[r.fact.status][index]}</small
                                    ><small class="st-push">#{r.p.at + 1}</small></span
                                >
                                <strong>{r.fact.title}</strong>
                                <span>{r.fact.summary}</span>
                                <small
                                    >{r.fact.manual ? t('내 기록', 'My entry') : t('모델 정리', 'Model summary')} · {t(
                                        '근거',
                                        'Sources'
                                    )}
                                    {group.length}</small
                                >
                            </button>
                        {/each}
                    </div>
                {:else}
                    <div class="events">
                        {#each shown.slice(0, limit) as r}
                            <button class="event" onclick={() => select(r)}>
                                <small>#{r.p.at + 1} · {r.fact.when || t('시점 미상', 'Unknown time')}</small>
                                <span><strong>{r.fact.title}</strong>　{r.fact.summary}</span>
                                <span class="st-tag">{statusLabels[r.fact.status][index]}</span>
                            </button>
                        {/each}
                    </div>
                {/if}
                {#if (tab === 0 ? docs : shown).length > limit}<button onclick={() => (limit += 48)}
                        >{t('더 보기', 'More')}</button
                    >{/if}
            {/if}
            <small
                >{t('이 구간에서 정리하지 않은 본문', 'Unindexed messages in this range')}
                {missing} · {t('기기 내 검색', 'On-device search')}</small
            >
        {/if}
    {/if}
</div>

<style>
    .bounds {
        gap: 7px;
    }
    .bounds label,
    .st-push {
        max-width: 100%;
    }
    .filter label {
        flex: 1;
        min-width: min(100%, 220px);
    }
    .filter input {
        width: 100%;
    }
    .cards,
    .record-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 270px), 1fr));
        gap: 12px;
    }
    .record-grid {
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 350px), 1fr));
    }
    button.doc {
        display: flex;
        flex-direction: column;
        align-items: stretch;
        justify-content: flex-start;
        border: 1px solid var(--st-line);
        border-radius: 15px;
        background: var(--st-bg);
        text-align: start;
        padding: 17px;
        gap: 11px;
        line-height: 1.6;
        font-weight: 400;
    }
    button.doc:hover {
        background: var(--st-tint);
        border-color: var(--st-tone);
    }
    .doc > strong {
        font-size: 17px;
        font-weight: 700;
    }
    .doc > small {
        margin-top: auto;
    }
    .doc > span:nth-child(3) {
        display: -webkit-box;
        line-clamp: 4;
        -webkit-line-clamp: 4;
        -webkit-box-orient: vertical;
        overflow: hidden;
    }
    .events {
        border-inline-start: 2px solid var(--st-line);
        margin-inline-start: 8px;
        padding-inline-start: 18px;
    }
    button.event {
        display: grid;
        position: relative;
        text-align: start;
        grid-template-columns: minmax(90px, 0.24fr) 1fr auto;
        width: 100%;
        margin-bottom: 10px;
        align-items: center;
        gap: 16px;
        padding: 15px;
    }
    .event:before {
        content: '';
        position: absolute;
        left: -25px;
        width: 10px;
        height: 10px;
        border-radius: 50%;
        background: var(--st-tone);
        box-shadow: 0 0 0 4px var(--st-bg);
    }
    .related {
        justify-content: flex-start;
        text-align: start;
    }
    .record {
        align-self: start;
    }
    .record details summary {
        cursor: pointer;
        color: var(--st-tone);
        font-size: 13px;
        margin-bottom: 8px;
    }
    @media (max-width: 660px) {
        button.event {
            grid-template-columns: 1fr;
            justify-items: start;
            gap: 6px;
        }
        .st-row select {
            max-width: 60vw;
        }
    }
</style>
