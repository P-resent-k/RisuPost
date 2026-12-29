<script lang="ts">
    import { BookOpenIcon, ImageIcon, RectangleHorizontalIcon, RectangleVerticalIcon, ScanIcon, SquareIcon } from '@lucide/svelte'
    import { sequences } from 'src/ts/postTools/storyboard'
    import { panelGrid } from 'src/ts/postTools/comic'
    import { comicLayout, maxPanels, panelLabel, panelRange, readingOrder } from 'src/ts/postTools/panelOptions'
    import type { IllustrationLook } from 'src/ts/postTools/illustrations'
    import type { ArtOptions } from 'src/ts/postTools/artOptions'

    let { ko, options = $bindable(), look = $bindable(), shape }: {
        ko:boolean, options:ArtOptions, look:IllustrationLook, shape:boolean
    } = $props()
    const t = (a:string,b:string) => ko ? a : b
    const layouts = $derived([
        ['auto',t('자동','Auto')], ['page',t('페이지','Page')], ['vertical',t('세로 스크롤','Vertical')], ['strip',t('가로 한 줄','Strip')],
    ] as const)
    const sizes = $derived([
        { key:undefined, label:t('기본','Default'), icon:ScanIcon },
        { key:'landscape', label:t('가로','Wide'), icon:RectangleHorizontalIcon },
        { key:'portrait', label:t('세로','Tall'), icon:RectangleVerticalIcon },
        { key:'square', label:t('정방형','Square'), icon:SquareIcon },
    ] as const)
    const comic = $derived(options.output === 'comic')
    const counts = Array.from({ length:maxPanels }, (_,i) => i + 1)
    const autoCount = $derived(options.panels === 'auto')
    const range = $derived(panelRange(options.panels))
    let custom = $state({ min:2, max:4 })
    const previewCount = $derived(Math.max(range.min,Math.min(3,range.max)))
    const grid = $derived(panelGrid({
        layout: comicLayout(options.layout, previewCount, look.orientation),
        reading: readingOrder(options.reading,''), frames:{ length:previewCount },
    }))
    function setBound(side: 'min'|'max', event: Event) {
        const n = Number((event.currentTarget as HTMLSelectElement).value)
        options.panels = side === 'min' ? { min:n, max:Math.max(n,range.max) } : { min:Math.min(n,range.min), max:n }
    }
    function countMode(auto: boolean) {
        if (auto === autoCount) return
        if (auto) {
            custom = { ...range }
            options.panels = 'auto'
        } else options.panels = { ...custom }
    }
</script>

