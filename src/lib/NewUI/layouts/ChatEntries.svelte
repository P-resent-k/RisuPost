<script lang="ts">
    import { EllipsisIcon, EllipsisVerticalIcon, FileTextIcon, MailIcon, PinIcon, RadioIcon, SaveIcon, SwordsIcon } from '@lucide/svelte'
    import { language } from 'src/lang'
    import { DBState, selectedCharID } from 'src/ts/stores.svelte'
    import { changeChatTo } from 'src/ts/globalApi.svelte'
    import { orderWithPins } from 'src/ts/chatManage/chatManage'
    import { buildChatMenu } from 'src/ts/contextMenus/actions.svelte'
    import { contextMenu } from 'src/lib/UI/ContextMenu/contextMenuAction'
    import { toggleMenu } from 'src/lib/UI/ContextMenu/contextMenu.svelte'
    import { newUiLayouts } from 'src/ts/gui/newUiLayouts'
    import { matches } from '../data.svelte'
    import { itemNumber, clockTime, type WorkspaceLayout } from './navigation'

    let { mode, query = '', onPick }: { mode: WorkspaceLayout, query?: string, onPick: () => void } = $props()
    const chara = $derived(DBState.db.characters[$selectedCharID])
    const panel = $derived(newUiLayouts[mode].panel)
    const pins = $derived(new Set(chara?.pinnedChats ?? []))
    const rows = $derived(orderWithPins((chara?.chats ?? []).map((chat, index) => ({ chat, index })),
        row => !!row.chat.id && pins.has(row.chat.id)))
    const shown = $derived(query ? rows.filter(({ chat }) => matches(chat.name || language.newUi.untitledChat, query)) : rows)
    const RowIcon = $derived(mode === 'retro' || mode === 'detective' ? FileTextIcon :
        mode === 'wuxia' || mode === 'palace' ? MailIcon : mode === 'pixel' ? SaveIcon :
        mode === 'urban' ? SwordsIcon : mode === 'cyberpunk' ? RadioIcon : null)

    function entries(index: number) {
        return chara?.chats[index] ? buildChatMenu(chara, index, onPick) : []
    }
</script>

<div class="nu-entries" use:contextMenu={{ items: el => entries(Number(el.dataset.nuConversation)),
        itemSelector: '[data-nu-conversation]', label: language.contextMenu.chatMenu }}>
    {#each shown as { chat, index } (index + ':' + (chat.id ?? ''))}
        {@const active = index === chara.chatPage}
        {@const title = chat.name || language.newUi.untitledChat}
        {@const pin = !!chat.id && pins.has(chat.id)}
        <div class="nu-entry" data-nu-conversation={index} class:is-current={active}>
            <button class="nu-entry-open" aria-current={active ? 'true' : undefined} {title}
                onclick={() => { changeChatTo(index); onPick() }}>
                {#if RowIcon}<RowIcon size={16} aria-hidden="true" />{/if}
                {#if panel !== 'assistant' && panel !== 'tree' && mode !== 'detective' && mode !== 'wuxia' && mode !== 'palace'}
                    <span class="nu-entry-no" aria-hidden="true">{itemNumber(index, mode)}</span>
                {/if}
                <span class="nu-entry-text">
                    <span class="nu-row-title">{title}</span>
                    {#if mode === 'pixel' || mode === 'detective' || mode === 'orbit' || mode === 'abyss' || mode === 'wasteland'}
                        <small>
                            {#if chat._placeholder}{language.newUi.chats}
                            {:else}{language.newUi.messageCount(chat.message?.length ?? 0)}{/if}
                            {#if chat.message?.at(-1)?.time} · {clockTime(chat.message.at(-1)?.time)}{/if}
                        </small>
                    {/if}
                </span>
                {#if pin}<PinIcon size={13} aria-label={language.chatManage.pinned} />{/if}
            </button>
            <button class="nu-entry-menu" aria-label={language.contextMenu.chatMenu + ' · ' + title}
                aria-haspopup="menu" title={language.contextMenu.chatMenu}
                onclick={e => toggleMenu(e.currentTarget, entries(index), { label: language.contextMenu.chatMenu, source: e.detail ? 'button' : 'keyboard' })}>
                {#if mode === 'gemini'}<EllipsisVerticalIcon size={17} />{:else}<EllipsisIcon size={16} />{/if}
            </button>
        </div>
    {:else}
        <div class="nu-empty">{query ? language.newUi.noMatchChats : language.newUi.noRecent}</div>
    {/each}
</div>
