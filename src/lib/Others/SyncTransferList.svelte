<script lang="ts">
    import ArrowDownLeft from '@lucide/svelte/icons/arrow-down-left'
    import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right'
    import ChevronDown from '@lucide/svelte/icons/chevron-down'
    import { language } from 'src/lang'
    import { formatBytes, type SyncStatus } from 'src/ts/sync/deviceSyncStatus.svelte'
    import { activeBatch, knownDevices, type TransferBatch, type TransferItem } from 'src/ts/sync/transferActivity.svelte'

    type Character = { chaId: string, name: string, chats?: { id?: string, name?: string }[] }
    type Direction = 'all' | 'send' | 'receive'
    let { batches, status, characters = [], embedded = false }: {
        batches: TransferBatch[]
        status: SyncStatus | null
        characters?: Character[]
        embedded?: boolean
    } = $props()

    const text = language.deviceSync
    const t = text.activity
    const directions: Direction[] = ['all', 'receive', 'send']
    const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
    let direction = $state<Direction>('all')
    let peer = $state('')
    let expanded = $state<Record<number, boolean>>({})
    const names = $derived(knownDevices(status))
    const byCharacter = $derived.by(() => {
        const result = new Map<string, Character>()
        for (const c of characters) if (c?.chaId) result.set(c.chaId, c)
        return result
    })
    const visible = $derived(batches
        .filter(b => (direction === 'all' || b.direction === direction) && (!peer || b.peerId === peer))
        .sort((a, b) => Number(activeBatch(b)) - Number(activeBatch(a)) || b.id - a.id))

    $effect(() => {
        if (peer && !names.has(peer)) peer = ''
    })

    function toggle(id: number, value: boolean) {
        // Keep only choices for the bounded feed, even during a large initial sync.
        const next: Record<number, boolean> = {}
        for (const batch of batches) {
            if (batch.id in expanded) next[batch.id] = expanded[batch.id]
        }
        next[id] = value
        expanded = next
    }

    function kind(key: string) {
        if (key === 'assets' || key === 'inlays' || key === 'device') return t[key]
        return text.questionKinds[key] ?? text.questionKinds.other
    }

    function stateLabel(batch: TransferBatch) {
        switch (batch.state) {
            case 'working': return batch.direction === 'send' ? t.sending : t.receiving
            case 'applied': return batch.direction === 'send' ? t.sent : t.received
            case 'partial': return t.partial + ' · ' + (batch.written ?? 0) + ' / ' + batch.count
            default: return t[batch.state]
        }
    }

    // Only resolve the small sample in an expanded batch. Never read chat bodies,
    // plugin storage, or settings to produce display names.
    function itemTitle(item: TransferItem) {
        const character = item.cha ? byCharacter.get(item.cha) : undefined
        if (item.kind === 'character') return item.name || character?.name
        const name = item.name || (item.chat ? character?.chats?.find(c => c?.id === item.chat)?.name : undefined)
        return [character?.name, name].filter(Boolean).join(' · ')
    }
</script>

