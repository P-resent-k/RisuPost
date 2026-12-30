<script lang="ts">
    import { openSettings, SettingsRoute } from 'src/ts/routing'
    import { Shelf } from 'src/ts/story/library.svelte'
    import { homeExcerpt } from 'src/ts/story/returning'
    import { isLite } from 'src/ts/lite'
    import { standaloneWeb } from "src/ts/web/standalone"
    import WebGuide from "src/lib/Web/WebGuide.svelte"
    import WebStatus from "src/lib/Web/WebStatus.svelte"
    import WebVersion from 'src/lib/Web/WebVersion.svelte'
    import AssistantButton from 'src/lib/PostTools/AssistantButton.svelte'
    import { language } from 'src/lang'
    import { DBState, openCharacterManager } from 'src/ts/stores.svelte'
    import { changeChar, addCharacter } from 'src/ts/characters'
    import { makeAgoText } from 'src/ts/util'
    import Avatar from './Avatar.svelte'
    import SyncStatus from './SyncStatus.svelte'
    import HomeContinueElsewhere from '../UI/HomeContinueElsewhere.svelte'
    import { recentCharacters } from './data.svelte'
    import { nuState } from './nav.svelte'
    import UpdateCard from './UpdateCard.svelte'
    import AssistantHome from './layouts/AssistantHome.svelte'
    import { contextMenu } from 'src/lib/UI/ContextMenu/contextMenuAction'
    import { buildCharacterMenu } from 'src/ts/contextMenus/actions.svelte'
    import { openCharacterEditor } from './data.svelte'

    interface Props { compact?: boolean; showAssistant?: boolean }
    let { compact = false, showAssistant = true }: Props = $props()

    const recent = $derived.by(() => {
        void DBState.db.characters.length
        return recentCharacters(9)
    })
    const first = $derived(recent[0])
    const rest = $derived(recent.slice(1))
    const assistant = $derived(DBState.db.newUiNavigation === 'gemini' || DBState.db.newUiNavigation === 'gpt')

    const firstChat = $derived.by(() => {
        if (!first) return null
        const c = DBState.db.characters[first.index]
        return c?.chats?.[c.chatPage] ?? null
    })

    // Right-click on a card: that character's menu (no list order here).
    function cardMenu(el: HTMLElement) {
        const chaId = el.dataset.chaId
        if (!chaId) return null
        return buildCharacterMenu({ chaId, name: el.dataset.name ?? '', canHide: false, edit: (i) => openCharacterEditor(i, changeChar) })
    }

    // Do not make the compact home sidebar the writer of an open chat.
    const preview = $derived(firstChat?.id && !firstChat._placeholder && first?.chaId
        ? new Shelf(first.chaId, firstChat) : null)
    const snippet = $derived.by(() => {
        if (!preview?.ready || !firstChat?.message?.length) return ''
        return homeExcerpt(firstChat, preview.mark) ||
            (DBState.db.language === 'ko' ? '읽던 곳에서 계속' : 'Continue where you left off')
    })
</script>

<div class="nu-scroll nu-chrome" style="flex:1" use:contextMenu={{ items: cardMenu, itemSelector: '[data-cha-id]', label: language.contextMenu.characterMenu }}>
    <div class="nu-page">
        {#if assistant}
            {#if showAssistant}
                <div class="nu-start-head">
                    <strong>{DBState.db.newUiNavigation === 'gemini' ? 'Gemini' : 'ChatGPT'}</strong>
                    <AssistantButton />
                </div>
            {/if}
            {#if !standaloneWeb}<HomeContinueElsewhere />{/if}
            <AssistantHome />
            {#if standaloneWeb && !DBState.db.characters.length}<WebGuide/>{/if}
        {:else}
        <section class="nu-section" aria-labelledby="nu-continue-h">
            <div class="flex justify-between items-center gap-2">
                <h1 class="nu-h1" id="nu-continue-h">{standaloneWeb && !DBState.db.characters.length ? (DBState.db.language === 'ko' ? '첫 대화 준비' : 'Your first chat') : language.newUi.continueTitle}</h1>
                {#if showAssistant}<AssistantButton />{/if}
            </div>
            {#if !standaloneWeb}<HomeContinueElsewhere />{/if}
            {#if first}
                <div class="nu-continue" data-cha-id={first.chaId} data-name={first.name}>
                    <Avatar image={first.image} name={first.name} size="xl" />
                    <div class="nu-continue-text">
                        <strong title={first.name}>{first.name}</strong>
                        <span class="nu-faint">{firstChat?.name ?? ''}{#if first.last}{' · '}{makeAgoText(first.last)}{/if}</span>
                        {#if snippet}<span class="nu-continue-snippet">{snippet}</span>{/if}
                    </div>
                    <button class="nu-btn nu-btn-primary" onclick={() => changeChar(first.index)}>{language.newUi.continueChat}</button>
                </div>
            {:else if standaloneWeb && !DBState.db.characters.length}
                <WebGuide/>
            {:else}
                <div class="nu-empty" style="padding:0">
                    <span>{DBState.db.characters.length ? language.newUi.noRecent : language.newUi.noCharacters}</span>
                    {#if DBState.db.characters.length}
                        <button class="nu-btn nu-btn-primary" onclick={() => {
                            nuState.mobileTab = 'characters'
                            nuState.navOpen = true
                            setTimeout(() => (document.querySelector('.nu-nav input[type=search]') as HTMLInputElement | null)?.focus(), 0)
                        }}>{language.newUi.pickCharacter}</button>
                    {:else}
                        <button class="nu-btn nu-btn-primary" onclick={() => addCharacter()}>{language.newUi.addCharacter}</button>
                        {#if !$isLite}<button class="nu-btn" onclick={()=>openSettings(SettingsRoute.Transfer)}>{DBState.db.language==='ko'?'기존 대화 가져오기':'Bring my chats'}</button>{/if}
                    {/if}
                </div>
            {/if}
        </section>

        {#if rest.length > 0}
            <section class="nu-section" aria-labelledby="nu-recent-h">
                <h2 class="nu-h2" id="nu-recent-h">{language.newUi.recent}</h2>
                <div class="nu-recent-grid">
                    {#each rest as c (c.index)}
                        <button class="nu-row nu-row-rich" data-cha-id={c.chaId} data-name={c.name} onclick={() => changeChar(c.index)}>
                            <Avatar image={c.image} name={c.name} size="lg" />
                            <span class="nu-row-main">
                                <span class="nu-row-title">{c.name}</span>
                                <span class="nu-row-meta">{makeAgoText(c.last)}</span>
                            </span>
                        </button>
                    {/each}
                </div>
            </section>
        {/if}

        {/if}
        {#if standaloneWeb}
            <WebStatus/>
        {:else}
        <section class="nu-section" aria-labelledby="nu-sync-h">
            <h2 class="nu-h2" id="nu-sync-h">{language.newUi.syncTitle}</h2>
            <SyncStatus />
        </section>
        {/if}

        <!-- RisuPost in-app update (src/ts/native/appUpdate.svelte.ts); only with an updating app shell. -->
        <UpdateCard />
        <WebVersion />

        {#if !compact && !assistant}
            <div class="nu-actions">
                <button class="nu-btn nu-btn-secondary" onclick={() => addCharacter()}>{language.newUi.addCharacter}</button>
                <button class="nu-btn" onclick={() => openCharacterManager.set(true)}>{language.newUi.characterManager}</button>
            </div>
        {/if}
    </div>
</div>
