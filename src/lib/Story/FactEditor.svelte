<script lang="ts">
    import { onMount, untrack } from 'svelte'
    import type { Passage } from 'src/ts/story/passages'
    import { evidence, lineKey, turnsOf } from 'src/ts/story/evidence'
    import { type Fact, type Row, kinds, kindLabels, certainty, statusLabels } from 'src/ts/story/wiki'
    import { v4 as uuid } from 'uuid'
    let {
        ko,
        lines,
        row,
        start,
        close,
        save
    }: {
        ko: boolean
        lines: Passage[]
        row?: Row
        start: Passage
        close: () => void
        save: (f: Fact) => Promise<void>
    } = $props()
    const t = (a: string, b: string) => (ko ? a : b)
    let item = $state<Fact>(
        untrack(
            () =>
                ({
                    ...(row?.fact ?? {
                        id: uuid(),
                        title: '',
                        summary: '',
                        kind: 'person',
                        status: 'fact',
                        source: null
                    })
                }) as Fact
        )
    )
    let at = $state(untrack(() => start.at))
    let number = $state(untrack(() => start.paragraph))
    let quote = $state(untrack(() => row?.fact.source.quote || start.text.slice(0, 240)))
    let filter = $state('')
    let busy = $state(false)
    let root: HTMLElement
    const choices = $derived(lines.filter((p) => p.text.toLowerCase().includes(filter.trim().toLowerCase())))
    const turns = $derived(turnsOf(choices))
    const paragraphs = $derived(choices.filter((p) => p.at === at))
    const source = $derived(lines.find((p) => p.at === at && p.paragraph === number))
    const valid = $derived(source && evidence(source, quote.trim()))
    const pairing = $derived([item.from, item.to, item.verb].filter((s) => s?.trim()).length)
    function choose(p: Passage) {
        if (!p) return
        at = p.at
        number = p.paragraph
        quote = p.text.slice(0, 240)
    }
    async function submit(e: SubmitEvent) {
        e.preventDefault()
        if (!valid || busy) return
        busy = true
        try {
            const keep = item.source && lineKey(item.source.spot) === lineKey(valid.spot)
            await save({
                ...item,
                title: item.title.trim(),
                summary: item.summary.trim(),
                source: valid,
                manual: true,
                group: keep ? item.group : undefined
            })
        } finally {
            busy = false
        }
    }
    onMount(() => {
        root?.querySelector<HTMLInputElement>('input')?.focus()
    })
</script>

