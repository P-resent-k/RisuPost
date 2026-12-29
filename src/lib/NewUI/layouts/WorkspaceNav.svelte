<script lang="ts">
    import {
        ArrowLeftIcon, BookOpenIcon, ChevronRightIcon, CompassIcon, FilmIcon, FolderIcon,
        GlobeIcon, HouseIcon, LibraryBigIcon, MenuIcon, OrbitIcon, PanelLeftCloseIcon,
        RadioIcon, SearchIcon, SettingsIcon, SquarePenIcon, TramFrontIcon, UsersIcon, WavesIcon, XIcon,
    } from '@lucide/svelte'
    import { language } from 'src/lang'
    import { DBState, selectedCharID, settingsOpen } from 'src/ts/stores.svelte'
    import { openSettings, SettingsRoute, type SettingsRouteValue } from 'src/ts/routing'
    import { changeChar, deselectCharacter } from 'src/ts/characters'
    import { newUiLayouts } from 'src/ts/gui/newUiLayouts'
    import { standaloneWeb } from 'src/ts/web/standalone'
    import WebStatus from 'src/lib/Web/WebStatus.svelte'
    import NotificationBell from 'src/lib/Notifications/NotificationBell.svelte'
    import { isMenuOwnedBy, toggleMenu } from 'src/lib/UI/ContextMenu/contextMenu.svelte'
    import { characterShortcuts, chatPersona, createNewChat, matches, visibleCharacters } from '../data.svelte'
    import { nuState, setNavCollapsed } from '../nav.svelte'
    import { navShortcutLabel } from '../navRail'
    import { realmMode } from '../realmMode.svelte'
    import { settingsShortcuts } from '../settingsShortcuts'
    import Avatar from '../Avatar.svelte'
    import CharacterList from '../CharacterList.svelte'
    import SidebarRail from '../SidebarRail.svelte'
    import PluginButtons from '../PluginButtons.svelte'
    import SyncStatus from '../SyncStatus.svelte'
    import ChatEntries from './ChatEntries.svelte'
    import StoryPanel from './StoryPanel.svelte'
    import type { WorkspaceLayout } from './navigation'
    import logo from '../../../../branding/logo/icon.svg'

    let { mode, drawer, onPick }: { mode: WorkspaceLayout, drawer: boolean, onPick: () => void } = $props()
    const t = $derived(language.newUi)
    const config = $derived(newUiLayouts[mode])
    const assistant = $derived(config.panel === 'assistant')
    const title = $derived(config[DBState.db.language === 'ko' ? 'ko' : 'en'])
    const chara = $derived(DBState.db.characters[$selectedCharID])
    const persona = $derived(chatPersona())
    const recent = $derived(characterShortcuts(mode === 'gemini' ? 3 : 2))
    const rail = $derived(mode === 'cyberpunk' || mode === 'orbit')
    const PanelIcon = $derived(config.panel === 'book' ? BookOpenIcon :
        config.panel === 'files' || mode === 'retro' ? FolderIcon :
        config.panel === 'contacts' || mode === 'pixel' ? UsersIcon :
        mode === 'cyberpunk' ? RadioIcon : mode === 'orbit' ? OrbitIcon : mode === 'abyss' ? WavesIcon :
        mode === 'film' ? FilmIcon : mode === 'comic' ? LibraryBigIcon : mode === 'future' ? TramFrontIcon : CompassIcon)
    let directory = $state(false)
    let searching = $state(false)
    let query = $state('')
    let more = $state<HTMLButtonElement>()
    const directoryOpen = $derived(directory || (!chara && !assistant))
    // On the start page each shortcut continues the last open chat of a
    // different character. Do not load archived or placeholder chat bodies.
    const history = $derived(assistant && !chara ? visibleCharacters()
        .filter(c => c.last > 0)
        .sort((a, b) => b.last - a.last)
        .map(c => {
            const owner = DBState.db.characters[c.index]
            return { ...c, chat: owner.chats[owner.chatPage]?.name || t.untitledChat }
        })
        .filter(c => matches(c.chat, query) || matches(c.name, query))
        .slice(0, 50) : [])
    const closeTitle = $derived(drawer ? t.closePanel : t.collapseSidebar + ' (' + navShortcutLabel() + ')')

    function reset() {
        directory = false
        searching = false
        query = ''
    }
    function finish() {
        reset()
        settingsOpen.set(false)
        nuState.charEdit = false
        onPick()
    }
    function switchCharacter(index: number) {
        changeChar(index)
        finish()
    }
    function place(realm: boolean) {
        deselectCharacter()
        nuState.realmOpen = realm
        nuState.mobileTab = realm ? 'realm' : 'home'
        finish()
    }
    function search() {
        if (!chara && !assistant) {
            nuState.paletteOpen = true
            return
        }
        directory = false
        query = ''
        searching = !searching
    }
    function add() {
        if (!chara) { directory = true; return }
        createNewChat(finish)
    }
    function options(event: MouseEvent) {
        const route = (id: SettingsRouteValue) => { openSettings(id); onPick() }
        toggleMenu(event.currentTarget as HTMLElement, [
            { id: 'settings', icon: SettingsIcon, label: t.settings, onSelect: () => { settingsOpen.set(true); onPick() } },
            { id: 'home', icon: HouseIcon, label: t.home, onSelect: () => place(false) },
            realmMode.enabled && { id: 'realm', icon: GlobeIcon, label: t.realm, onSelect: () => place(true) },
            { id: 'palette', icon: SearchIcon, label: t.commandPalette, shortcut: 'Ctrl+K', onSelect: () => { nuState.paletteOpen = true } },
            { type: 'separator' },
            ...settingsShortcuts.map(s => ({ id: 'shortcut-' + s.route, label: s.label(), icon: s.icon, onSelect: () => route(s.route) })),
        ], { label: t.settingsMore, source: event.detail ? 'button' : 'keyboard' })
    }
    function focusSearch(input: HTMLInputElement) { input.focus() }
