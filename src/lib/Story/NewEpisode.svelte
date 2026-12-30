<script lang="ts">
    import { untrack } from 'svelte'
    import { CheckIcon, ArrowRightIcon, ArrowDownIcon, ArrowLeftIcon } from '@lucide/svelte'
    import { DBState } from 'src/ts/stores.svelte'
    import type { Desk } from 'src/ts/story/desk'
    import { lineKey } from 'src/ts/story/evidence'
    import { settingLook, scopedCards, effectiveCards } from 'src/ts/postTools/artOptions'
    import { maxCast } from 'src/ts/postTools/artCast'
    import { type Episode, type Shot, type Format, angles, composeEpisode } from 'src/ts/story/edition'
    let { desk, create, count }: { desk: Desk; create: (episode: Episode) => void; count: number } = $props()
    const ko = $derived(desk.ko)
    const t = (a: string, b: string) => (ko ? a : b)
    const max = $derived(desk.lines.at(-1)?.at + 1 || 1)
    const initial = untrack(() => desk.page.at ?? (desk.end < 0 ? max - 1 : desk.end))
    let start = $state(untrack(() => (desk.page.at == null ? Math.max(1, initial - 2) : initial + 1)))
    let end = $state(initial + 1)
    let title = $state(untrack(() => desk.chat.name + ' · ' + String(count + 1).padStart(2, '0')))
    let format = $state<Format>('webtoon')
    let shot = $state<Shot>('auto')
    let quotes = $state(true),
        auto = $state(true),
        low = $state(2),
        high = $state(4)
    let filter = $state(''),
        limit = $state(60)
    let initialPara = $state(untrack(() => desk.page.paragraph))
    let omitted = $state<string[]>([])
    const scope = $derived(
        desk.lines.filter((p) => p.at >= start - 1 && p.at < end && (!initialPara || p.paragraph === initialPara))
    )
    const selected = $derived(scope.filter((p) => !omitted.includes(lineKey(p))))
    const matches = $derived(scope.filter((p) => !filter || p.text.toLowerCase().includes(filter.toLowerCase())))
    const valid = $derived(
        selected.length > 0 &&
            selected.length <= 600 &&
            start >= 1 &&
            end <= max &&
            title.trim() &&
            (auto || low <= high)
    )
    function change() {
        initialPara = undefined
        omitted = []
        limit = 60
    }
    function submit() {
        if (!valid) return
        const look = settingLook(desk.chat.postArt?.look)
        const cast = effectiveCards(scopedCards(DBState.db, desk.char, desk.chat), undefined, maxCast)
        create(
            composeEpisode(title.trim(), format, selected, look, cast, auto ? 1 : low, auto ? 4 : high, shot, quotes)
        )
    }
</script>