<form class="st-stack st-card" onsubmit={submit} bind:this={root}>
    <div class="st-row">
        <h3>{row ? t('기록 수정', 'Edit entry') : t('원문에서 직접 등록', 'Record a passage')}</h3>
        <button type="button" class="st-push" onclick={close}>{t('닫기', 'Close')}</button>
    </div>
    <div class="columns">
        <div class="st-stack">
            <label
                >{t('문서 이름', 'Title')}<input
                    required
                    maxlength="90"
                    bind:value={item.title}
                    placeholder={t('인물 이름이나 사건', 'Name or event')}
                /></label
            >
            <div class="st-row">
                <label
                    >{t('분류', 'Category')}<select bind:value={item.kind}
                        >{#each kinds as k}<option value={k}>{kindLabels[k][ko ? 0 : 1]}</option>{/each}</select
                    ></label
                >
                <label
                    >{t('성격', 'Evidence')}<select bind:value={item.status}
                        >{#each certainty as k}<option value={k}>{statusLabels[k][ko ? 0 : 1]}</option>{/each}</select
                    ></label
                >
            </div>
            <label
                >{t('요점', 'Summary')}<textarea
                    required
                    maxlength="600"
                    bind:value={item.summary}
                    placeholder={t('무슨 일이 있었나요?', 'What happened?')}
                ></textarea></label
            >
            <div class="st-row">
                <label>{t('누가', 'From')}<input maxlength="72" bind:value={item.from} /></label>
                <label>{t('무엇을', 'Action')}<input maxlength="48" bind:value={item.verb} /></label>
                <label>{t('누구에게', 'To')}<input maxlength="72" bind:value={item.to} /></label>
            </div>
            <div class="st-row">
                <label
                    >{t('이야기 속 시각', 'Story time')}<input
                        maxlength="80"
                        bind:value={item.when}
                        placeholder={t('오늘 자정', 'Midnight')}
                    /></label
                >
                <label
                    >{t('사건 순서', 'Event order')}<input
                        type="number"
                        step="any"
                        bind:value={item.order}
                        placeholder={t('미상', 'Unknown')}
                    /></label
                >
            </div>
            <label>{t('별칭', 'Aliases')}<input maxlength="180" bind:value={item.aliases} /></label>
            <label
                >{t('직접 보고 들은 사람', 'Direct witnesses')}<input
                    maxlength="180"
                    bind:value={item.known}
                    placeholder={t('여러 명은 쉼표로 구분', 'Comma separated')}
                /></label
            >
            <label
                >{t('나만의 메모', 'Private note')}<textarea maxlength="2000" bind:value={item.note}></textarea></label
            >
        </div>
        <div class="st-stack source">
            <h4>{t('근거로 쓸 문단', 'Source paragraph')}</h4>
            <input
                type="search"
                bind:value={filter}
                oninput={(e) => {
                    filter = e.currentTarget.value
                    if (choices.length) choose(choices[0])
                }}
                placeholder={t('읽은 원문에서 찾기', 'Search read text')}
            />
            <div class="st-row">
                <label
                    >{t('메시지', 'Message')}<select
                        value={at}
                        onchange={(e) => choose(choices.find((p) => p.at === +e.currentTarget.value))}
                        >{#each turns as i}<option value={i}>#{i + 1}</option>{/each}</select
                    ></label
                >
                <label
                    >{t('문단', 'Paragraph')}<select
                        value={number}
                        onchange={(e) => choose(paragraphs.find((p) => p.paragraph === +e.currentTarget.value))}
                        >{#each paragraphs as p}<option value={p.paragraph}
                                >¶{p.paragraph}　{p.text.slice(0, 22)}</option
                            >{/each}</select
                    ></label
                >
            </div>
            {#if !choices.length}<small>{t('일치하는 대목이 없어요.', 'No matching text.')}</small>{/if}
            {#if source}
                <p class="st-quote">{source.text}</p>
                {#if row && lineKey(source) !== lineKey(row.p)}
                    <small>{t('이전 근거', 'Previous source')}</small>
                    <p class="st-quote">{row.fact.source.quote}</p>
                {/if}
                <label>{t('정확한 인용', 'Exact quote')}<textarea maxlength="480" bind:value={quote}></textarea></label>
                {#if !valid}<small
                        >{t(
                            '선택한 원문의 일부를 그대로 넣어 주세요.',
                            'Use an exact quote from this paragraph.'
                        )}</small
                    >{/if}
            {/if}
            <small
                >{t(
                    '내가 수정한 내용은 자동 정리로 덮어쓰지 않아요. 원문을 바꾸면 근거를 다시 확인해요.',
                    'Your edits are protected from automatic changes. Sources must still match.'
                )}</small
            >
        </div>
    </div>
    {#if pairing > 0 && pairing !== 3}<small
            >{t(
                '관계도에 표시하려면 인물과 대상, 행동을 모두 입력하세요.',
                'Provide both people and the action to draw an edge.'
            )}</small
        >{/if}
    <button
        class="st-primary"
        disabled={busy || !valid || !item.summary.trim() || !item.title.trim() || !choices.length}
        >{t('이 기록 저장', 'Save entry')}</button
    >
</form>

<style>
    .columns {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 20px;
    }
    label {
        flex: 1;
        min-width: 0;
        display: grid;
        gap: 5px;
    }
    .st-row label {
        min-width: 100px;
    }
    .columns > div {
        min-width: 0;
        gap: 10px;
    }
    .source {
        padding: 14px;
        border-radius: 12px;
        background: var(--st-raise);
        align-self: start;
    }
    .st-quote {
        max-height: 25dvh;
        overflow: auto;
    }
    @media (max-width: 700px) {
        .columns {
            grid-template-columns: 1fr;
        }
        .source {
            grid-row: 1;
        }
    }
</style>
