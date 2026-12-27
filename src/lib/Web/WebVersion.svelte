<script lang="ts">
    import { ChevronRightIcon } from '@lucide/svelte'
    import { language } from 'src/lang'
    import { risupostVer } from 'src/ts/appVersion'
    import { webSession } from 'src/ts/web/personal.svelte'
    import { availableWebVersion } from 'src/ts/web/update.svelte'
    import { closeNotificationPanel } from 'src/ts/notifications/center.svelte'
    import { openSettings, SettingsRoute } from 'src/ts/routing'

    const t = language.appUpdate
    const next = $derived(availableWebVersion())
    function open() {
        closeNotificationPanel()
        openSettings(SettingsRoute.DeviceSync)
    }
</script>

{#if webSession.personal}
    <button type="button" data-web-version onclick={open}>
        <span>RisuPost Web {webSession.version ? `v${webSession.version}` : `· ${t.webClient} v${risupostVer}`}</span>
        <span class:newer={!!next}>{next ? t.badge(next) : t.homeCheck}<ChevronRightIcon size={14} aria-hidden="true" /></span>
    </button>
{/if}

<style>
    button {
        display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center;
        gap: 3px 12px; min-height: 36px; padding: 6px 12px; font-size: 13px;
        color: color-mix(in srgb, var(--risu-theme-textcolor2) 60%, var(--risu-theme-textcolor));
        overflow-wrap: anywhere; border-radius: 8px;
    }
    button:hover, button:focus-visible { color: var(--risu-theme-textcolor); background: color-mix(in srgb, currentColor 7%, transparent); }
    span { display: inline-flex; align-items: center; gap: 2px; }
    .newer { color: var(--risu-theme-textcolor); font-weight: 650; }
</style>
