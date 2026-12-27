<script lang="ts">
    import { onMount } from 'svelte'
    import { language } from 'src/lang'
    import { DBState } from 'src/ts/stores.svelte'
    import { deviceSyncState, syncApi } from 'src/ts/sync/deviceSyncStatus.svelte'
    import {
        activeBatch, createActivityReader, syncActivity, type TransferBatch, type TransferError,
    } from 'src/ts/sync/transferActivity.svelte'
    import ShButton from 'src/lib/UI/GUI/ShButton.svelte'
    import ShDialog from 'src/lib/UI/GUI/ShDialog.svelte'
    import SyncTransferList from './SyncTransferList.svelte'

    import SyncProgress from './SyncProgress.svelte'

    let { embedded = false }: { embedded?: boolean } = $props()
    const t = $derived(language.deviceSync.activity)
    let batches = $state.raw<TransferBatch[]>([])
    let error = $state<TransferError>(null)
    let loading = $state(true)
    const status = $derived(deviceSyncState.status)
    const running = $derived(syncActivity.manual || (!deviceSyncState.unreachable && (status?.syncing || status?.transferActive))
        || (!error && batches.some(activeBatch)))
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

{#snippet details()}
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
    {:else if !error}
        <p class="text-center py-3 text-sm text-textcolor2">{loading ? t.loading : running ? t.waiting : t.empty}</p>
    {/if}
{/snippet}

{#if embedded}
    <div class="min-w-0 flex flex-col gap-2 text-left" data-testid="rest-sync-details">
        <p class="text-xs text-textcolor2">{t.note}</p>
        {@render details()}
    </div>
{:else}
    <ShDialog open={true} onOpenChange={open => syncActivity.open = open} size="lg" tier="alert" closeOnEscape>
        {#snippet title()}{t.title}{/snippet}
        {#snippet description()}{t.note}{/snippet}
        {#snippet children()}
            <div class="flex flex-col gap-3 min-w-0">
                <SyncProgress preview={false} />
                {@render details()}
            </div>
        {/snippet}
        {#snippet footer()}
            <ShButton variant="outline" onclick={() => syncActivity.open = false}>{t.close}</ShButton>
        {/snippet}
    </ShDialog>
{/if}
