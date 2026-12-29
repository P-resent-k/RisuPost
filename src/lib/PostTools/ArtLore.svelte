<script lang="ts">
    import { onDestroy, untrack } from 'svelte'
    import { BookOpenTextIcon, CheckIcon, LoaderCircleIcon, SparklesIcon } from '@lucide/svelte'
    import { DBState } from 'src/ts/stores.svelte'
    import type { Chat, character } from 'src/ts/storage/databaseTypes'
    import type { ScopedCard } from 'src/ts/postTools/artOptions'
    import { appearanceSources, appearanceNotes, appearancePrompt, appearanceTags, readAppearance } from 'src/ts/postTools/artOptions'
    import { askStudio, parseModelJson } from 'src/ts/postTools/model'
    import { beginTool } from 'src/ts/postTools/activity'

    let { char, chat, person = $bindable(), ko }: { char:character, chat:Chat, person:ScopedCard, ko:boolean } = $props()
    const t = (k:string,e:string) => ko ? k : e
    const matched = $derived(appearanceSources(char,chat,person,DBState.db))
    let showAll = $state(false)
    let search = $state('')
    const all = $derived(appearanceNotes(char,chat,DBState.db))
    const pool = $derived(showAll ? all : matched)
    const kinds = $derived({ chat:t('이 채팅','This chat'), character:t('캐릭터','Character'), global:t('공용','Global'), profile:t('프로필','Profile') })
    let selected = $state<number[]>([])
    const notes = $derived(selected.map(i => pool[i]).filter(Boolean))
    const hits = $derived(pool.map((note,i) => ({ note,i })).filter(({note}) =>
        !search.trim() || [note.label,...note.keys].some(k => k.toLowerCase().includes(search.toLowerCase().trim()))))
    const localTags = $derived(appearanceTags(notes))
    let ctrl = $state.raw<AbortController>()
    let error = $state('')
    let result = $state('')
    let limit = $state(12)
    $effect(() => {
        const available = pool
        untrack(() => {
            ctrl?.abort()
            selected = showAll ? [] : available.map((_,i) => i)
            result = search = error = ''
            limit = 12
        })
    })
    onDestroy(() => ctrl?.abort())
    async function generate() {
        if (ctrl || !notes.length || !person.name.trim()) return
        const run = ctrl = new AbortController()
        const release = beginTool('illustration',run.signal)
        error = result = ''
        try {
            const output = await askStudio(char,chat,appearancePrompt(notes,person.name),run.signal,360)
            run.signal.throwIfAborted()
            result = readAppearance(parseModelJson(output))
            if (!result) error = t('자료에서 외형을 찾지 못했습니다. 항목을 다시 골라 주세요.','No visible traits were found. Check the selected notes.')
        } catch {
            if (!run.signal.aborted) error = t('태그를 만들지 못했습니다. 보조 모델 설정과 선택한 자료를 확인하세요.','Could not extract tags. Check the auxiliary model and selected notes.')
        } finally { release(); if (ctrl === run) ctrl = undefined }
    }
</script>

<section class="notes compact-flow">
    <div class="line spread">
        <h4 class="line"><BookOpenTextIcon size={16}/>{t('로어북에서 외형 읽기','Read appearance from lore')}</h4>
        <button class="pick" disabled={!!ctrl || !person.name.trim() || !notes.length} onclick={generate}>
            {#if ctrl}<LoaderCircleIcon size={15} class="animate-spin"/>{:else}<SparklesIcon size={15}/>{/if}
            {t('태그 자동 생성','Generate tags')}
        </button>
    </div>
    <div class="sub">
        {#if !person.name.trim()}{t('먼저 인물의 이름을 입력하세요.', 'Enter the name first.')}
        {:else if !showAll && !matched.length}{t('일치하는 이름이나 별칭이 없습니다. 전체에서 직접 선택할 수 있어요.','No matching names or aliases. You can select other entries.')}
        {:else}{t('선택한 자료만 보조 모델에 보냅니다. 결과를 확인한 후 적용하세요.','Only the selected notes go to the auxiliary model. Review the result before applying it.')}{/if}
    </div>
    <details class="sources" open={showAll || !matched.length}>
        <summary>{t('참고 자료','Sources')} · {notes.length} / 8 {showAll ? '' : t(' · 이름과 별칭으로 자동 선택',' · Matched by name and aliases')}</summary>
        <div class="line">
            <button disabled={!!ctrl} class="link" onclick={() => showAll = !showAll}>{showAll ? t('자동 선택 복원','Match by name') : t('전체 로어북에서 선택','Browse all lore')}</button>
            {#if showAll}<input class="flexible" type="search" aria-label={t('자료 검색','Search notes')} placeholder={t('이름, 키워드','Name or keyword')} bind:value={search}/>{/if}
        </div>
        <div class="pool scroll">
            {#each hits.slice(0,limit) as { note,i }}
                <label>
                    <input type="checkbox" checked={selected.includes(i)} onchange={e => {
                        selected = e.currentTarget.checked ? [...selected, i] : selected.filter(n => n !== i)
                        result = ''
                    }} disabled={!!ctrl || (!selected.includes(i) && selected.length >= 8)}/>
                    <span><strong>{kinds[note.kind]} · {note.label}</strong><span class="sub">{note.text}</span></span>
                </label>
            {/each}
            {#if hits.length > limit}<button class="link" onclick={() => limit += 24}>{t('더 보기','Show more')}</button>{/if}
        </div>
    </details>
    {#if ctrl}<button disabled={ctrl.signal.aborted} onclick={() => ctrl.abort()}>{t('중지','Stop')}</button>
    {:else if localTags && !result}
        <button class="ghost" onclick={() => { result = localTags; error = '' }}>{t('모델 없이 외형 태그 추출','Extract labeled traits locally')}</button>
    {/if}
    {#if error}<p role="alert" class="bad">{error}</p>{/if}
    {#if result}
        <label>{t('추천 태그','Suggested tags')}<textarea rows="2" maxlength="480" bind:value={result}></textarea></label>
        <div class="line">
            <button class="solid" disabled={!result.trim()} onclick={() => { person.description = result.trim(); result = '' }}><CheckIcon size={14}/>{t('외형에 적용','Apply traits')}</button>
            {#if person.description.trim()}
                <button disabled={result.length + person.description.length + 2 > 480} onclick={() => { person.description += ', ' + result; result = '' }}>{t('기존 태그에 추가','Append')}</button>
            {/if}
            <button class="ghost" onclick={() => result = ''}>{t('취소','Cancel')}</button>
        </div>
    {/if}
</section>
<style>
    .notes { background:color-mix(in srgb,var(--accent) 5%,var(--surface)); border:1px solid var(--edge); border-radius:12px; padding:14px }
    .sources summary { cursor:pointer; color:var(--soft); font-size:12px }
    .pool { max-height:222px; display:grid; gap:10px; margin-top:8px }
    .pool label { grid-template-columns:auto minmax(0,1fr); align-items:start; cursor:pointer; gap:9px; padding:6px }
    .pool strong { color:var(--ink); display:block; font-weight:550 }
    .pool .sub { display:block; white-space:normal; user-select:text }
</style>