<div class="st-stack">
    <div class="st-row">
        <h3>{t('새 회차', 'New episode')}</h3>
        <input class="st-fill" maxlength="100" aria-label={t('회차 제목', 'Title')} bind:value={title} />
    </div>
    <div class="columns">
        <section class="st-stack st-card">
            <div class="st-row">
                <h3>01　{t('대화 고르기', 'Pick source text')}</h3>
                <small class="st-push">{selected.length}{t('문단', ' paragraphs')}</small>
            </div>
            <div class="st-row">
                <label>#{' '}<input type="number" min="1" {max} bind:value={start} oninput={change} /></label>
                <label>– <input type="number" min={start} {max} bind:value={end} oninput={change} /></label>
                {#if desk.end >= 0}<button
                        onclick={() => {
                            change()
                            end = desk.end + 1
                            start = Math.min(start, end)
                        }}>{t('읽은 곳까지', 'To read mark')}</button
                    >{/if}
                {#if initialPara}<button onclick={change}>{t('문단 제한 풀기', 'All paragraphs')}</button>{/if}
            </div>
            <input type="search" placeholder={t('원문에서 찾기', 'Search source text')} bind:value={filter} />
            <div class="range">
                {#each matches.slice(0, limit) as p}
                    {@const key = lineKey(p)}
                    <label
                        ><input
                            type="checkbox"
                            checked={!omitted.includes(key)}
                            onchange={(e) =>
                                (omitted = e.currentTarget.checked
                                    ? omitted.filter((id) => id !== key)
                                    : [...omitted, key])}
                        />
                        <span
                            ><small>#{p.at + 1} · ¶{p.paragraph}　{p.speaker}</small>{p.text.slice(0, 220)}{p.text
                                .length > 220
                                ? '…'
                                : ''}</span
                        ></label
                    >
                {/each}
                {#if matches.length > limit}<button onclick={() => (limit += 60)}>{t('더 보기', 'More')}</button>{/if}
            </div>
            <div class="st-row">
                <button onclick={() => (omitted = [])}>{t('모두 선택', 'Select all')}</button>
                <button onclick={() => (omitted = scope.map(lineKey))}>{t('모두 해제', 'Deselect all')}</button>
            </div>
            <small
                >{t(
                    '체크한 문단을 원문 순서로 넣어요. 숨긴 글과 작성 중인 답변은 제외해요.',
                    'Checked paragraphs stay in source order. Hidden and unfinished replies are excluded.'
                )}</small
            >
        </section>
        <section class="st-stack st-card">
            <h3>02　{t('읽는 방식', 'Reading format')}</h3>
            <div class="choices">
                <button aria-pressed={format === 'webtoon'} onclick={() => (format = 'webtoon')}>
                    <div class="strip"><span></span><span></span><span></span></div>
                    <strong>{t('세로 웹툰', 'Webtoon')}</strong>
                    <small><ArrowDownIcon size={13} />{t('아래로 스크롤', 'Scroll down')}</small>
                </button>
                <button aria-pressed={format === 'manga'} onclick={() => (format = 'manga')}>
                    <div class="page"><span>2</span><span>1</span><span>3</span></div>
                    <strong>{t('일본식 망가', 'Manga')}</strong>
                    <small><ArrowLeftIcon size={13} />{t('오른쪽 위부터', 'Top right first')}</small>
                </button>
            </div>
            <div class="st-row">
                <strong>{t('묶음당 컷 수', 'Group size')}</strong>
                <button aria-pressed={auto} onclick={() => (auto = true)}>{t('자동', 'Auto')}</button>
                <button aria-pressed={!auto} onclick={() => (auto = false)}>{t('범위 지정', 'Range')}</button>
            </div>
            {#if !auto}
                <div class="st-row">
                    <label
                        >{t('최소', 'Min')}<select bind:value={low}
                            >{#each Array(6) as _, i}<option value={i + 1}>{i + 1}</option>{/each}</select
                        ></label
                    >
                    <label
                        >{t('최대', 'Max')}<select bind:value={high}
                            >{#each Array(6) as _, i}<option value={i + 1}>{i + 1}</option>{/each}</select
                        ></label
                    >
                    {#if high < low}<small>{t('최솟값을 확인하세요.', 'Check the minimum.')}</small>{/if}
                </div>
            {/if}
            <label
                >{t('컷 연출', 'Camera')}<select bind:value={shot}
                    >{#each Object.entries(angles) as [id, name]}<option value={id}>{name[ko ? 0 : 1]}</option
                        >{/each}</select
                ></label
            >
            <label
                ><input type="checkbox" bind:checked={quotes} />{t(
                    '원문 대사와 지문으로 시작',
                    'Start with original dialogue and narration'
                )}</label
            >
            <small
                >{t(
                    '문단마다 한 컷으로 시작해요. 다음 화면에서 합치거나 나눌 수 있어요. 보조 모델과 V5는 따로 요청할 때만 사용해요.',
                    'Start with one panel per paragraph, then split or combine. Requests to your submodel and V5 are separate.'
                )}</small
            >
            {#if selected.length > 600}<p class="st-warning">
                    {t(
                        '한 회차에 최대 600문단까지 고를 수 있어요. 구간을 줄여 주세요.',
                        'Choose a shorter range, up to 600 paragraphs per episode.'
                    )}
                </p>{/if}
            <button class="st-primary" disabled={!valid} onclick={submit}
                >{t('기기에서 콘티 만들기', 'Build storyboard locally')} <ArrowRightIcon size={17} /></button
            >
        </section>
    </div>
</div>

<style>
    .columns,
    .choices {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 12px;
    }
    .choices button {
        flex-direction: column;
        padding: 14px 4px;
    }
    .choices small {
        display: flex;
        align-items: center;
        gap: 4px;
        text-align: center;
    }
    .strip,
    .page {
        width: 86px;
        height: 108px;
        display: grid;
        padding: 5px;
        background: #fff;
        box-shadow: 0 4px 12px #0002;
    }
    .strip {
        grid-template-rows: 1.15fr 1.7fr 0.9fr;
        gap: 8px;
    }
    .strip span {
        background: linear-gradient(140deg, #1b3650, #5c8aac 48%, #dfd6bd);
    }
    .strip span:nth-child(2) {
        margin-inline: 11px;
        background: linear-gradient(37deg, #402b44, #d89686);
    }
    .page {
        grid-template-columns: 1fr 1fr;
        gap: 4px;
        grid-template-rows: 1fr 1.5fr;
    }
    .page span {
        background: repeating-linear-gradient(-45deg, #dadada, #dadada 2px, #fff 3px, #fff 5px);
        color: black;
        border: 2px solid black;
        display: grid;
        place-content: center;
    }
    .page span:last-child {
        grid-column: span 2;
        background: #303031;
        color: white;
    }
    .columns > section {
        min-width: 0;
    }
    .range {
        overflow-y: auto;
        max-height: 37dvh;
        min-height: 80px;
    }
    .range label {
        display: flex;
        align-items: start;
        gap: 10px;
        border-bottom: 1px solid var(--st-line);
        padding: 11px 4px;
        cursor: pointer;
    }
    .range small {
        display: block;
        margin-bottom: 5px;
    }
    input[type='number'] {
        width: 6rem;
    }
    @media (max-width: 740px) {
        .columns {
            grid-template-columns: 1fr;
        }
        .range {
            max-height: 28dvh;
        }
    }
</style>
