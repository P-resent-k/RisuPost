<script lang="ts">
    import { onMount } from "svelte";
    import { CloudCheckIcon, CloudOffIcon, CloudIcon, MoonIcon, RefreshCwIcon } from "@lucide/svelte";
    import { language } from "src/lang";
    import { describeSyncPhase, transferMeters } from "src/ts/sync/syncDiagnostics";
    import { tooltipRight } from "src/ts/gui/tooltip";
    import { showSyncActivity } from "src/ts/sync/transferActivity.svelte";
    import { leftBarCollapsed, settingsOpen, SettingsMenuIndex } from "src/ts/stores.svelte";
    import { deviceSyncState, openSyncQuestion, startDeviceSyncPolling, summarizeDeviceSync } from "src/ts/sync/deviceSyncStatus.svelte";

    const DEVICE_SYNC_MENU = 30;
    const text = language.deviceSync;
    const summary = $derived(summarizeDeviceSync(deviceSyncState.status, deviceSyncState.unreachable));
    const progress = $derived(deviceSyncState.unreachable ? null : deviceSyncState.status?.progress);
    const meters = $derived(transferMeters(progress));
    const label = $derived(
        summary === 'paused' ? text.statusPaused
        : summary === 'peerPaused' ? text.peerPaused
        : summary === 'linked' ? text.stateLinked
        : summary === 'listening' ? text.stateListening
        : summary === 'question' ? text.statusQuestion
        : summary === 'standby' ? text.statusStandby
        : progress ? `${text.statusSyncing} · ${describeSyncPhase(progress, text)}${meters.currentBatch ? ' · ' + text.activity.batch : ''}${meters.percent !== undefined ? ' ' + meters.percent + '%' : ''}`
        : summary === 'syncing' ? text.statusSyncing
        : summary === 'offline' ? deviceSyncState.unreachable ? text.activity.stale : text.statusOffline
        : summary === 'problem' ? text.statusProblem
        : text.statusSynced
    );

    onMount(startDeviceSyncPolling);
</script>

{#if summary !== 'none'}
    {#key label}
    <button
        class="relative flex h-8 min-h-8 w-14 min-w-14 my-2 items-center justify-center rounded-md transition-colors hover:text-primary"
        class:max-xs:hidden={$leftBarCollapsed}
        class:text-textcolor2={summary === 'offline' || summary === 'standby'}
        class:text-textcolor={summary !== 'offline' && summary !== 'standby'}
        aria-label={label}
        use:tooltipRight={label}
        data-sync-state={summary}
        onclick={() => {
            if (summary === 'question') {
                openSyncQuestion();
                return;
            }
            if (summary === 'syncing' || progress || deviceSyncState.status?.transferActive) {
                showSyncActivity();
                return;
            }
            SettingsMenuIndex.set(DEVICE_SYNC_MENU);
            settingsOpen.set(true);
        }}
    >
        {#if summary === 'paused' || summary === 'peerPaused'}
            <MoonIcon size={18} />
        {:else if summary === 'question'}
            <CloudIcon size={18} />
            <span class="absolute top-1 right-3 h-2 w-2 rounded-full bg-yellow-400"></span>
        {:else if summary === 'syncing'}
            <RefreshCwIcon size={18} class="animate-spin" />
        {:else if summary === 'offline'}
            <CloudOffIcon size={18} />
        {:else if summary === 'standby' || summary === 'linked' || summary === 'listening'}
            <CloudIcon size={18} />
        {:else if summary === 'problem'}
            <CloudIcon size={18} />
            <span class="absolute top-1 right-3 h-2 w-2 rounded-full bg-draculared"></span>
        {:else}
            <CloudCheckIcon size={18} />
        {/if}
    </button>
    {/key}
{/if}
