<script lang="ts">
    import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw'
    import ShButton from 'src/lib/UI/GUI/ShButton.svelte'
    import { alertConfirmMulti, notifyError } from 'src/ts/alert'
    import { pluginUpdateState, updatePlugins, type RisuPlugin } from 'src/ts/plugins/plugins.svelte'

    let { plugins, ko }: { plugins: readonly RisuPlugin[], ko: boolean } = $props()
    const updatable = $derived(plugins.filter(p => p.updateURL).length)
    const updating = $derived(pluginUpdateState.progress)
    const updateAllLabel = $derived(ko ? '전체 업데이트' : 'Update all')
    const updateTitle = $derived(updatable
        ? (ko ? `업데이트 주소가 있는 플러그인 ${updatable}개 확인` : `Check ${updatable} plugins with update URLs`)
        : (ko ? '업데이트 주소가 있는 플러그인이 없습니다.' : 'No plugins have update URLs.'))

    async function updateAll() {
        if (updating || !updatable) return
        try {
            await updatePlugins(plugins, async updates => {
                const detail = updates.map(({ target, version }) =>
                    `${target.displayName || target.name}  ·  ${target.versionOfPlugin || '—'} → ${version}`).join('\n')
                const prompt = ko ? `플러그인 ${updates.length}개를 업데이트할까요?` : `Update ${updates.length} ${updates.length === 1 ? 'plugin' : 'plugins'}?`
                return await alertConfirmMulti(prompt, [updateAllLabel], detail) === 0
            })
        } catch (e) {
            notifyError(e)
        }
    }
</script>

<ShButton size="sm" variant="outline" onclick={updateAll} disabled={!!updating || !updatable}
    aria-busy={!!updating} title={updateTitle}>
    <RefreshCwIcon size={15} class={updating ? 'motion-safe:animate-spin' : ''}/>
    <span aria-live="polite">
        {#if updating?.phase === 'checking'}
            {ko ? '확인 중' : 'Checking'} {updating.done}/{updating.total}
        {:else if updating?.phase === 'installing'}
            {ko ? '설치 중' : 'Installing'} {updating.done}/{updating.total}
        {:else if updating?.phase === 'activating'}
            {ko ? '적용 중' : 'Applying'}
        {:else if updating?.phase === 'confirming'}
            {ko ? '확인 대기 중' : 'Awaiting confirmation'}
        {:else}
            {updateAllLabel}
        {/if}
    </span>
</ShButton>
