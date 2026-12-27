<script lang="ts">
    import { onMount } from 'svelte'
    import { language } from 'src/lang'
    import { DBState } from 'src/ts/stores.svelte'
    import { deviceSyncState, formatBytes, standbyReason, syncApi } from 'src/ts/sync/deviceSyncStatus.svelte'
    import {
        activeBatch, createActivityReader, knownDevices, syncActivity, type TransferBatch, type TransferError,
    } from 'src/ts/sync/transferActivity.svelte'
    import ShButton from 'src/lib/UI/GUI/ShButton.svelte'
    import ShDialog from 'src/lib/UI/GUI/ShDialog.svelte'
    import SyncTransferList from './SyncTransferList.svelte'

    const text = language.deviceSync
    const t = text.activity
    let batches = $state.raw<TransferBatch[]>([])
    let error = $state<TransferError>(null)
    let loading = $state(true)
    const status = $derived(deviceSyncState.status)
    const progress = $derived(!deviceSyncState.unreachable && !status?.paused ? status?.progress : null)
    const percent = $derived(Math.min(100, Math.max(0, progress?.percent || 0)))
    const phase = $derived(progress ? text.phases[progress.phase] || t.running : '')
    const peer = $derived(progress ? knownDevices(status).get(progress.peerId) : '')
    const standby = $derived(standbyReason(status))
    const running = $derived(syncActivity.manual || (!deviceSyncState.unreachable && (status?.syncing || status?.transferActive))
        || (!error && batches.some(activeBatch)))
    const heading = $derived(phase || (status?.paused ? text.statePaused
        : running ? t.running : standby ? text.standbyShort(standby.side, standby.why) : t.recent))

    let reader: ReturnType<typeof createActivityReader> | undefined
    onMount(() => {
        reader = createActivityReader(
            signal => syncApi('/api/sync/activity', undefined, 'GET', signal),
            (next, problem) => {
                if (next) batches = next
                error = problem
                loading = false
            },
        )
        return () => reader?.close()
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

<ShDialog open={true} onOpenChange={open => syncActivity.open = open} size="lg" tier="alert" closeOnEscape>
    {#snippet title()}{t.title}{/snippet}
    {#snippet description()}{t.note}{/snippet}
    {#snippet children()}
        <div class="flex flex-col gap-3 min-w-0">
            <div class="flex flex-col gap-1.5">
                <div class="flex items-baseline gap-2 min-w-0 text-sm">
                    {#if peer}<span class="max-w-[40%] truncate text-textcolor2">{peer}</span>{/if}
                    <strong class="font-semibold" role="status">{heading}</strong>
                    {#if progress && progress.total > 0}
                        <span class="ml-auto tabular-nums shrink-0">{percent}%</span>
                    {/if}
                </div>
                {#if progress && progress.total > 0}
                    <div role="progressbar" aria-label={t.phase + ' · ' + phase} aria-valuenow={percent} aria-valuemin="0" aria-valuemax="100"
                        class="h-1.5 bg-darkborderc rounded-full overflow-hidden">
                        <div class="h-full bg-primary rounded-full motion-safe:transition-[width]" style:width={percent + '%'}></div>
                    </div>
                    <div class="flex flex-wrap justify-between gap-1 text-xs tabular-nums text-textcolor2">
                        {#if progress.phase === 'files' || progress.unit === 'bytes'}
                            <span>{text.progressBytes(formatBytes(progress.done), formatBytes(progress.total))}</span>
                            {#if progress.files}<span>{text.progressFiles(progress.files.done, progress.files.total)}</span>{/if}
                        {:else if progress.total > 1}
                            <span>{t.itemCount} {Math.round(progress.done)} / {Math.round(progress.total)}</span>
                        {/if}
                    </div>
                {/if}
            </div>

            {#if error}
                <div class="flex items-center justify-between gap-3 text-sm text-textcolor2" role="status">
                    <span>{t[error]}</span>
                    {#if error === 'offline'}
                        <ShButton size="sm" variant="outline" onclick={() => reader?.retry()}>{t.again}</ShButton>
                    {/if}
                </div>
            {/if}
            {#if !error && batches.length}
                <SyncTransferList {batches} {status} characters={DBState.db.characters} />
            {:else if !error}
                <p class="text-center py-8 text-sm text-textcolor2">{loading ? t.loading : running ? t.waiting : t.empty}</p>
            {/if}
        </div>
    {/snippet}
    {#snippet footer()}
        <ShButton variant="outline" onclick={() => syncActivity.open = false}>{t.close}</ShButton>
    {/snippet}
</ShDialog>