</script>

{#snippet collapse()}
    <button class="nu-btn nu-btn-icon" data-nu-nav-toggle aria-expanded="true" title={closeTitle} aria-label={closeTitle}
        onclick={() => drawer ? onPick() : setNavCollapsed(true)}>
        {#if drawer}<XIcon size={19} />{:else if mode === 'gemini'}<MenuIcon size={21} />{:else}<PanelLeftCloseIcon size={18} />{/if}
    </button>
{/snippet}
{#snippet find()}
    <button class="nu-btn nu-btn-icon" title={t.chatTitleSearch} aria-label={t.chatTitleSearch} data-nu-history-search
        aria-expanded={searching} onclick={search}><SearchIcon size={19} /></button>
{/snippet}
{#snippet tools()}
    <button class="nu-btn nu-nav-options" class:nu-btn-icon={mode !== 'gemini'} bind:this={more}
        data-nu-nav-options title={t.settingsMore} aria-label={t.settingsMore} aria-haspopup="menu"
        aria-expanded={isMenuOwnedBy(more ?? null)} onclick={options}>
        <SettingsIcon size={19} />{#if mode === 'gemini'}<span class="nu-row-title">{t.settingsMore}</span>{/if}
    </button>
{/snippet}

{#if rail}
    <SidebarRail embedded {onPick} onCharacter={reset} />
{/if}
<div class="nu-workspace" data-panel={config.panel}>
    <div class="nu-nav-head">
        {#if directory && (chara || assistant)}
            <button class="nu-btn nu-btn-icon" title={t.back} aria-label={t.back} onclick={reset}><ArrowLeftIcon size={19} /></button>
            <strong class="nu-row-title">{t.characters}</strong>
            <span class="nu-spacer"></span>
            {@render collapse()}
        {:else if mode === 'gemini'}
            {@render collapse()}
            <span class="nu-spacer"></span>
            <PluginButtons variant="menu" {onPick} />
            {@render find()}
        {:else}
            <button class="nu-btn nu-go-home" title={t.home} aria-label={t.home} onclick={() => place(false)}>
                {#if mode === 'gpt'}<img src={logo} alt="" />
                {:else}
                    <PanelIcon size={19} />
                    <strong class="nu-row-title">{title}</strong>
                {/if}
            </button>
            <span class="nu-spacer"></span>
            <PluginButtons variant="menu" {onPick} />
            {#if !assistant}{@render find()}{/if}
            {@render collapse()}
        {/if}
    </div>
    {#if searching && !directoryOpen}
        <div class="nu-history-search">
            <label class="nu-field">
                <SearchIcon size={16} aria-hidden="true" />
                <input type="search" use:focusSearch bind:value={query} placeholder={t.searchChats} aria-label={t.searchChats}
                    onkeydown={e => { if (e.key === 'Escape') reset() }} />
            </label>
            <button class="nu-btn nu-btn-icon" title={t.closePanel} aria-label={t.closePanel} onclick={reset}><XIcon size={16} /></button>
        </div>
    {/if}
    {#if directoryOpen}
        <CharacterList onPick={finish} autofocus={directory} />
    {:else if mode === 'gemini' || mode === 'gpt'}
        <div class="nu-ai-nav nu-scroll">
            {#if !searching}
                <button class="nu-row" data-nu-new-chat onclick={add}>
                    <SquarePenIcon size={18} />{t.newChat}
                </button>
                {#if mode === 'gpt'}
                    <button class="nu-row" data-nu-history-search onclick={search}><SearchIcon size={18} />{t.chatTitleSearch}</button>
                {/if}
                <button class="nu-row" data-nu-directory onclick={() => directory = true}>
                    <UsersIcon size={18} />{mode === 'gemini' ? t.allCharacters : t.characters}
                </button>
                {#if realmMode.enabled}
                    <button class="nu-row" onclick={() => place(true)}><CompassIcon size={18} />{t.realm}</button>
                {/if}
                {#if recent.length}
                    <button class="nu-group-label nu-ai-group" onclick={() => directory = true}>
                        {mode === 'gemini' ? t.characters : t.recent}<ChevronRightIcon size={14} />
                    </button>
                {/if}
                {#each recent as c (c.chaId)}
                    <button class="nu-row nu-ai-character" data-cha-id={c.chaId} title={c.name} onclick={() => switchCharacter(c.index)}>
                        <Avatar image={c.image} name={c.name} />
                        <span class="nu-row-title">{c.name}</span>
                    </button>
                {/each}
            {/if}
            <div class="nu-group-label">{searching ? t.searchChats : title}</div>
            {#if chara}
                <ChatEntries {mode} {query} onPick={finish} />
            {:else}
                {#each history as c (c.chaId)}
                    <button class="nu-row" title={c.name + ' · ' + c.chat} data-nu-continue={c.chaId} onclick={() => switchCharacter(c.index)}>
                        <span class="nu-row-title">{c.chat}</span>
                    </button>
                {:else}
                    <div class="nu-empty">{query ? t.noMatchChats : t.noRecent}</div>
                {/each}
            {/if}
        </div>
    {:else}
        {#key chara.chaId}
            <StoryPanel {mode} {query} {searching} {add} {switchCharacter} onPick={finish} browse={() => directory = true} />
        {/key}
    {/if}
    <div class="nu-nav-foot">
        {#if mode === 'gemini'}
            {@render tools()}
        {:else if mode === 'gpt'}
            <button class="nu-btn nu-profile" title={language.persona} onclick={() => { openSettings(SettingsRoute.Persona); onPick() }}>
                <Avatar image={persona.image} name={persona.name} />
                <span class="nu-row-title">{persona.name || language.persona}</span>
            </button>
        {:else}
            <button class="nu-btn nu-btn-icon" title={t.home} aria-label={t.home} onclick={() => place(false)}><HouseIcon size={18} /></button>
            <button class="nu-btn nu-btn-icon" title={t.allCharacters} aria-label={t.allCharacters} aria-pressed={directory}
                data-nu-directory onclick={() => { directory = !directory; searching = false; query = '' }}><UsersIcon size={18} /></button>
        {/if}
        <span class="nu-spacer"></span>
        {#if standaloneWeb}<WebStatus compact/>{:else}<SyncStatus compact />{/if}
        <NotificationBell variant="newui" />
        {#if mode !== 'gemini'}{@render tools()}{/if}
    </div>
</div>
