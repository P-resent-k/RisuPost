<script lang="ts">
    import { ExternalLinkIcon, RefreshCwIcon } from '@lucide/svelte'
    import { getCurrentLocale, language } from 'src/lang'
    import { risupostVer } from 'src/ts/appVersion'
    import { webSession } from 'src/ts/web/personal.svelte'
    import { availableWebVersion, checkWebUpdate, setAutoWebUpdate, webUpdate } from 'src/ts/web/update.svelte'
    import ShSwitch from 'src/lib/UI/GUI/ShSwitch.svelte'
    import releaseRepo from '../../../release-repo.txt?raw'

    const t = language.appUpdate
    const next = $derived(availableWebVersion())
    const result = $derived(webUpdate.result)
    const releasePage = `https://github.com/${releaseRepo.trim()}/releases/latest`
</script>

<section data-web-update aria-label={t.sectionTitle}>
    <div class="versions">
        {#if webSession.version}
            <span>{t.webServer} <strong>v{webSession.version}</strong> {webSession.arch}</span>
        {/if}
        <span>{t.webClient} <strong>v{risupostVer}</strong></span>
    </div>
    {#if webSession.version}
        {#if webSession.version !== risupostVer}<p class="mismatch">{t.webMismatch}</p>{/if}
        <label>
            {t.autoCheck}
            <ShSwitch checked={webUpdate.auto} onCheckedChange={setAutoWebUpdate} />
        </label>
        <p>{t.webAuto}</p>
        <div class="actions">
            <button type="button" disabled={webUpdate.checking} onclick={() => void checkWebUpdate()}>
                <RefreshCwIcon size={14} aria-hidden="true" />{webUpdate.checking ? t.checking : t.checkNow}
            </button>
            <span role="status">
                {#if webUpdate.checking}
                    {t.checking}
                {:else if result.failedAt}
                    {result.rateLimited ? t.versionSwitch.rateLimited : t.errors.CHECK_FAILED}
                {:else if next}
                    <strong>{t.badge(next)}</strong>
                {:else if result.checkedAt}
                    {result.version === webSession.version ? t.upToDate : t.webNoUpdate(result.version)}
                {/if}
            </span>
        </div>
        {#if result.checkedAt}<p>{t.lastChecked(new Date(result.checkedAt).toLocaleString(getCurrentLocale()))}</p>{/if}
    {:else}
        <p>{t.webUnknown}</p>
    {/if}
    <a href={releasePage} target="_blank" rel="noopener noreferrer">{t.webReleases}<ExternalLinkIcon size={14} aria-hidden="true" /></a>
    <p>{t.webManual}</p>
</section>

<style>
    section { display: grid; gap: 6px; margin-top: -8px; padding-bottom: 16px; border-bottom: 1px solid color-mix(in srgb, currentColor 14%, transparent); }
    .versions, .actions, label { display: flex; gap: 6px 16px; align-items: center; flex-wrap: wrap; }
    .versions { font-variant-numeric: tabular-nums; }
    label { justify-content: space-between; margin-top: 4px; min-height: 32px; }
    p, .actions span { color: var(--risu-theme-textcolor2); font-size: 13px; }
    .actions span { flex: 1 1 10rem; }
    .actions span strong, .mismatch { color: var(--risu-theme-textcolor); font-weight: 600; }
    button, a { display: inline-flex; width: fit-content; align-items: center; gap: 6px; min-height: 36px; font-weight: 550; }
    button { background: color-mix(in srgb, var(--risu-theme-primary) 16%, transparent); padding: 6px 12px; border-radius: 8px; }
    button:disabled { opacity: .6; }
    a { text-decoration: underline; text-underline-offset: 3px; }
</style>
