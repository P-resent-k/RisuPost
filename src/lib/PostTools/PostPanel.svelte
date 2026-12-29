<script lang="ts">
    import { Dialog } from 'bits-ui'
    import { BotIcon, FileLock2Icon, ImageIcon, PenToolIcon, XIcon } from '@lucide/svelte'
    import { DBState, selectedCharID } from 'src/ts/stores.svelte'
    import { closeWarning, panelBusy as toolsBusy } from 'src/ts/postTools/activity'
    import { openPostPanel, requestPostClose, closePostPanel, type PostPanel, type PostTab } from 'src/ts/postTools/panel'
    import RenderBoundary from '../UI/RenderGuard/RenderBoundary.svelte'
    import './postTools.css'

    let { initial }: { initial: PostPanel } = $props()
    const ko = $derived(DBState.db.language === 'ko')
    const char = $derived(DBState.db.characters[$selectedCharID])
    const chat = $derived(char?.chats?.[char.chatPage])
    const ready = $derived(!!chat && !chat._placeholder)
    const tab = $derived(initial.tab)
    const tool = $derived({
        assistant: { icon: BotIcon, label: ko ? 'AI 도우미' : 'AI assistant' },
        illustration: { icon: PenToolIcon, label: ko ? '삽화 보관함' : 'Illustration gallery' },
        offline: { icon: FileLock2Icon, label: ko ? '파일로 이어가기' : 'Transfer by file' },
    }[tab])
    function pick(next: PostTab, prompt?: string) {
        if (!$toolsBusy && ready) openPostPanel(next, undefined, prompt)
    }
    const error = $derived(ko ? '화면을 불러오지 못했습니다. 닫고 다시 열어 주세요.' : 'Could not load this view. Close and reopen to retry.')
</script>

{#snippet toolTabs()}
    <div class="rp-switch" role="tablist" aria-label="PostTools">
        {#each ([
            { id: 'assistant', icon: BotIcon, label: ko ? 'AI 도우미' : 'Assistant' },
            { id: 'illustration', icon: ImageIcon, label: ko ? '삽화' : 'Illustration' },
            { id: 'offline', icon: FileLock2Icon, label: ko ? '이어가기' : 'Transfer' },
        ] as const) as item}
            {@const ItemIcon = item.icon}
            <button type="button" role="tab" title={item.label} aria-label={item.label} aria-selected={tab === item.id}
                disabled={$toolsBusy || (!ready && item.id !== 'assistant')} onclick={() => pick(item.id)}>
                <ItemIcon size={15}/><span>{item.label}</span>
            </button>
        {/each}
    </div>
{/snippet}

<Dialog.Root open={true} onOpenChange={open => { if (!open) requestPostClose() }}>
    <Dialog.Portal>
        <Dialog.Overlay class="rp-tools-dim" data-tool={tab} />
        <Dialog.Content class={"rp-tools rp-tool-" + tab} data-tool={tab} data-theme={DBState.db.colorScheme?.type} interactOutsideBehavior="ignore" aria-describedby={undefined}
            onEscapeKeydown={e => { e.preventDefault(); requestPostClose() }}>
            <header class="rp-head">
                <div class="rp-tool-title">
                    <div class="rp-tool-mark"><tool.icon size={18} /></div>
                    <Dialog.Title>{tool.label}</Dialog.Title>
                </div>
                {#if ready}
                    <span class="rp-room" title={[char.name, chat.name].filter(Boolean).join(' · ')}>
                        {[char.name, chat.name].filter(Boolean).join(' · ')}
                    </span>
                {/if}
                {#if tab === 'illustration'}{@render toolTabs()}{/if}
                <button onclick={requestPostClose} class="rp-icon" aria-label={ko ? '닫기' : 'Close'}><XIcon size={19} /></button>
            </header>
            {#if tab !== 'illustration'}{@render toolTabs()}{/if}
            {#if $closeWarning}
                <div class="rp-hint rp-row" role="alert">
                    {#if tab === 'offline'}
                        <span class="rp-grow">{ko ? '대화를 옮기고 있습니다. 창을 닫으면 결과를 확인할 수 없습니다.' : 'A transfer is in progress. Closing will dismiss its result.'}</span>
                    {:else}
                        <span class="rp-grow">{ko ? '처리 중인 요청이 있습니다. 창을 닫으면 결과를 받지 못하며 이미 보낸 요청은 과금될 수 있습니다.' : 'A request is running. Closing discards its result. Submitted requests may still incur charges.'}</span>
                    {/if}
                    <button class="rp-primary" onclick={() => closeWarning.set(false)}>{ko ? '계속 기다리기' : 'Keep open'}</button>
                    <button onclick={() => closePostPanel(true)}>{ko ? '중지하고 닫기' : 'Stop and close'}</button>
                </div>
            {/if}
            {#key JSON.stringify([tab, char?.chaId, chat?.id])}
                {#if !ready && tab !== 'assistant'}
                    <p class="rp-hint" role="status">{ko ? '채팅을 먼저 열어 주세요.' : 'Open a chat first.'}</p>
                {:else if tab === 'offline'}
                    <section class="rp-panel">
                        <RenderBoundary where="dialog">
                            {#await import('./OfflineChat.svelte')}
                                <p class="rp-muted" role="status">{ko ? '이어가기 준비 중…' : 'Preparing transfer…'}</p>
                            {:then m}
                                <m.default {char} {chat} {ko} />
                            {:catch}<p role="alert">{error}</p>{/await}
                        </RenderBoundary>
                    </section>
                {:else if tab === 'assistant'}
                    <section class="rp-panel">
                        <RenderBoundary where="dialog">
                            {#await import('./Assistant.svelte')}
                                <p class="rp-muted" role="status">{ko ? '도우미 여는 중…' : 'Opening assistant…'}</p>
                            {:then m}
                                <m.default {char} {chat} {ko} {pick} prompt={initial.prompt} />
                            {:catch}<p role="alert">{error}</p>{/await}
                        </RenderBoundary>
                    </section>
                {:else if tab === 'illustration'}
                    <section class="rp-panel rp-art-panel">
                        <RenderBoundary where="dialog">
                            {#await import('./Illustrations.svelte')}
                                <p class="rp-muted" role="status">{ko ? '삽화 여는 중…' : 'Opening illustrations…'}</p>
                            {:then m}
                                <m.default {char} {chat} {ko} turn={initial.turn} art={initial.art} />
                            {:catch}<p role="alert">{error}</p>{/await}
                        </RenderBoundary>
                    </section>
                {/if}
            {/key}
        </Dialog.Content>
    </Dialog.Portal>
</Dialog.Root>