<div class="vflow output">
    <div class="compact-flow">
        <h4>{t('출력 방식','Output')}</h4>
        <div class="choice type">
            <button aria-pressed={!comic} onclick={() => options.output = 'image'}><ImageIcon size={16}/>{t('삽화','Illustration')}</button>
            <button aria-pressed={comic} onclick={() => options.output = 'comic'}><BookOpenIcon size={16}/>{t('만화','Comic')}</button>
        </div>
    </div>
    {#if comic}
        <div class="compact-flow">
            <div class="line spread">
                <h4>{t('컷 수','Panels')}</h4>
                <span class="range-count" aria-live="polite">{panelLabel(options.panels)}{t('컷',range.max === 1 ? ' panel' : ' panels')}</span>
            </div>
            <div class="choice" role="group" aria-label={t('컷 수','Panels')}>
                <button aria-pressed={autoCount} onclick={() => countMode(true)}>{t('자동','Auto')}</button>
                <button aria-pressed={!autoCount} onclick={() => countMode(false)}>{t('범위 지정','Set range')}</button>
            </div>
            {#if !autoCount}
                <div class="pair">
                    <label>{t('최소 컷 수','Min panels')}
                        <select value={range.min} onchange={e => setBound('min',e)}>
                            {#each counts as n}<option value={n}>{n}{t('컷','')}</option>{/each}
                        </select>
                    </label>
                    <label>{t('최대 컷 수','Max panels')}
                        <select value={range.max} onchange={e => setBound('max',e)}>
                            {#each counts as n}<option value={n}>{n}{t('컷','')}</option>{/each}
                        </select>
                    </label>
                </div>
                <p class="sub">{t('이 범위에서 장면에 맞춰 정합니다. 두 값을 같게 두면 고정됩니다.', 'Choose within this range to fit the scene. Set both limits equal for a fixed count.')}</p>
            {:else}
                <p class="sub">{t('대사와 장면 전환에 맞춰 컷 수를 정합니다.', 'Fit the panel count to the dialogue and scene changes.')}</p>
            {/if}
        </div>
        <div class="board">
            <div class="order">
                <svg viewBox={'0 0 ' + grid.width + ' ' + grid.height} role="img" aria-label={t('만화 읽는 순서','Panel order')}>
                    {#each grid.boxes as b,i}
                        <rect x={b.x+10} y={b.y+10} width={b.width-20} height={b.height-20} rx="24" fill={i ? 'var(--art-paper)' : 'var(--tint)'} stroke="var(--accent-ink)" stroke-width="13"/>
                        <text x={b.x+b.width/2} y={b.y+b.height/2} text-anchor="middle" dominant-baseline="central" font-size="265" fill="var(--accent-ink)">{i+1}</text>
                    {/each}
                </svg>
                {#if range.min !== range.max}<small class="sub">{ko ? previewCount + '컷 예시' : 'Sample · ' + previewCount}</small>{/if}
            </div>
            <div class="compact-flow">
                <label>{t('컷 배치','Layout')}
                    <select bind:value={options.layout}>{#each layouts as l}<option value={l[0]}>{l[1]}</option>{/each}</select>
                </label>
                <label>{t('읽는 방향','Read from')}
                    <select bind:value={options.reading}><option value="auto">{t('자동','Auto')}</option><option value="ltr">{t('왼쪽부터','Left')}</option><option value="rtl">{t('오른쪽부터','Right')}</option></select>
                </label>
            </div>
        </div>
        <label>{t('컷 연출','Shot sequence')}
            <select bind:value={options.sequence}>{#each sequences as seq}<option value={seq[0]}>{seq[ko ? 1 : 2]}</option>{/each}</select>
        </label>
        <div class="compact-flow">
            <label class="toggle"><input type="checkbox" bind:checked={options.bubbles}/>{t('원문 대사로 말풍선 넣기','Add balloons from quoted dialogue')}</label>
            <p class="sub">{t('대사는 보관함에서 고칠 수 있습니다. 컷마다 이미지를 한 번씩 요청합니다.', 'Edit dialogue later in the gallery. Each panel uses one image request.')}</p>
        </div>
    {:else}
        <div class="compact-flow">
            <h4>{t('메시지당 시안 수','Variations per message')}</h4>
            <div class="choice">
                {#each [1,2,3,4] as n}<button aria-pressed={options.variants === n} onclick={() => options.variants = n}>{n}{t('장','')}</button>{/each}
            </div>
            {#if options.variants > 1}<p class="sub">{t('첫 그림만 대화에 붙이고 모두 보관함에 저장합니다.','The first appears in chat. All are saved to the gallery.')}</p>{/if}
        </div>
    {/if}
    {#if shape}
        <div class="compact-flow">
            <h4>{comic ? t('각 컷의 방향','Panel orientation') : t('그림 방향','Image orientation')}</h4>
            <div class="choice sizes">
                {#each sizes as size}
                    <button aria-pressed={look.orientation === size.key} onclick={() => look.orientation = size.key}><size.icon size={16}/>{comic && !size.key ? t('자동','Auto') : size.label}</button>
                {/each}
            </div>
        </div>
    {/if}
</div>
<style>
    .output .type button { flex:1 1 auto; font-size:13px; padding:10px 4px; white-space:nowrap; gap:5px }
    .output .sizes button { flex-direction:column; padding:8px 3px }
    .board { display:grid; grid-template-columns:minmax(72px,40%) minmax(0,1fr); gap:14px; align-items:center }
    .range-count { font-size:13px; font-weight:600; font-variant-numeric:tabular-nums; color:var(--accent-ink) }
    .order { display:grid; gap:4px; text-align:center; background:var(--base); border-radius:10px; padding:8px }
    .order .sub { font-size:11px }
    .board svg { width:100%; height:104px }
    .board .compact-flow { gap:7px }
</style>
