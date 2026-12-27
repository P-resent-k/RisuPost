<script lang="ts">
    import { language } from 'src/lang'
    import { deviceSyncState, formatBytes, receivedContact, refreshDeviceSync, standbyReason, summarizeDeviceSync } from 'src/ts/sync/deviceSyncStatus.svelte'
    import { describeSkippedGroups, describeSyncFailure, describeSyncPhase, transferMeters } from 'src/ts/sync/syncDiagnostics'
    import { knownDevices, type ActivitySample } from 'src/ts/sync/transferActivity.svelte'

    let { switching = false, preview = true, fallback = null }: {
        switching?: boolean, preview?: boolean, fallback?: ActivitySample | null
    } = $props()
    const text = $derived(language.deviceSync)
    const t = $derived(text.activity)
    const status = $derived(deviceSyncState.status)
    // A live meter from the in-memory activity endpoint is display-only.
    // It must never enable editing, takeover or other session actions.
    const checking = $derived(deviceSyncState.unreachable)
    const stale = $derived(checking && !fallback)
    const state = $derived(summarizeDeviceSync(status, stale))
    const names = $derived(knownDevices(status))
    const latest = $derived(status?.latestTransfer)
    const stalled = $derived(status?.peers.find(p => p.reconnecting) ?? status?.peers.find(p => p.stoppedAt)
        ?? status?.peers.find(p => p.state === 'offline' || p.state === 'error'))
    const live = $derived(checking ? fallback?.progress : !status?.paused ? status?.progress : null)
    // A blocked outbound address can coexist with an incoming connection
    // moving data in either direction. Show the actual work first.
    const active = $derived(checking ? !!fallback?.active : !status?.paused && status?.transferActive)
    const peerId = $derived(live?.peerId ?? (checking && fallback ? fallback.active?.peerId
        : (active && latest ? latest.peerId : stalled?.id) ?? latest?.peerId ?? names.keys().next().value))
    const peer = $derived(status?.peers.find(p => p.id === peerId))
    const inbound = $derived(status?.inbound?.find(p => p.id === peerId))
    const linked = $derived(receivedContact(inbound))
    const hasContact = $derived(!!inbound?.lastSeenAt && (!peer?.lastSyncAt || inbound.lastSeenAt > peer.lastSyncAt))
    const at = $derived(hasContact ? inbound?.lastSeenAt : peer?.lastSyncAt)
    const failed = $derived(!checking && !live && !active && !status?.paused && (peer?.state === 'offline' || peer?.state === 'error'))
    const progress = $derived(live ?? (stale ? status?.progress : failed && !linked ? peer?.stoppedAt : null))
    const reason = $derived(failed ? describeSyncFailure(peer?.lastError, text) : '')
    const skipped = $derived(!active && !checking && !live && peer?.lastReport?.skipped?.length
        ? describeSkippedGroups(peer.lastReport.skipped, text) : '')
    const waiting = $derived(standbyReason(status))
    const phase = $derived(progress ? describeSyncPhase(progress, text) : '')
    const working = $derived(checking ? Boolean(live || active)
        : !status?.paused && Boolean(live || switching || status?.syncing || active || stalled?.reconnecting && !linked))
    const summary = $derived.by(() => {
        if (stale) return t.stale
        if (checking) return live ? phase : !fallback?.active ? t.noActive
            : fallback.active.direction === 'send' ? t.sending : t.receiving
        if (!status) return t.checking
        if (status.paused) return text.pausedTitle
        if (live) return phase
        if (active) return latest?.direction === 'send' ? t.sending : latest?.direction === 'receive' ? t.receiving : t.running
        if (state === 'question') return text.questionBadge
        if (linked && peer?.state === 'offline') return text.stateLinked
        if (stalled?.reconnecting) return stalled.retryAttempt ? t.attempt(stalled.retryAttempt) : t.reconnect
        if (state === 'peerPaused') return text.peerPaused
        if (state === 'listening') return text.stateListening
        if (state === 'problem') return text.statusProblem
        if (state === 'offline') return text.statusOffline
        if (state === 'standby' && waiting) return text.standbyShort(waiting.side, waiting.why)
        if (switching) return t.confirming
        if (peer?.state === 'waiting') return text.stateAsking
        if (status.syncing) return t.checking
        if (state === 'none') return t.noDevice
        if (peer?.state === 'paused' || inbound?.paused) return text.peerPaused
        if (peer?.resting || inbound?.resting) return t.resting
        if (state === 'linked') return text.stateLinked
        return peer?.lastSyncAt ? text.stateSynced : t.ready
    })

    const batch = $derived(progress?.batch)
    const meters = $derived(transferMeters(progress))
    const batchLabel = $derived(meters.segmented ? t.segment : t.batch)
    const percent = $derived(meters.percent)
    const cumulative = $derived(!!progress && !meters.currentBatch && (meters.segmented || progress.files?.total > 1))
    const pausedAtStart = $derived(!live && failed && !percent)
    const show = $derived(working || progress)
    const dir = $derived(progress?.direction)
    const groups = $derived(latest?.groups?.slice(0, 3) ?? [])
    const clock = new Intl.DateTimeFormat(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
    const retryClock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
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
        {#if percent !== undefined && !pausedAtStart}
            <span class="ml-auto shrink-0 tabular-nums font-medium">{#if cumulative}<span class="text-xs text-textcolor2">{t.cumulative}</span>{' '}{/if}{percent}%</span>
        {/if}
    </div>
    {#if stale}
        <button type="button" class="self-start text-xs underline" onclick={() => void refreshDeviceSync()}>{t.statusRetry}</button>
    {/if}
    {#if failed && linked && peer?.state === 'offline'}
        <span class="text-xs text-textcolor2">{t.outgoingRetry}</span>
    {/if}
    {#if reason}
        <span class="text-xs text-textcolor2" data-testid="sync-failure">{reason}</span>
    {/if}
    {#if failed && peer?.retryAt > 0 && peer.retryAt <= 8.64e15 && !peer.reconnecting}
        <span class="text-xs text-textcolor2 tabular-nums" data-testid="sync-next-retry">{t.nextRetry(retryClock.format(peer.retryAt))}</span>
    {/if}
    {#if skipped}
        <span class="text-xs text-textcolor2">{skipped}</span>
    {/if}
    {#if !live && progress}
        <span class="text-xs text-textcolor2">{stale ? t.lastMeter : t.lastStep} · {phase}</span>
    {/if}
    {#if show}
        {#if !pausedAtStart}
            <div role="progressbar" aria-label={(meters.currentBatch ? batchLabel : cumulative ? t.cumulative : t.phase) + ' · ' + (phase || summary)} aria-valuenow={percent}
                aria-valuemin="0" aria-valuemax="100" class="h-1.5 rounded-full bg-darkborderc overflow-hidden">
                <div class="h-full rounded-full {live || !stalled ? 'bg-primary' : 'bg-amber-500'} motion-safe:transition-[width]"
                    class:pending={working && percent === undefined} style:width={percent === undefined ? '35%' : percent + '%'}></div>
            </div>
        {/if}
        {#if progress}
            <div class="flex flex-wrap justify-between gap-1 text-xs tabular-nums text-textcolor2">
                {#if progress.phase === 'files' || progress.unit === 'bytes'}
                    {#if progress.total > 0 && !meters.currentBatch}<span>{meters.segmented ? t.cumulative + ' ' : ''}{text.progressBytes(formatBytes(progress.done), formatBytes(progress.total))}</span>{/if}
                    {#if progress.files?.total}<span>{text.progressFiles(progress.files.done, progress.files.total)}</span>{/if}
                {:else if progress.phase === 'transfer' && progress.total > 0}
                    <span>{t.itemCount} {Math.round(progress.done)} / {Math.round(progress.total)}</span>
                {/if}
                {#if !batch && dir}<span>{t[dir]}</span>{/if}
            </div>
            {#if batch}
                <div class="flex flex-wrap items-baseline justify-between gap-x-1 text-xs tabular-nums text-textcolor2">
                    {#if dir}<span>{t[dir]}</span>{/if}
                    <span>{batchLabel} · {formatBytes(batch.done)}{batch.total ? ' / ' + formatBytes(batch.total) : ''}{#if meters.secondary !== undefined}{' '}<strong class="text-textcolor font-medium">({meters.secondary}%)</strong>{/if}</span>
                </div>
            {/if}
            {#if meters.secondary !== undefined && !pausedAtStart}
                <div role="progressbar" aria-label={batchLabel} aria-valuenow={meters.secondary} aria-valuemin="0" aria-valuemax="100"
                    class="h-1 rounded-full bg-darkborderc overflow-hidden">
                    <div class="h-full rounded-full bg-primary motion-safe:transition-[width]" style:width={meters.secondary + '%'}></div>
                </div>
            {/if}
        {/if}
    {/if}
    {#if preview && !deviceSyncState.unreachable && latest && peerId === latest.peerId}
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
        <span class="text-xs text-textcolor2">{hasContact ? t.lastSeen : t.lastSync} · {clock.format(at)}</span>
    {/if}
</div>

<style>
    .pending { animation: travel 1.5s ease-in-out infinite alternate; }
    @keyframes travel { to { transform: translateX(185%); } }
    @media (prefers-reduced-motion: reduce) { .pending { animation: none; } }
</style>
