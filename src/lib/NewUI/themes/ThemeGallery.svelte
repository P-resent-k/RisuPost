<script lang="ts">
    import { tick } from 'svelte'
    import { ArrowLeftIcon, ChevronLeftIcon, ChevronRightIcon, ZoomInIcon, ZoomOutIcon } from '@lucide/svelte'
    import { language } from 'src/lang'
    import ShDialog from 'src/lib/UI/GUI/ShDialog.svelte'
    import { DBState } from 'src/ts/stores.svelte'
    import { saveCurrentThemePreset, changeToThemePreset } from 'src/ts/storage/presets'
    import { designs, type ThemeDesign } from './catalog'
    import { galleryIndex, galleryName, previewName, themeFields, variants, type ThemeVariant } from './preset'

    const files = import.meta.glob<string>(['./*.css', './art/*.svg'], { eager: true, query: '?raw', import: 'default' })
    const previews = import.meta.glob<string>('./preview/*.jpg', { eager: true, query: '?url', import: 'default' })
    const panels = import.meta.glob<string>('./panels/*.jpg', { eager: true, query: '?url', import: 'default' })

    let { open = $bindable(), onapply }: { open: boolean, onapply: () => void } = $props()
    const locale = $derived(DBState.db.language === 'ko' ? 'ko' : 'en')
    let index = $state(-1)
    let variant = $state<ThemeVariant>('themed')
    const selected = $derived(designs[index])
    let grid = $state<HTMLDivElement>()
    let back = $state<HTMLButtonElement>()
    let viewport = $state<HTMLDivElement>()
    let enlarged = $state(false)
    let showPanel = $state(false)
    const zoomLabel = $derived(enlarged ? language.newUi.themePreviewFit : language.newUi.themePreviewZoom)

    function resetZoom() {
        enlarged = false
        viewport?.scrollTo(0, 0)
    }

    function changeVariant(next: ThemeVariant) {
        variant = next
        showPanel = false
        resetZoom()
    }

    function picture(design: ThemeDesign, phone = false) {
        if (showPanel && variant === 'themed') {
            const desktop = design.id === 'discord' ? 'members' : 'home'
            const drawer = design.id === 'discord' ? 'channels' : 'nav'
            if (!phone && panels[`./panels/${design.id}-${desktop}.jpg`]) return panels[`./panels/${design.id}-${desktop}.jpg`]
            return panels[`./panels/${design.id}-${drawer}.jpg`]
        }
        return previews['./preview/' + previewName(design.id, variant, phone)]
    }

    async function choose(next: number) {
        const previous = index
        index = next
        showPanel = false
        resetZoom()
        await tick()
        if (index < 0) grid?.querySelectorAll('button')[previous]?.focus()
        else if (previous < 0) back?.focus()
    }

    function step(delta: number) {
        index = (index + delta + designs.length) % designs.length
        showPanel = false
        resetZoom()
    }

    function browseKey(event: KeyboardEvent) {
        if (event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
        event.preventDefault()
        step(event.key === 'ArrowLeft' ? -1 : 1)
    }

    function apply(design: ThemeDesign) {
        const fields = themeFields(design, files, locale, variant)
        saveCurrentThemePreset()
        const db = DBState.db
        const presets = db.themePresets
        let target = galleryIndex(presets, fields)
        if (target < 0) {
            const copy = safeStructuredClone(presets[db.themePresetsId])
            target = presets.length
            presets.push({ ...copy, ...fields, name: galleryName(presets, fields.name) })
        }
        changeToThemePreset(target, false)
        onapply()
    }
</script>

<ShDialog bind:open size="xl" tier="alert" closeOnEscape contentClass="rounded-2xl max-h-[94dvh]">
    {#snippet title()}{language.newUi.themeGallery}{/snippet}
    {#snippet description()}{language.newUi.themeGalleryHint}{/snippet}
    <div class="variants" role="group" aria-label={language.newUi.navigationLayout}>
        {#each variants as option}
            <button type="button" data-theme-variant={option} aria-pressed={variant === option}
                onclick={() => changeVariant(option)}>
                {option === 'standard' ? language.newUi.originalLayout : language.newUi.themedLayout}
            </button>
        {/each}
    </div>
    {#if selected}
        <div class="preview" role="group" aria-label={selected[locale].name} data-theme-preview={selected.id}>
            <div class="toolbar">
                <button type="button" class="browse" aria-label={language.newUi.themeGrid} bind:this={back} onkeydown={browseKey} onclick={() => choose(-1)}>
                    <ArrowLeftIcon size={17}/><span class="back-label">{language.newUi.themeGrid}</span>
                </button>
                {#if variant === 'themed'}
                    <button type="button" class="browse panel-link" data-theme-panel onkeydown={browseKey}
                        onclick={() => { showPanel = !showPanel; resetZoom() }}>
                        {#if showPanel}{language.newUi.themeChat}
                        {:else}
                            <span class="panel-desktop">{selected.id === 'discord' ? language.newUi.participants :
                                selected.id === 'gpt' || selected.id === 'gemini' ? language.newUi.home : language.newUi.themeDrawer}</span>
                            <span class="panel-phone">{language.newUi.themeDrawer}</span>
                        {/if}
                    </button>
                {/if}
                <span class="counter">{index + 1} / {designs.length}</span>
                <button type="button" class="browse" aria-label={language.newUi.previousTheme} onkeydown={browseKey} onclick={() => step(-1)}><ChevronLeftIcon size={19}/></button>
                <button type="button" class="browse" aria-label={language.newUi.nextTheme} onkeydown={browseKey} onclick={() => step(1)}><ChevronRightIcon size={19}/></button>
            </div>
            <div class="screen" bind:this={viewport}>
                <button type="button" class="zoom" class:enlarged aria-label={zoomLabel} title={zoomLabel}
                    onkeydown={browseKey} onclick={() => enlarged = !enlarged}>
                    <picture>
                        <source media="(max-width: 540px)" srcset={picture(selected, true)} />
                        <img src={picture(selected)} alt={selected[locale].name} />
                    </picture>
                    <span aria-hidden="true">{#if enlarged}<ZoomOutIcon size={17} />{:else}<ZoomInIcon size={17} />{/if}</span>
                </button>
            </div>
            <div class="caption">
                <div aria-live="polite">
                    <strong>{selected[locale].name}</strong>
                    <p>{variant === 'standard' ? selected[locale].description : selected[locale].layout}</p>
                </div>
                <button class="apply" type="button" data-theme-apply onkeydown={browseKey} onclick={() => apply(selected)}>
                    {variant === 'standard' ? language.newUi.applyOriginal : language.newUi.applyThemed}
                </button>
            </div>
        </div>
    {:else}
        <div class="gallery" bind:this={grid}>
            {#each designs as design, i (design.id)}
                <button class="tile" type="button" data-theme-id={design.id} onclick={() => choose(i)}>
                    <img src={picture(design)} alt="" width="1100" height="720" loading="lazy" />
                    <span>{design[locale].name}</span>
                </button>
            {/each}
        </div>
    {/if}
</ShDialog>

<style>
    .variants {
        display: flex; gap: 3px; flex: none; padding: 4px; border-radius: 12px;
        background: var(--risu-theme-darkbg); border: 1px solid var(--risu-theme-darkborderc);
    }
    .variants button {
        flex: 1; min-width: 0; min-height: 38px; color: var(--risu-theme-textcolor2);
        font-size: 14px; border-radius: 8px; word-break: keep-all;
    }
    .variants button[aria-pressed="true"] {
        color: var(--risu-theme-bgcolor); background: var(--risu-theme-textcolor); font-weight: 650;
    }
    .gallery {
        display: grid;
        grid-template-columns: repeat(3, minmax(0, 1fr));
        gap: 16px 12px;
        max-height: 61dvh;
        overflow-y: auto;
        overscroll-behavior: contain;
        padding: 4px;
    }
    button { cursor: pointer; }
    button:focus-visible { outline: 2px solid var(--risu-theme-textcolor); outline-offset: 2px; }
    .tile {
        overflow: hidden;
        text-align: left;
        background: var(--risu-theme-bgcolor);
        border: 1px solid var(--risu-theme-darkborderc);
        border-radius: 10px;
        display: flex;
        flex-direction: column;
    }
    .tile:hover { border-color: var(--risu-theme-textcolor2); }
    .tile img { width: 100%; aspect-ratio: 1100/720; height: auto; }
    .tile span { font-size: 14px; font-weight: 600; padding: 10px 12px; word-break: keep-all; }
    .preview { --view-height: clamp(134px, calc(91dvh - 296px), 54dvh); display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; }
    .screen { max-height: var(--view-height); overflow-y: auto; overscroll-behavior: contain; border-radius: 8px; }
    .zoom { position: relative; width: 100%; display: block; cursor: zoom-in; border-radius: 8px; }
    .zoom:focus-visible { outline-offset: -2px; }
    .zoom img { display: block; margin: auto; max-height: var(--view-height); border: 1px solid var(--risu-theme-darkborderc); border-radius: 8px; }
    .zoom.enlarged { width: max-content; min-width: 100%; cursor: zoom-out; }
    .zoom.enlarged img { max-width: none; max-height: none; }
    .zoom span {
        position: absolute; right: 5px; top: 5px; border-radius: 50%; padding: 7px;
        background: var(--risu-theme-darkbg); color: var(--risu-theme-textcolor);
        border: 1px solid var(--risu-theme-darkborderc);
    }
    .toolbar, .caption, .browse { display: flex; align-items: center; gap: 6px; }
    .browse { justify-content: center; font-size: 14px; min-width: 36px; min-height: 36px; border-radius: 8px; }
    .browse:hover { background: var(--risu-theme-selected); }
    .panel-link { padding-inline: 10px; border: 1px solid var(--risu-theme-darkborderc); }
    .panel-phone { display: none; }
    .counter { margin-left: auto; color: var(--risu-theme-textcolor2); font-size: 13px; font-variant-numeric: tabular-nums; }
    .caption { justify-content: space-between; gap: 12px; word-break: keep-all; }
    .caption p { color: var(--risu-theme-textcolor2); margin: 2px 0 0; font-size: 14px; }
    .apply { flex-shrink: 0; color: var(--risu-theme-bgcolor); background: var(--risu-theme-textcolor); font-weight: 600; font-size: 14px; padding: 12px 22px; border-radius: 9px; }
    .apply:hover { opacity: .88; }
    @media (pointer: coarse) { .browse { min-height: 44px; min-width: 44px; } }
    @media (max-width: 720px) {
        .gallery { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
        .tile span { font-size: 13px; padding: 8px; }
    }
    @media (max-width: 540px) {
        .back-label, .panel-desktop { display: none; }
        .panel-phone { display: inline; }
        .toolbar { gap: 2px; }
        .preview { --view-height: clamp(128px, calc(89dvh - 336px), 43dvh); gap: 8px; }
        .variants button { font-size: 13px; }
        .zoom.enlarged, .zoom.enlarged img { width: 100%; max-width: 100%; }
        .caption { flex-direction: column; align-items: stretch; }
    }
</style>
