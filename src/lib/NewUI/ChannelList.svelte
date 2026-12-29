<script lang="ts">
    import { ChevronDownIcon, HashIcon, PinIcon, PlusIcon, SearchIcon } from '@lucide/svelte'
    import { language } from 'src/lang'
    import { DBState, selectedCharID, settingsOpen } from 'src/ts/stores.svelte'
    import { changeChatTo } from 'src/ts/globalApi.svelte'
    import { orderWithPins } from 'src/ts/chatManage/chatManage'
    import { contextMenu } from 'src/lib/UI/ContextMenu/contextMenuAction'
    import { buildChatMenu } from 'src/ts/contextMenus/actions.svelte'
    import { createNewChat, matches } from './data.svelte'
    import { nuState } from './nav.svelte'

    let { onPick }: { onPick: () => void } = $props()
    let query = $state('')
    let expanded = $state(true)
    const chara = $derived(DBState.db.characters[$selectedCharID])
    const pins = $derived(new Set(chara?.pinnedChats ?? []))
    const channels = $derived(orderWithPins((chara?.chats ?? []).map((chat, index) => ({ chat, index })),
        row => !!row.chat.id && pins.has(row.chat.id)))
    const shown = $derived(query ? channels.filter(row => matches(row.chat.name || language.newUi.untitledChat, query)) :
        expanded ? channels : channels.filter(row => row.index === chara.chatPage))

    function leavePanel() {
        query = ''
        settingsOpen.set(false)
        nuState.charEdit = false
        onPick()
    }

    function rowMenu(el: HTMLElement) {
        const i = Number(el.dataset.channelIndex)
        return chara?.chats[i] ? buildChatMenu(chara, i, leavePanel) : null
    }
</script>

<div class="nu-channels">
    {#if channels.length > 8 || query}
        <label class="nu-field">
            <SearchIcon size={16} aria-hidden="true" />
            <span class="nu-visually-hidden">{language.newUi.searchChats}</span>
            <input type="search" bind:value={query} placeholder={language.newUi.searchChats} />
        </label>
    {/if}
    <div class="nu-channel-heading">
        <button class="nu-btn nu-btn-sm" aria-expanded={expanded || !!query} disabled={!!query}
            onclick={() => expanded = !expanded}>
            <ChevronDownIcon size={14} aria-hidden="true" />{language.newUi.textChannels}
        </button>
        <button class="nu-btn nu-btn-icon nu-btn-sm" title={language.newUi.newChat} aria-label={language.newUi.newChat}
            onclick={() => createNewChat(leavePanel)}><PlusIcon size={17} /></button>
    </div>
    <div class="nu-list nu-scroll" use:contextMenu={{ items: rowMenu, itemSelector: '[data-channel-index]', label: language.contextMenu.chatMenu }}>
        {#each shown as { chat, index } (index + ':' + (chat.id ?? ''))}
            <button class="nu-row" data-channel-index={index} aria-current={index === chara.chatPage ? 'true' : undefined}
                title={chat.name || language.newUi.untitledChat} onclick={() => { changeChatTo(index); leavePanel() }}>
                <HashIcon size={20} aria-hidden="true" />
                <span class="nu-row-title">{chat.name || language.newUi.untitledChat}</span>
                {#if pins.has(chat.id ?? '')}<PinIcon size={14} aria-label={language.chatManage.pinned} />{/if}
            </button>
        {:else}
            <div class="nu-empty">{language.newUi.noMatchChats}</div>
        {/each}
    </div>
</div>
