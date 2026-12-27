<script lang="ts">
    import { onMount } from 'svelte'
    import { language } from 'src/lang'
    import { DBState } from 'src/ts/stores.svelte'
    import { deviceSyncState, formatBytes, syncApi } from 'src/ts/sync/deviceSyncStatus.svelte'
    import {
        activeBatch, createActivityReader, knownDevices, syncActivity, type TransferBatch, type TransferError,
        type ActivitySample, type TransferOverview, type TransferStep,
    } from 'src/ts/sync/transferActivity.svelte'
    import ShButton from 'src/lib/UI/GUI/ShButton.svelte'
    import ShDialog from 'src/lib/UI/GUI/ShDialog.svelte'
    import SyncTransferList from './SyncTransferList.svelte'

    import SyncProgress from './SyncProgress.svelte'

    let { embedded = false, onMeter }: { embedded?: boolean, onMeter?: (value: ActivitySample | null) => void } = $props()
    const t = $derived(language.deviceSync.activity)
    let batches = $state.raw<TransferBatch[]>([])
    let error = $state<TransferError>(null)
    let loading = $state(true)
    const status = $derived(deviceSyncState.status)
    const names = $derived(knownDevices(status))
    let overview = $state.raw<TransferOverview>({})
    const inventory = $derived(overview.inventory)
    const sample = $derived<ActivitySample | null>(error || loading ? null
        : { progress: overview.progress ?? null, active: batches.find(activeBatch) })
    const meter = $derived(sample?.progress)
    const moving = $derived(!!meter || !!sample?.active)
    $effect(() => { onMeter?.(sample) })
    const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
    function phaseName({phase}: TransferStep) {
        return t.steps[phase]
    }
    const running = $derived(syncActivity.manual || (!deviceSyncState.unreachable && (status?.syncing || status?.transferActive))
        || moving)
    let reader: ReturnType<typeof createActivityReader> | undefined
    onMount(() => {
        reader = createActivityReader(
            signal => syncApi('/api/sync/activity', undefined, 'GET', signal),
            (next, problem) => {
                if (next) batches = next
                if (problem && next) overview = {}
                error = problem
                loading = false
            },
            value => { overview = value },
        )
        return () => { reader?.close(); onMeter?.(null) }
    })

    // The regular sync watch also covers transfers initiated by another device.
    // A manual run can finish before even the first progress update arrives.
    let lastWatch: string | undefined
    $effect(() => {
        const watch = [status?.transferRevision, status?.syncing, syncActivity.manual, deviceSyncState.unreachable].join('/')
        if (lastWatch !== undefined && lastWatch !== watch) reader?.changed()
        lastWatch = watch
    })
</script>

{#snippet details()}
    {#if inventory || overview.steps?.length}
        <div class="flex flex-col gap-1 rounded-lg border border-darkborderc px-2.5 py-2 text-xs tabular-nums break-words" data-testid="sync-overview">
            {#if inventory}
                <div class="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
                    <span class="text-textcolor2">{t.localFiles} · {clock.format(inventory.at)}</span>
                    <strong>{t.fileCount(inventory.files)} · {formatBytes(inventory.bytes)}</strong>
                </div>
            {/if}
            {#if meter?.phase === 'files' && meter.files?.total > 0}
                <div class="flex flex-wrap justify-between gap-x-2 text-textcolor2">
                    <span>{t.planned}</span><span>{t.fileCount(meter.files.total)} · {formatBytes(meter.total)}</span>
                </div>
            {/if}
            {#if overview.steps?.length}
                <details>
                    <summary class="cursor-pointer select-none py-1 font-medium">{t.phaseLog} · {clock.format(overview.steps[0].at)} · {phaseName(overview.steps[0])}</summary>
                    <div class="flex flex-col gap-1 max-h-[24dvh] overflow-y-auto overscroll-contain">
                        {#each overview.steps as step}
                            <div class="flex flex-wrap gap-x-2 text-textcolor2">
                                <span>{clock.format(step.at)}</span>
                                <span class="max-w-[40%] truncate">{names.get(step.peerId) || t.peer}</span>
                                <span class="text-textcolor">{phaseName(step)}</span>
                                {#if step.files > 0}
                                    <span>{t.fileCount(step.files)} · {formatBytes(step.total)}</span>
                                {:else if step.phase === 'transfer' && step.total > 0}
                                    <span>{t.itemCount} {step.total}</span>
                                {/if}
                            </div>
                        {/each}
                    </div>
                </details>
            {/if}
            {#if moving}<p class="text-textcolor2">{t.updating}</p>{/if}
        </div>
    {/if}
    {#if error}
        <div class="flex items-center justify-between gap-3 text-sm text-textcolor2" role="status">
            <span>{t[error]}</span>
            {#if error === 'offline'}
                <ShButton size="sm" variant="outline" onclick={() => reader?.retry()}>{t.again}</ShButton>
            {/if}
        </div>
    {/if}
    {#if batches.length}
        <SyncTransferList {batches} {status} {embedded} characters={DBState.db?.characters ?? []} />
    {:else if !error && !overview.steps?.length}
        <p class="text-center py-3 text-sm text-textcolor2">{loading ? t.loading : running ? t.waiting : t.empty}</p>
    {/if}
{/snippet}

{#if embedded}
    <div class="min-w-0 flex flex-col gap-1.5 text-left" data-testid="rest-sync-details">
        <p class="text-xs text-textcolor2" title={t.note}>{t.compactNote}</p>
        {@render details()}
    </div>
{:else}
    <ShDialog open={true} onOpenChange={open => syncActivity.open = open} size="lg" tier="alert" closeOnEscape>
        {#snippet title()}{t.title}{/snippet}
        {#snippet description()}<span class="hidden sm:inline">{t.note}</span><span class="sm:hidden">{t.compactNote}</span>{/snippet}
        {#snippet children()}
            <div class="flex flex-col gap-3 min-w-0">
                <SyncProgress preview={false} fallback={sample} />
                {@render details()}
            </div>
        {/snippet}
        {#snippet footer()}
            <ShButton variant="outline" onclick={() => syncActivity.open = false}>{t.close}</ShButton>
        {/snippet}
    </ShDialog>
{/if}
