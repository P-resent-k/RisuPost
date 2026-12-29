<script lang="ts">
    import { standaloneWeb } from "src/ts/web/standalone"
    import WebStatus from "src/lib/Web/WebStatus.svelte"
    import { ChevronDownIcon, GlobeIcon, HomeIcon, PanelLeftCloseIcon, SearchIcon, SettingsIcon } from '@lucide/svelte'
    import { language } from 'src/lang'
    import { DBState, selectedCharID, settingsOpen } from 'src/ts/stores.svelte'
    import { openSettings, SettingsRoute } from 'src/ts/routing'
    import { chatPersona } from './data.svelte'
    import Avatar from './Avatar.svelte'
    import ChannelList from './ChannelList.svelte'
    import WorkspaceNav from './layouts/WorkspaceNav.svelte'
    import { normalizeNavigation } from 'src/ts/gui/newUiLayouts'
    import { deselectCharacter } from 'src/ts/characters'
    import logoIcon from '../../../branding/logo/icon.svg'
    import CharacterList from './CharacterList.svelte'
    import SyncStatus from './SyncStatus.svelte'
    import PluginButtons from './PluginButtons.svelte'
    import SettingsShortcuts from './SettingsShortcuts.svelte'
    import NotificationBell from '../Notifications/NotificationBell.svelte'
    import { nuState, setNavCollapsed } from './nav.svelte'
    import { realmMode } from './realmMode.svelte'
    import SidebarRail from './SidebarRail.svelte'
    import { navShortcutLabel } from './navRail'

    interface Props {
        drawer?: boolean
        onPick?: () => void
    }
    let { drawer = false, onPick = () => {} }: Props = $props()

    // Wide windows can fold the navigator to an icon rail (0.7.5); the drawer never does.
    const rail = $derived(!drawer && nuState.navCollapsed)
    const navigation = $derived(normalizeNavigation(DBState.db.newUiNavigation))
    const channels = $derived(!rail && navigation === 'channels')
    const chara = $derived(DBState.db.characters[$selectedCharID])
    const persona = $derived(chatPersona())
    let browsing = $state(false)
    function showChannels() {
        browsing = false
        nuState.charEdit = false
    }
    function pickCharacter() {
        if (channels) showChannels()
        onPick()
    }
</script>

<nav class="nu-nav nu-chrome" class:nu-nav-drawer={drawer} class:nu-nav-rail={rail} class:nu-nav-channels={channels} aria-label={language.newUi.characters}>
    {#if rail}
    <SidebarRail />
    {:else if navigation !== 'channels' && navigation !== 'standard'}
        {#key navigation}
            <WorkspaceNav mode={navigation} {drawer} {onPick} />
        {/key}
    {:else}
    {#if channels}
        <SidebarRail embedded {onPick} onCharacter={showChannels} />
    {/if}
    <div class="nu-nav-head">
        {#if channels && chara}
        <button class="nu-btn nu-channel-switch" title={browsing ? language.newUi.textChannels : language.newUi.characters}
            aria-expanded={browsing} onclick={() => browsing = !browsing}>
            <span class="nu-row-title">{browsing ? language.newUi.characters : chara.name}</span>
            <ChevronDownIcon size={16} aria-hidden="true" />
        </button>
        {:else}
        <span class="nu-brand">
            <img class="nu-logo" src={logoIcon} alt="" aria-hidden="true" />
            RisuPost
        </span>
        {/if}
        <span class="nu-spacer"></span>
        <button class="nu-btn nu-btn-icon" title={language.newUi.commandPalette + ' (Ctrl+K)'} aria-label={language.newUi.commandPalette}
            onclick={() => nuState.paletteOpen = true}>
            <SearchIcon size={18} />
        </button>
        {#if !drawer}
            <button class="nu-btn nu-btn-icon" data-nu-nav-toggle aria-expanded="true"
                title={`${language.newUi.collapseSidebar} (${navShortcutLabel()})`} aria-label={language.newUi.collapseSidebar}
                onclick={() => setNavCollapsed(true)}>
                <PanelLeftCloseIcon size={18} />
            </button>
        {/if}
    </div>
    <div class="nu-list" style="padding-bottom:var(--nu-s-2)">
        {#if !channels}
        <button class="nu-row" aria-current={$selectedCharID < 0 && !$settingsOpen && !nuState.realmOpen ? 'true' : undefined}
            onclick={() => { deselectCharacter(); settingsOpen.set(false); nuState.realmOpen = false; onPick() }}>
            <HomeIcon size={16} aria-hidden="true" />
            <span class="nu-row-title">{language.newUi.home}</span>
        </button>
        {#if realmMode.enabled}
            <button class="nu-row" aria-current={$selectedCharID < 0 && !$settingsOpen && nuState.realmOpen ? 'true' : undefined}
                onclick={() => { deselectCharacter(); settingsOpen.set(false); nuState.realmOpen = true; onPick() }}>
                <GlobeIcon size={16} aria-hidden="true" />
                <span class="nu-row-title">{language.newUi.realm}</span>
            </button>
        {/if}
        {/if}
        <SettingsShortcuts {onPick} />
        <PluginButtons {onPick} />
    </div>
    {#if channels && chara && !browsing}
        {#key chara.chaId}<ChannelList {onPick} />{/key}
    {:else}
        <CharacterList onPick={pickCharacter} />
    {/if}
    <div class="nu-nav-foot">
        {#if channels}
            <button class="nu-btn nu-channel-persona" title={language.persona} onclick={() => { openSettings(SettingsRoute.Persona); onPick() }}>
                <Avatar image={persona.image} name={persona.name} />
                <span class="nu-row-title">{persona.name || language.persona}</span>
            </button>
        {/if}
        {#if standaloneWeb}<WebStatus compact/>{:else}<SyncStatus compact />{/if}
        <NotificationBell variant="newui" />
        <span class="nu-spacer"></span>
        <button class="nu-btn nu-btn-icon" title={language.newUi.settings} aria-label={language.newUi.settings} aria-pressed={$settingsOpen}
            onclick={() => { settingsOpen.set(true); onPick() }}>
            <SettingsIcon size={18} />
        </button>
    </div>
    {/if}
</nav>
