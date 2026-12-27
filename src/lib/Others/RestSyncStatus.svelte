<script lang="ts">
    import ChevronDown from '@lucide/svelte/icons/chevron-down'
    import { language } from 'src/lang'
    import DeviceSyncActivity from './DeviceSyncActivity.svelte'
    import SyncProgress from './SyncProgress.svelte'
    let { switching = false }: { switching?: boolean } = $props()
    let expanded = $state(false)
    const t = $derived(language.deviceSync.activity)
</script>

<section class="flex w-full min-w-0 flex-col gap-2 rounded-xl border border-darkborderc bg-selected/20 px-3 pb-3 pt-1 text-left"
    data-testid="rest-sync" aria-label={t.status}>
    <button type="button" aria-expanded={expanded} onclick={() => expanded = !expanded}
        class="flex w-full min-h-9 flex-wrap items-center justify-between gap-1 text-sm">
        <span class="font-semibold">{t.status}</span>
        <span class="flex items-center gap-1 text-xs text-textcolor2">
            {t.button} <ChevronDown size={15} class={expanded ? 'rotate-180' : ''}/>
        </span>
    </button>
    <SyncProgress {switching} preview={!expanded}/>
    {#if expanded}
        <DeviceSyncActivity embedded />
    {/if}
</section>
