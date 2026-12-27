<script lang="ts">
    import ChevronDown from '@lucide/svelte/icons/chevron-down'
    import { language } from 'src/lang'
    import DeviceSyncActivity from './DeviceSyncActivity.svelte'
    import SyncProgress from './SyncProgress.svelte'
    import type { ActivitySample } from 'src/ts/sync/transferActivity.svelte'
    let { switching = false }: { switching?: boolean } = $props()
    let expanded = $state(false)
    let current = $state.raw<ActivitySample | null>(null)
    const detailsId = $props.id()
    const t = $derived(language.deviceSync.activity)
</script>

<section class="flex w-full min-w-0 shrink-0 flex-col gap-1 border border-darkborderc bg-selected/20 px-2.5 pb-2.5 pt-1 text-left {expanded ? 'rounded-t-xl' : 'rounded-xl'}"
    data-testid="rest-sync" aria-label={t.status}>
    <button type="button" aria-expanded={expanded} aria-controls={expanded ? detailsId : undefined} onclick={() => expanded = !expanded}
        class="flex w-full min-h-9 flex-wrap items-center justify-between gap-1 text-sm">
        <span class="font-semibold">{t.status}</span>
        <span class="flex items-center gap-1 text-xs text-textcolor2">
            {t.button} <ChevronDown size={15} class={expanded ? 'rotate-180' : ''}/>
        </span>
    </button>
    <SyncProgress {switching} preview={!expanded} fallback={expanded ? current : null}/>
</section>

{#if expanded}
    <!-- Only the feed shrinks. Keep the progress and the actions as full-height
         siblings so a long history cannot push the main buttons off screen. -->
    <section id={detailsId} aria-label={t.button}
        class="rest-feed min-w-0 rounded-b-xl border-x border-b border-darkborderc bg-selected/20 px-2.5 py-2">
        <DeviceSyncActivity embedded onMeter={meter => current = meter} />
    </section>
{/if}

<style>
    .rest-feed {
        flex: 0 1 auto;
        min-height: 7rem;
        max-height: 18rem;
        overflow-y: auto;
    }
    /* When even the fixed controls need to scroll, let the dialog handle
       everything, including the feed. Do not trap touch or keyboard scrolling. */
    @media (max-height: 32rem) {
        .rest-feed { flex: none; max-height: none; overflow: visible; }
    }
    @container rest-panel (max-width: 14.5rem) {
        .rest-feed { flex: none; max-height: none; overflow: visible; }
    }
</style>
