<script lang="ts">
    import { language } from 'src/lang'
    import { deviceSyncState, formatBytes, refreshDeviceSync, standbyReason, summarizeDeviceSync } from 'src/ts/sync/deviceSyncStatus.svelte'
    import { knownDevices } from 'src/ts/sync/transferActivity.svelte'

    let { switching = false, preview = true }: { switching?: boolean, preview?: boolean } = $props()
    const text = $derived(language.deviceSync)
    const t = $derived(text.activity)
    const status = $derived(deviceSyncState.status)
    const stale = $derived(deviceSyncState.unreachable)
    const state = $derived(summarizeDeviceSync(status, stale))
    const names = $derived(knownDevices(status))
    const latest = $derived(status?.latestTransfer)
    const stalled = $derived(status?.peers.find(p => p.reconnecting) ?? status?.peers.find(p => p.stoppedAt))
    const live = $derived(!stale && !status?.paused ? status?.progress : null)
    const progress = $derived(live ?? (!status?.paused && !stale ? stalled?.stoppedAt : null))
    const peerId = $derived(progress?.peerId ?? stalled?.id ?? latest?.peerId ?? names.keys().next().value)
    const peer = $derived(status?.peers.find(p => p.id === peerId))
    const inbound = $derived(status?.inbound?.find(p => p.id === peerId))
    const at = $derived(peer?.lastSyncAt || inbound?.lastSeenAt)
    const waiting = $derived(standbyReason(status))
    const phase = $derived(progress ? text.phases[progress.phase] || t.running : '')
    const working = $derived(!stale && !status?.paused && Boolean(live || switching || status?.syncing || status?.transferActive || stalled?.reconnecting))
    const summary = $derived.by(() => {
        if (stale) return t.stale
        if (!status) return t.checking
        if (status.paused) return text.pausedTitle
        if (live) return phase
        if (stalled?.reconnecting) return stalled.retryAttempt ? t.attempt(stalled.retryAttempt) : t.reconnect
        if (state === 'question') return text.questionBadge
        if (state === 'problem') return text.statusProblem
        if (state === 'offline') return text.statusOffline
        if (state === 'standby' && waiting) return text.standbyShort(waiting.side, waiting.why)
        if (switching) return t.confirming
        if (status.transferActive) return t.running
        if (status.syncing) return t.checking
        if (state === 'none') return t.noDevice
        if (peer?.state === 'paused' || inbound?.paused) return text.pausedTitle
        if (peer?.resting || inbound?.resting) return t.resting
        return peer?.lastSyncAt ? text.stateSynced : t.ready
    })

    const batch = $derived(progress?.batch)
    const percent = $derived.by(() => {
        if (batch?.total > 0) return Math.min(100, Math.floor(batch.done * 100 / batch.total))
        if (progress?.total > 0 && !batch) return Math.min(100, Math.max(0, Math.floor(progress.percent)))
        return undefined
    })
    const show = $derived(working || progress)
    const dir = $derived(progress?.direction)
    const groups = $derived(latest?.groups?.slice(0, 3) ?? [])
    const clock = new Intl.DateTimeFormat(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
    function label(key: string) {
        if (key === 'assets' || key === 'inlays' || key === 'device') return t[key]
        return text.questionKinds[key] || text.questionKinds.other
    }
</script>

<div class="flex min-w-0 flex-col gap-1.5 text-left text-sm text-textcolor" data-testid="sync-progress">
    <div class="flex min-w-0 items-baseline gap-2">
        {#if peerId}
            <span class="max-w-[38%] truncate text-textcolor2">{names.get(peerId) || t.peer}</span>
        {/if}
        <strong class="min-w-0 font-semibold break-words" role="status">{summary}</strong>
        {#if percent !== undefined}
            <span class="ml-auto shrink-0 tabular-nums font-medium">{percent}%</span>
        {/if}
    </div>
    {#if stale}
        <button type="button" class="self-start text-xs underline" onclick={() => void refreshDeviceSync()}>{t.statusRetry}</button>
    {/if}
    {#if !live && progress}
        <span class="text-xs text-textcolor2">{t.lastStep} · {phase}</span>
    {/if}
    {#if show}
        <div role="progressbar" aria-label={t.phase + ' · ' + (phase || summary)} aria-valuenow={percent}
            aria-valuemin="0" aria-valuemax="100" class="h-1.5 rounded-full bg-darkborderc overflow-hidden">
            <div class="h-full rounded-full {live || !stalled ? 'bg-primary' : 'bg-amber-500'} motion-safe:transition-[width]"
                class:pending={percent === undefined} style:width={percent === undefined ? '35%' : percent + '%'}></div>
        </div>
        {#if progress}
            <div class="flex flex-wrap justify-between gap-1 text-xs tabular-nums text-textcolor2">
                {#if dir}<span>{t[dir]}</span>{/if}
                {#if batch}
                    <span>{t.batch} · {formatBytes(batch.done)}{batch.total ? ' / ' + formatBytes(batch.total) : ''}</span>
                {/if}
                {#if progress.phase === 'files' || progress.unit === 'bytes'}
                    {#if progress.total > 0}<span>{text.progressBytes(formatBytes(progress.done), formatBytes(progress.total))}</span>{/if}
                    {#if progress.files?.total}<span>{text.progressFiles(progress.files.done, progress.files.total)}</span>{/if}
                {:else if progress.phase === 'transfer' && progress.total > 0}
                    <span>{t.itemCount} {Math.round(progress.done)} / {Math.round(progress.total)}</span>
                {/if}
            </div>
        {/if}
    {/if}
    {#if preview && latest && peerId === latest.peerId}
        <div class="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs text-textcolor2" data-testid="sync-latest">
            <span>{latest.state === 'working' || latest.state === 'fetching' ? t.running : t.recent}</span>
            <b class="font-medium text-textcolor">{latest.direction === 'send' ? '↑' : '↓'} {t[latest.direction]}</b>
            {#each groups as group}
                <span>{text.questionKindCount(label(group.kind), group.count)}{group.remove ? ' · ' + t.remove : ''}</span>
            {/each}
            {#if latest.groups.length > groups.length}<span>+{latest.groups.length - groups.length}</span>{/if}
            {#if latest.bytes}<span>{formatBytes(latest.bytes)}</span>{/if}
            {#if latest.state === 'applied'}
                <span>{latest.direction === 'send' ? t.sent : t.received}</span>
            {:else if latest.state !== 'working' && latest.state !== 'fetching'}
                <span>{t[latest.state]}</span>
            {/if}
        </div>
    {/if}
    {#if preview && at && !working}
        <span class="text-xs text-textcolor2">{peer?.lastSyncAt ? t.lastSync : t.lastSeen} · {clock.format(at)}</span>
    {/if}
</div>

<style>
    .pending { animation: travel 1.5s ease-in-out infinite alternate; }
    @keyframes travel { to { transform: translateX(185%); } }
    @media (prefers-reduced-motion: reduce) { .pending { animation: none; } }
</style>
