<script lang="ts">
    import type { Desk } from 'src/ts/story/desk'
    import { sourceIndex, supported, evidence, lineKey } from 'src/ts/story/evidence'
    import { locate } from 'src/ts/story/passages'
    import { checks, inspections, ruleSignature, type Rules, type Inspection } from 'src/ts/story/repair'
    import { stopReview } from 'src/ts/story/repairService'
    import { roomKey } from 'src/ts/story/library.svelte'
    import { CheckIcon, PlusIcon, Trash2Icon, ArrowRightIcon } from '@lucide/svelte'
    import Automatic from './Automatic.svelte'
    let {
        desk,
        rules = $bindable(),
        save,
        dirty
    }: { desk: Desk; rules: Rules; save: () => Promise<boolean>; dirty: boolean } = $props()
    const ko = $derived(desk.ko)
    const t = (a: string, b: string) => (ko ? a : b)
    const index = $derived(sourceIndex(desk.lines, desk.end))
    const source = $derived(desk.lines[locate(desk.lines, desk.page.spot)])
    const invite = $derived(
        source && source.at <= desk.end && desk.page.selection ? evidence(source, desk.page.selection) : null
    )
    let chosen = $state('')
    let search = $state('')
    const options = $derived(
        desk.lines
            .filter((p) => p.at <= desk.end && p.text.toLowerCase().includes(search.trim().toLowerCase()))
            .slice(-120)
    )
    const pick = $derived(options.find((p) => lineKey(p) === chosen) ?? options.at(-1))
    function toggle(type: Inspection) {
        rules.types = rules.types.includes(type) ? rules.types.filter((c) => c !== type) : [...rules.types, type]
    }
    const valid = $derived(
        rules.types.length > 0 &&
            !rules.spellings.some((s) => !s.before.trim() || !s.after.trim() || s.before === s.after)
    )
</script>

<Automatic
    {desk}
    worker="repair"
    rules={ruleSignature(rules)}
    before={save}
    stop={() => stopReview(roomKey(desk.char.chaId, desk.chat.id))}
    locked={!valid}
