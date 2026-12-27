<script lang="ts">
    import { onMount, untrack } from 'svelte'
    import { get } from 'svelte/store'
    import { language } from 'src/lang'
    import { isAnyGenerating } from 'src/ts/process/generationState'
    import { flushSaves, hasUnsavedChanges } from 'src/ts/storage/saveLoop.svelte'
    import RenderBoundary from './RenderGuard/RenderBoundary.svelte'
    import type { LazyPanelSource } from './lazyPanel'

    interface Props {
        source: LazyPanelSource
        close: () => void
        inline?: boolean
        picker?: boolean
        resetKey?: unknown
        inputs?: Record<string, unknown>
    }

    let { source, close, inline = false, picker = false, resetKey, inputs = {} }: Props = $props()
    // Each conditional branch owns a fixed source. Do not remount the panel
    // when its settings route, search text or selection callback changes.
    let Panel = $state.raw(untrack(() => source.component))
    let failed = $state(false)
    let saving = $state(false)
    let saveFailed = $state(false)
    let attempt = 0
    let timer: ReturnType<typeof setTimeout>

    async function open() {
        const current = ++attempt
        const retry = failed
        clearTimeout(timer)
        failed = false
        saveFailed = false
        timer = setTimeout(() => { failed = true }, 12_000)
        try {
            const loaded = await source.load(retry)
            if (current === attempt) Panel = loaded
        } catch {
            if (current === attempt) failed = true
        } finally {
            if (current === attempt) clearTimeout(timer)
        }
    }

    onMount(() => {
        if (!Panel) void open()
        return () => { attempt++; clearTimeout(timer) }
    })

    // While a popup is still loading, Escape must not close the settings
    // page behind it. Leave the app's own dialogs and page shortcuts alone.
    function pendingPopup(node: HTMLElement) {
        if (inline) return
        function keydown(event: KeyboardEvent) {
            if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
            if (document.querySelector('[aria-modal="true"][data-state="open"]')) return
            const panels = document.querySelectorAll('[data-loading-panel]')
            if (panels[panels.length - 1] !== node) return
            event.preventDefault()
            event.stopPropagation()
            close()
        }
        window.addEventListener('keydown', keydown, true)
        return { destroy: () => window.removeEventListener('keydown', keydown, true) }
    }

    // After an update the old chunk URL can be gone. Reload only at the
    // user's request and only while this same failed panel is still open.
    async function reload() {
        if (saving || get(isAnyGenerating)) return
        const current = attempt
        saving = true
        try {
            if (await flushSaves() && !hasUnsavedChanges() && !get(isAnyGenerating)) {
                if (current === attempt && !Panel) location.reload()
                return
            }
        } catch { /* keep this screen open and allow another attempt */ }
        finally { saving = false }
        saveFailed = true
    }
</script>

{#if Panel}
    <RenderBoundary where={source.where} autoRetry={2} {resetKey} variant={inline ? 'inline' : 'floating'} ondismiss={close}>
        <Panel {...(picker ? { close, ...inputs } : inputs)} />
    </RenderBoundary>
{:else}
    <div use:pendingPopup data-loading-panel={source.where}
        class={inline ? 'flex w-full h-full items-center justify-center bg-bg text-textcolor'
            : 'fixed inset-0 z-[80] flex items-center justify-center bg-black/40 text-textcolor'}>
        <div class="flex max-w-[90vw] flex-col items-center gap-3 rounded-lg border border-darkborderc bg-darkbg p-4 text-sm shadow-lg">
            {#if failed}
                <span role="alert">{saveFailed ? language.renderGuard.frozenSaveFailed : language.renderGuard.failed}</span>
                {#if $isAnyGenerating}<span>{language.renderGuard.frozenGenerating}</span>{/if}
            {:else}
                <span role="status" class="flex items-center gap-2">
                    <span aria-hidden="true" class="size-4 animate-spin rounded-full border-2 border-current border-r-transparent"></span>
                    {language.loading}…
                </span>
            {/if}
            <div class="flex flex-wrap justify-center gap-3">
                {#if failed}
                    <button type="button" class="underline" disabled={saving} onclick={open}>{language.renderGuard.retry}</button>
                    <button type="button" class="underline" disabled={saving || $isAnyGenerating} onclick={reload}>
                        {saving ? language.renderGuard.frozenSaving : language.renderGuard.frozenReload}
                    </button>
                {/if}
                <button type="button" class="text-textcolor2 underline hover:text-textcolor" onclick={close}>{language.close}</button>
            </div>
        </div>
    </div>
{/if}
