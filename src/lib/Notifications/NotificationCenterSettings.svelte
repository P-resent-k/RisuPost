<script lang="ts">
    // Notification center settings (Settings > Sound & notifications).
    // Device-local, like the list itself.
    import { getCurrentLocale, language } from 'src/lang'
    import ShSwitch from 'src/lib/UI/GUI/ShSwitch.svelte'
    import SoundGroup from 'src/lib/Setting/Pages/Sound/SoundGroup.svelte'
    import SoundRow from 'src/lib/Setting/Pages/Sound/SoundRow.svelte'
    import { notificationState, saveNotificationSettings, setKindSetting } from 'src/ts/notifications/center.svelte'
    import {
        TOAST_SECONDS_MAX, TOAST_SECONDS_MIN, NOTIFICATION_GROUPS, RETENTION_MINUTES, type NotificationGroup,
    } from 'src/ts/notifications/model'

    const t = language.notifications
    const labels: Record<NotificationGroup, string> = {
        generation: t.completed, generationError: t.generationError,
        sync: t.kindSync, syncAlert: t.syncAlert,
        update: t.releases, systemAlert: t.systemAlert, system: t.otherSystem,
    }
    const switches = [
        { key: 'record', label: t.listLabel },
        { key: 'badge', label: t.badgeLabel },
        { key: 'toast', label: t.popupLabel },
    ] as const
    const durations = RETENTION_MINUTES.map(minutes => {
        const unit = minutes >= 1440 ? 'day' : minutes >= 60 ? 'hour' : 'minute'
        const count = minutes / (unit === 'day' ? 1440 : unit === 'hour' ? 60 : 1)
        const text = minutes === 0 ? t.keep : new Intl.NumberFormat(getCurrentLocale(), { style: 'unit', unit }).format(count)
        return { minutes, text }
    })
</script>

<SoundGroup title={t.settingsTitle}>
    <p class="text-xs text-textcolor2 mb-2">{t.settingsDesc}</p>

    <p class="text-xs text-textcolor2">{t.ruleHint}</p>
    <p class="text-xs text-textcolor2 mt-1">{t.retentionHint}</p>
    <div class="rules">
        <div class="rule headings" aria-hidden="true">
            <span></span>
            {#each switches as field}<span>{field.label}</span>{/each}
            <span class="retention-heading">{t.retention}</span>
        </div>
        {#each NOTIFICATION_GROUPS as group (group)}
            {@const rule = notificationState.settings.kinds[group]}
            <div class="rule" data-notification-group={group}>
                <span>{labels[group]}</span>
                {#each switches as field (field.key)}
                    {@const disabled = field.key === 'badge' && !rule.record}
                    <label class="toggle" title={`${labels[group]} · ${field.label}`}>
                        <span class="sr-only">{labels[group]} · {field.label}</span>
                        <ShSwitch checked={!disabled && rule[field.key]} {disabled}
                            onCheckedChange={(v) => setKindSetting(group, field.key, v)} />
                    </label>
                {/each}
                <label class="retention">
                    <span>{t.retention}</span>
                    <select aria-label={`${labels[group]} · ${t.retention}`} value={rule.retentionMinutes}
                        onchange={(e) => setKindSetting(group, 'retentionMinutes', Number(e.currentTarget.value))}>
                        {#each durations as d (d.minutes)}<option value={d.minutes}>{d.text}</option>{/each}
                    </select>
                </label>
            </div>
        {/each}
    </div>

    <SoundRow label={t.toastSeconds}>
        <input type="number" class="w-20 rounded-md border border-darkborderc bg-transparent px-2 py-1 text-sm text-textcolor"
            min={TOAST_SECONDS_MIN} max={TOAST_SECONDS_MAX} aria-label={t.toastSeconds}
            value={notificationState.settings.toastSeconds}
            onchange={(e) => saveNotificationSettings({ toastSeconds: Number((e.currentTarget as HTMLInputElement).value) })} />
    </SoundRow>

    <p class="text-xs text-textcolor2 mt-1">{t.osRelation}</p>
</SoundGroup>

<style>
    .rules { container-type: inline-size; margin-top: 12px; }
    .rule {
        display: grid; grid-template-columns: minmax(0, 1fr) repeat(3, 56px) 110px;
        align-items: center; font-size: 14px; padding: 5px 0;
        border-bottom: 1px solid color-mix(in srgb, currentColor 12%, transparent);
    }
    .rule > span { overflow-wrap: anywhere; }
    .headings, .retention span { color: var(--risu-theme-textcolor2); text-align: center; font-size: 12px; }
    .headings { position: sticky; top: 0; z-index: 1; background: var(--risu-theme-bgcolor); }
    .toggle { display: flex; justify-content: center; align-items: center; min-height: 36px; }
    .retention { display: flex; align-items: center; justify-content: center; }
    .retention span { display: none; }
    select {
        width: 100px; max-width: 100%; min-height: 34px; padding: 4px 8px;
        font-size: 13px; background: var(--risu-theme-bgcolor); color: var(--risu-theme-textcolor);
        border-radius: 7px; border: 1px solid color-mix(in srgb, currentColor 22%, transparent);
    }
    @container (max-width: 425px) {
        .rule { grid-template-columns: minmax(0, 1fr) repeat(3, 56px); padding: 6px 0; }
        .retention-heading { display: none; }
        .retention { grid-column: 1 / -1; justify-content: space-between; }
        .retention span { display: inline; }
        select { width: 156px; margin-right: 6px; }
    }
</style>