/>
<section class="st-stack st-card">
    <h3>{t('어떤 실수를 찾을까요?', 'What should be checked?')}</h3>
    <div class="st-row">
        {#each checks as type}
            <button aria-pressed={rules.types.includes(type)} onclick={() => toggle(type)}>
                {#if rules.types.includes(type)}<CheckIcon size={14} />{/if}{inspections[type][ko ? 0 : 1]}
            </button>
        {/each}
    </div>
    <label
        ><input type="checkbox" bind:checked={rules.candidateOnly} />{t(
            '자동 검사는 오류 후보가 있는 문단만',
            'Only send likely errors for automatic checks'
        )}</label
    >
    {#if rules.candidateOnly}
        <small
            >{t(
                '켜 둔 항목 중 등록한 오표기, 연속 반복, 잘못된 선택지 번호를 기기에서 찾아요. 후보가 없으면 보조 모델을 부르지 않아요. 직접 검사는 선택한 범위를 모두 확인해요.',
                'Look for listed misspellings, repeats and numbered choices locally. No matches means no automatic request. Manual review still checks the chosen range.'
            )}</small
        >
    {/if}
    <label for="story-review-guidelines">{t('이 채팅에서 지킬 기준', 'Rules for this chat')}</label>
    <textarea
        id="story-review-guidelines"
        maxlength="800"
        aria-label={t('기준', 'Guidelines')}
        bind:value={rules.notes}
        placeholder={t(
            '예) 내가 직접 말하기 전에는 내 대사나 중요한 결정을 확정하지 않기',
            'e.g. Never decide my words or actions for me.'
        )}
    ></textarea>
    <label
        >{t('앞에서 다 읽은 대화 포함', 'Include preceding read messages')}
        <select bind:value={rules.context}
            >{#each [0, 1, 2, 4, 8] as n}<option value={n}
                    >{n ? n + t('개까지', ' at most') : t('사용 안 함', 'None')}</option
                >{/each}</select
        >
    </label>
    <h4>{t('고정 표기', 'Spelling rules')}</h4>
    {#each rules.spellings as pair, i}
        <div class="st-row">
            <input
                class="st-fill"
                maxlength="40"
                aria-label={t('틀린 표기', 'Incorrect')}
                bind:value={pair.before}
                placeholder={t('틀린 표기', 'Incorrect')}
            /><ArrowRightIcon size={15} />
            <input
                class="st-fill"
                maxlength="40"
                aria-label={t('사용할 표기', 'Correct')}
                bind:value={pair.after}
                placeholder={t('사용할 표기', 'Correct')}
            />
            <label><input type="checkbox" bind:checked={pair.allow} />{t('자동 허용', 'Allow auto')}</label>
            <button class="st-icon" aria-label={t('삭제', 'Remove')} onclick={() => rules.spellings.splice(i, 1)}
                ><Trash2Icon size={15} /></button
            >
        </div>
    {/each}
    <div>
        <button
            disabled={rules.spellings.length >= 12}
            onclick={() => {
                rules.spellings.push({ before: '', after: '', allow: false })
                if (!rules.types.includes('name')) toggle('name')
            }}><PlusIcon size={14} />{t('표기 추가', 'Add spelling')}</button
        >
    </div>
    <label
        ><input disabled={!rules.types.includes('repeat')} type="checkbox" bind:checked={rules.repeat} />{t(
            '지문에 똑같이 두 번 이어진 문장 자동 정리 허용',
            'Allow automatic removal of exact adjacent duplicate sentences in narration'
        )}</label
    >
    <label
        ><input disabled={!rules.types.includes('choices')} type="checkbox" bind:checked={rules.renumber} />{t(
            '선택지 끝 목록에서 잘못된 번호 하나만 자동 수정 허용',
            'Allow correcting one wrong number in a final choices list'
        )}</label
    >
    {#if rules.renumber && rules.types.includes('choices')}
        <small
            >{t(
                '‘선택지’ 아래의 일반 목록에서 1, 1, 3을 1, 2, 3으로 고쳐요. 문장과 순서는 유지하고 분기 명령이나 변수는 건드리지 않아요.',
                'Only an explicit plain list such as 1, 1, 3. Preserve option text and order. Skip scripts and branches.'
            )}</small
        >
    {/if}
    <small
        >{t(
            '자동 허용 항목도 자동 교정 모드에서만 바꿔요. 사칭, 말투, 설정과 대사의 교정은 직접 확인해야 해요.',
            'Only auto-correct mode can change permitted text. User actions, voice, facts and dialogue require review.'
        )}</small
    >
</section>
<section class="st-card st-stack">
    <h3>{t('대조할 근거', 'Evidence')} · {rules.evidence.length} / 3</h3>
    {#each rules.evidence as ref, i}
        {@const p = supported(ref, index)}
        <div class="st-row">
            <div class="st-fill st-quote">
                {p
                    ? '#' + (p.at + 1) + ' · ' + ref.quote
                    : t('확인할 수 없는 근거 · 전송 안 함', 'Unavailable · excluded')}
            </div>
            <button class="st-icon" aria-label={t('삭제', 'Remove')} onclick={() => rules.evidence.splice(i, 1)}
                ><Trash2Icon size={17} /></button
            >
        </div>
    {/each}
    {#if invite && !rules.evidence.some((e) => e.quote === invite.quote)}
        <div class="st-note">
            <p>{invite.quote}</p>
            <button disabled={rules.evidence.length >= 3} onclick={() => rules.evidence.push(invite)}
                >{t('위키 원문을 기준에 추가', 'Add wiki source')}</button
            >
        </div>
    {/if}
    {#if options.length || search}
        <input type="search" bind:value={search} placeholder={t('읽은 원문 찾기', 'Find read text')} />
        <select
            aria-label={t('근거 문단', 'Source paragraph')}
            value={pick ? lineKey(pick) : ''}
            onchange={(e) => (chosen = e.currentTarget.value)}
        >
            {#each options as p}<option value={lineKey(p)}>#{p.at + 1} · ¶{p.paragraph} · {p.text.slice(0, 55)}</option
                >{/each}
        </select>
        {#if pick}
            <p class="st-quote">{pick.text.slice(0, 420)}</p>
            <button
                disabled={rules.evidence.length >= 3 || rules.evidence.some((e) => lineKey(e.spot) === lineKey(pick))}
                onclick={() => rules.evidence.push(evidence(pick, pick.text.slice(0, 420)))}
                >{t('선택한 발췌 추가', 'Add excerpt')}</button
            >
        {/if}
    {:else}<small
            >{t(
                '다 읽은 대목 중 검사 대상 앞에 있는 근거만 사용해요.',
                'Only verified read text preceding the target can be used.'
            )}</small
        >{/if}
</section>
<button disabled={!dirty || !valid} class="st-primary" onclick={save}
    >{dirty ? t('이 채팅에 기준 저장', 'Save for this chat') : t('저장됨', 'Saved')}</button
>