<div class="flex flex-wrap items-center justify-between gap-2" class:rest-filters={embedded}>
    <div role="group" aria-label={t.filters} class="flex rounded-lg border border-darkborderc p-0.5 gap-0.5">
        {#each directions as key}
            <button type="button" aria-pressed={direction === key} onclick={() => direction = key}
                class="text-sm px-3 py-1.5 rounded-md transition-colors {direction === key
                    ? 'bg-primary/15 font-semibold text-textcolor' : 'text-textcolor2 hover:text-textcolor'}">
                {t[key]}
            </button>
        {/each}
    </div>
    {#if names.size > 1}
        <select value={peer} onchange={event => peer = event.currentTarget.value} aria-label={t.peer}
            class="max-w-full rounded-md border border-darkborderc bg-darkbg px-2 py-1.5 text-sm sm:max-w-[45%]">
            <option value="">{t.allPeers}</option>
            {#each Array.from(names) as [id, name] (id)}
                <option value={id}>{name || t.peer}</option>
            {/each}
        </select>
    {/if}
</div>

<ul class="flex flex-col divide-y divide-darkborderc text-sm {embedded ? 'rest-transfers' : 'overflow-y-auto overscroll-contain max-h-[44dvh]'}">
    {#each visible as batch, i (batch.id)}
        {@const incoming = batch.direction === 'receive'}
        {@const active = activeBatch(batch)}
        {@const open = expanded[batch.id] ?? (active || i === 0)}
        {@const warning = batch.state === 'interrupted' || batch.state === 'partial' || batch.state === 'skipped'}
        <li>
            <button class="flex w-full items-start gap-2.5 rounded-md py-3 px-1 text-left hover:bg-primary/5" type="button"
                aria-expanded={open} onclick={() => toggle(batch.id, !open)}>
                <span class="mt-0.5 grid size-7 place-items-center rounded-full shrink-0 {incoming ? 'bg-teal-500/15' : 'bg-blue-500/15'}">
                    {#if incoming}<ArrowDownLeft size={17} />{:else}<ArrowUpRight size={17} />{/if}
                </span>
                <span class="min-w-0 flex-1 flex flex-col gap-1" class:rest-summary={embedded}>
                    <span class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        <strong class="font-semibold">{t[batch.direction]}</strong>
                        <span class="min-w-0 truncate">{names.get(batch.peerId) || t.peer}</span>
                        <span class="ml-auto text-xs tabular-nums text-textcolor2">{clock.format(batch.at)}</span>
                    </span>
                    <span class="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-textcolor2">
                        {#each batch.groups as group}
                            <span>{text.questionKindCount(kind(group.kind), group.count)}{group.remove ? ' · ' + t.remove : ''}</span>
                        {/each}
                        {#if batch.bytes > 0}<span class="tabular-nums">{formatBytes(batch.bytes)}</span>{/if}
                    </span>
                    <span class="flex items-center gap-1.5 text-xs {warning ? 'font-semibold' : 'text-textcolor2'}">
                        <span class="size-1.5 rounded-full {active ? 'bg-primary animate-pulse' : warning ? 'bg-amber-500' : batch.state === 'applied' ? 'bg-emerald-500' : 'bg-current opacity-50'}"></span>
                        {stateLabel(batch)}
                    </span>
                </span>
                <ChevronDown size={15} class="mt-1 shrink-0 text-textcolor2 {open ? 'rotate-180' : ''}" />
            </button>
            {#if open}
                {@const items = batch.items.map(item => ({ item, title: itemTitle(item) })).filter(row => row.title || row.item.messages != null || row.item.bytes != null)}
                <div class="ml-1 sm:ml-10 border-l-2 border-darkborderc mb-3 pl-3 flex flex-col gap-2">
                    {#if batch.state === 'provided'}<p class="text-xs text-textcolor2">{t.providedHint}</p>{/if}
                    {#if batch.state === 'skipped'}<p class="text-xs text-textcolor2">{t.skippedHint}</p>{/if}
                    {#if batch.state === 'partial'}<p class="text-xs text-textcolor2">{t.partialHint}</p>{/if}
                    {#each items as { item, title }}
                        <div class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                            <span class="text-xs text-textcolor2">{kind(item.kind)}{item.remove ? ' · ' + t.remove : ''}</span>
                            <bdi class="min-w-0 [overflow-wrap:anywhere]">{title}</bdi>
                            {#if item.messages != null}
                                <span class="ml-auto text-xs tabular-nums text-textcolor2">{text.questionMessages(item.messages)}</span>
                            {:else if item.bytes != null}
                                <span class="ml-auto text-xs tabular-nums text-textcolor2">{formatBytes(item.bytes)}</span>
                            {/if}
                        </div>
                    {/each}
                    {#if items.length < batch.count}
                        <p class="text-xs text-textcolor2">
                            {t.sample} {items.length} / {batch.count}
                            {#if items.length < batch.items.length} · {t.hidden}{/if}
                        </p>
                    {/if}
                </div>
            {/if}
        </li>
    {:else}
        <li class="py-6 text-center text-sm text-textcolor2">{t.filtered}</li>
    {/each}
</ul>

<style>
    .rest-filters [role="group"] {
        min-width: 0;
        max-width: 100%;
        flex-wrap: wrap;
    }
    .rest-filters button {
        flex: 1 0 auto;
        max-width: 100%;
        padding-inline: 0.625rem;
    }
    .rest-filters select {
        flex: 1 1 5rem;
        min-width: 0;
    }
    .rest-summary {
        flex-flow: row wrap;
        align-items: center;
        column-gap: 0.5rem;
    }
    .rest-summary > :first-child {
        flex: 0 0 100%;
        min-width: 0;
    }
    .rest-transfers li > button {
        gap: 0.375rem;
        padding: 0.5rem 0;
    }
    .rest-transfers li > div {
        margin-block-end: 0.5rem;
        padding-inline-start: 0.625rem;
    }
</style>
