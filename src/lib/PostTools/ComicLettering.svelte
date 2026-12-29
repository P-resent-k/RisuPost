<script lang="ts">
    import { untrack } from 'svelte'
    import { ArrowLeftIcon, CopyPlusIcon, LoaderCircleIcon } from '@lucide/svelte'
    import { getInlayAssetBlob } from 'src/ts/process/files/inlays'
    import { bubbleKinds, bubbleSpots, comicPage, renderComic, type ComicPage } from 'src/ts/postTools/comic'

    let { ko, initial, locked, cancel, save }: {
        ko: boolean, initial: ComicPage, locked: boolean, cancel: () => void,
        save: (page: ComicPage, image: Awaited<ReturnType<typeof renderComic>>) => void,
    } = $props()
    const t = (a: string, b: string) => ko ? a : b
    let draft = $state(untrack(() => comicPage(initial)))
    let url = $state('')
    let result = $state.raw<Awaited<ReturnType<typeof renderComic>>>()
    let failed = $state(false)
    let panel = $state(0)
    const current = $derived(draft.frames[panel])
    const kinds = $derived([t('말풍선','Speech'),t('생각','Thought'),t('해설','Caption'),t('없음','None')])
    const spots = $derived([t('왼쪽 위','Top left'),t('오른쪽 위','Top right'),t('왼쪽 아래','Bottom left'),t('오른쪽 아래','Bottom right')])

    $effect(() => {
        const copy = comicPage(draft)
        const ctrl = new AbortController()
        result = undefined
        failed = false
        let preview: string
        const timer = setTimeout(async () => {
            try {
                const image = await renderComic(copy, getInlayAssetBlob, ctrl.signal)
                if (ctrl.signal.aborted) return
                result = image
                url = preview = URL.createObjectURL(image.data)
            } catch { if (!ctrl.signal.aborted) failed = true }
        }, 220)
        return () => {
            clearTimeout(timer)
            ctrl.abort()
            if (preview) URL.revokeObjectURL(preview)
        }
    })
</script>

<div class="layout scroll">
    <div class="preview">
        {#if url}<img src={url} alt={t('수정한 만화 미리보기','Comic preview')}/>{/if}
        {#if !result && !failed}<LoaderCircleIcon size={24} class="animate-spin"/>{/if}
    </div>
    <div class="form scroll">
        <button class="ghost" disabled={locked} onclick={cancel}><ArrowLeftIcon size={15}/>{t('돌아가기','Back')}</button>
        <h3>{t('만화 편집','Edit comic')}</h3>
        <p class="sub">{t('저장된 컷으로 조판합니다. 새 그림 요청이나 추가 비용은 없습니다.','Reuses the original panels locally. No new image requests or charges.')}</p>
        <fieldset class="vflow" disabled={locked}>
            <div class="pair">
                <label>{t('배치','Layout')}
                    <select bind:value={draft.layout}>
                        <option value="page">{t('한 페이지','Page')}</option><option value="vertical">{t('세로 스크롤','Vertical')}</option><option value="strip">{t('가로 한 줄','Strip')}</option>
                    </select>
                </label>
                <label>{t('읽는 방향','Read from')}
                    <select bind:value={draft.reading}><option value="ltr">{t('왼쪽부터','Left')}</option><option value="rtl">{t('오른쪽부터','Right')}</option></select>
                </label>
            </div>
            <div class="choice">
                {#each draft.frames as frame, index}
                    <button aria-pressed={panel === index} onclick={() => panel = index}>{index + 1}{t('컷','')}</button>
                {/each}
            </div>
            <div class="pair">
                <label>{t('말풍선 모양','Balloon')}
                    <select bind:value={current.kind}>{#each bubbleKinds as kind,i}<option value={kind}>{kinds[i]}</option>{/each}</select>
                </label>
                <label>{t('위치','Position')}
                    <select disabled={current.kind === 'none'} bind:value={current.spot}>{#each bubbleSpots as spot,i}<option value={spot}>{spots[i]}</option>{/each}</select>
                </label>
            </div>
            <label>{t('대사','Dialogue')}
                <textarea rows="4" bind:value={current.text} maxlength="120" disabled={current.kind === 'none'} placeholder={t('비워 두면 표시하지 않습니다.','Leave blank for silence.')}></textarea>
            </label>
            <p class="sub">{current.text.length} / 120</p>
            {#if failed}<div role="alert" class="bad">{t('원본 컷을 찾을 수 없습니다.','Could not load the original panels.')}</div>{/if}
            <button class="solid" disabled={!result} onclick={() => save(comicPage(draft),result)}><CopyPlusIcon size={16}/>{t('사본 저장','Save a copy')}</button>
        </fieldset>
    </div>
</div>
<style>
    .layout { flex:1; display:grid; grid-template-columns:minmax(0,1fr) minmax(320px,35%); grid-template-rows:minmax(0,1fr) }
    .preview { min-height:0; background:var(--base); padding:16px; position:relative; display:grid; place-items:center; grid-template: minmax(0,1fr) / minmax(0,1fr) }
    .preview img { width:100%; height:100%; object-fit:contain }
    .preview :global(svg) { position:absolute; color:var(--accent-ink) }
    .form { padding:20px; border-left:1px solid var(--edge) }
    .form h3 { margin:14px 0 6px }
    fieldset { margin-top:20px }
    @media (max-width:780px) {
        .layout { display:block }
        .preview { height:42dvh }
        .form.scroll { overflow:visible; padding:16px }
    }
</style>
