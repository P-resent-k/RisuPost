<script lang="ts">
    import { standaloneWeb } from "src/ts/web/standalone"
    import SettingsDirectory from "./SettingsDirectory.svelte"
    import AssistantButton from 'src/lib/PostTools/AssistantButton.svelte'
    import { SettingsRoute as R } from 'src/ts/routing'
    import { CircleXIcon, XIcon, SparklesIcon, HistoryIcon, LayoutPanelLeftIcon } from "@lucide/svelte"
    import { uiMode } from '../NewUI/uiMode.svelte'
    import { language } from "src/lang";
    import DisplaySettings from "./Pages/DisplaySettings.svelte";
    import NotificationSoundSettings from "./Pages/NotificationSoundSettings.svelte";
    import MigrationSettings from "./Pages/MigrationSettings.svelte";
    import BotSettings from "./Pages/BotSettings.svelte";
    import ModelPresetSettings from "./Pages/Model/ModelPresetSettings.svelte";
    import PromptPresetSettings from "./Pages/PromptPresetSettings.svelte";
    import OtherBotSettings from "./Pages/OtherBotSettings.svelte";
    import PluginSettings from "./Pages/PluginSettings.svelte";
    import FilesSettings from "./Pages/FilesSettings.svelte";
    import AdvancedSettings from "./Pages/AdvancedSettings.svelte";
    import SystemSettings from "./Pages/SystemSettings.svelte";
    import { MobileGUI, SettingsMenuIndex, settingsOpen } from "src/ts/stores.svelte";
    import { DBState } from "src/ts/stores.svelte";
    import GlobalLoreBookSettings from "./Pages/GlobalLoreBookSettings.svelte";
    import Lorepreset from "./lorepreset.svelte";
    import GlobalRegex from "./Pages/GlobalRegex.svelte";
    import LanguageSettings from "./Pages/LanguageSettings.svelte";
    import AccessibilitySettings from "./Pages/AccessibilitySettings.svelte";
    import PersonaSettings from "./Pages/PersonaSettings.svelte";
    import MemorySettings from "./Pages/MemorySettings.svelte";
    import IllustrationSettingsPage from "./Pages/IllustrationSettingsPage.svelte";
    import PromptSettings from "./Pages/PromptSettings.svelte";
    import ModuleSettings from "./Pages/Module/ModuleSettings.svelte";
  import { isLite } from "src/ts/lite";
    import HotkeySettings from "./Pages/HotkeySettings.svelte";
    import InlayImageGallery from "./Pages/InlayImageGallery.svelte";
    import RemoteAccessSettings from "./Pages/RemoteAccessSettings.svelte";
    import ConnectionSettings from "./Pages/ConnectionSettings.svelte";
    import AppShellSettings from "./Pages/AppShellSettings.svelte";
    import SetupBundleSettings from "./Pages/SetupBundleSettings.svelte";
    import { appShellKind, fetchAppInfo } from "src/ts/native/shell";
    import DevPanel from "src/lib/_dev/DevPanel.svelte";
    import SettingsSearch from "./SettingsSearch.svelte";
    import { MediaQuery } from "svelte/reactivity";

    // Dev panel is opt-in via localStorage['risu-dev-panel']='1' in devtools.
    // Read once on mount — flag changes require reload. Gates both the menu
    // button below and the route render branch (SettingsMenuIndex === 99).
    const devPanelEnabled = typeof localStorage !== 'undefined'
        && localStorage.getItem('risu-dev-panel') === '1';

    let openLoreList = $state(false)
    let searchOpen = $state(false)
    let onboardingDismissed = $state((() => {
        try { return localStorage.getItem('risupost:onboardingDismissed') === '1' } catch { return false }
    })())
    function dismissOnboarding() {
        onboardingDismissed = true
        try { localStorage.setItem('risupost:onboardingDismissed', '1') } catch {}
    }
    const onboardingHasChars = $derived(
        (DBState.db.characters ?? []).some(c => c && !c.trashTime && c.chaId !== '§playground')
    )
    const onboardingHasModel = $derived(
        !!(DBState.db.openAIKey || DBState.db.claudeAPIKey || DBState.db.google?.accessToken || DBState.db.proxyKey || DBState.db.openrouterKey || DBState.db.nanogptKey || (DBState.db.customModels?.length ?? 0) > 0 || (DBState.db.modelPresets?.length ?? 0) > 0)
    )
    const showQuickOnboarding = $derived(
        !$isLite && !onboardingDismissed && (!onboardingHasChars || !onboardingHasModel)
    )
    // "App" page: only inside a native app shell whose server has the routes.
    const phone = appShellKind() === 'android' || appShellKind() === 'ios'
    let appShellAvailable = $state(false)
    if (appShellKind()) void fetchAppInfo().then((info) => { appShellAvailable = info !== null })

    // Reactive breakpoints: the raw window.innerWidth reads these replace were
    // evaluated outside Svelte's reactivity, so the layout never responded to
    // window resizes. Distinct thresholds — do not merge them.
    const wide900 = new MediaQuery('(min-width: 900px)')
    const wide700 = new MediaQuery('(min-width: 700px)')

    // Both menus use the same destinations, visibility checks and page
    // components. Switching layouts should never unmount a form in use.
    const layoutKey = 'risupost.settings.layout'
    let previous = $state((() => {
        try { return localStorage.getItem(layoutKey) === 'previous' } catch { return false }
    })())
    const previousStart = $derived($isLite ? R.Language : R.ChatBot)
    const layoutLabel = $derived(previous
        ? (DBState.db.language === 'ko' ? '새 설정 레이아웃으로 전환' : 'Switch to the new settings layout')
        : (DBState.db.language === 'ko' ? '예전 레이아웃으로 돌아가기' : 'Return to the previous layout'))
    function swapLayout() {
        previous = !previous
        try { localStorage.setItem(layoutKey, previous ? 'previous' : 'organized') } catch {}
        if ($SettingsMenuIndex === R.SettingsHome) {
            $SettingsMenuIndex = wide700.current && !$MobileGUI ? previousStart : -1
        }
    }
    $effect(() => {
        if (previous && $SettingsMenuIndex === R.SettingsHome) {
            $SettingsMenuIndex = wide700.current && !$MobileGUI ? previousStart : -1
        } else if ((previous ? wide700.current : wide900.current) && $SettingsMenuIndex === -1 && !$MobileGUI) {
            $SettingsMenuIndex = previous ? previousStart : R.SettingsHome
        }
    })
    // The hotkey page (15) renders at every width: it holds the touch
    // (multi-finger tap) settings, and hides its own keyboard list when narrow.


</script>
<div class="h-full w-full flex flex-col items-center rs-setting-cont" data-settings-layout={previous ? 'previous' : 'organized'} class:organized={!previous} class:classic-settings={uiMode.current==='classic' && !$MobileGUI} class:bg-bgcolor={$MobileGUI} class:setting-bg={!$MobileGUI}>
    {#if showQuickOnboarding}
        <div class:max-w-4xl={previous} class="w-full setting-setup shrink-0 px-3 sm:px-4 py-2 border-b border-darkborderc bg-darkbg z-20">
            <div class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/40 bg-primary/10 px-3 py-2 text-xs">
                <div class="flex items-center gap-2 min-w-0">
                    <SparklesIcon size={15} class="shrink-0 text-primary" />
                    <span class="font-semibold text-textcolor">{DBState.db.language === 'ko' ? '빠른 시작 체크리스트' : 'Quick Setup'}</span>
                    <button type="button" onclick={() => { $SettingsMenuIndex = 1 }} class="px-2 py-0.5 rounded-full border cursor-pointer transition-colors {onboardingHasModel ? 'border-emerald-500/50 text-emerald-400' : 'border-primary/50 text-textcolor hover:bg-primary/20'}">
                        {onboardingHasModel ? '✓ ' : '1. '}{DBState.db.language === 'ko' ? 'API/모델 설정' : 'Connect AI model'}
                    </button>
                    <button type="button" onclick={() => { $settingsOpen = false }} class="px-2 py-0.5 rounded-full border cursor-pointer transition-colors {onboardingHasChars ? 'border-emerald-500/50 text-emerald-400' : 'border-primary/50 text-textcolor hover:bg-primary/20'}">
                        {onboardingHasChars ? '✓ ' : '2. '}{DBState.db.language === 'ko' ? '캐릭터 추가' : 'Add character'}
                    </button>
                </div>
                <button type="button" onclick={dismissOnboarding} title={language.close} aria-label={language.close} class="p-1 rounded-md text-textcolor2 hover:text-textcolor cursor-pointer">
                    <XIcon size={14} />
                </button>
            </div>
        </div>
    {/if}
    <div class="flex-1 min-h-0 max-w-4xl w-full flex relative overflow-hidden rs-setting-cont-2">
        {#if (wide700.current && !$MobileGUI) || $SettingsMenuIndex === -1}
            <div class="flex h-full flex-col p-4 pt-8 gap-2 overflow-y-auto relative rs-setting-cont-3 shrink-0"
                class:w-full={!wide700.current || $MobileGUI}
                class:w-60={wide700.current && !$MobileGUI}
                class:bg-darkbg={!$MobileGUI} class:bg-bgcolor={$MobileGUI}
            >
                {#if uiMode.current === 'classic' && !$MobileGUI}
                    <AssistantButton />
                {/if}
                <button type="button" class="settings-layout" data-settings-layout-switch
                    onclick={swapLayout}
                    title={DBState.db.language === 'ko' ? '이 기기의 설정 화면만 변경합니다.' : 'Change only the settings screen on this device.'}>
                    {#if previous}<LayoutPanelLeftIcon size={16}/>{:else}<HistoryIcon size={16}/>{/if}
                    <span>{layoutLabel}</span>
                </button>
                <SettingsDirectory mode={previous ? 'previous' : 'menu'} search={()=>{ searchOpen=true }} {phone} appShell={appShellAvailable} developer={devPanelEnabled} narrow={!wide700.current || $MobileGUI}/>
                {#if !wide700.current && !$MobileGUI}
                    <button class="absolute top-2 right-2 hover:text-primary text-textcolor" onclick={() => {
                        settingsOpen.set(false)
                    }}> <CircleXIcon size={DBState.db.settingsCloseButtonSize} /> </button>
                {/if}
            </div>
        {/if}
        {#if (wide700.current && !$MobileGUI) || $SettingsMenuIndex !== -1}
            {#key $SettingsMenuIndex}
                <div class="grow py-6 px-4 bg-bgcolor flex flex-col text-textcolor overflow-y-auto relative rs-setting-cont-4 min-w-0 [scrollbar-gutter:stable]">
                    <div class="w-full max-w-2xl mx-auto flex flex-col">
                        {#if !previous && ($SettingsMenuIndex === R.SettingsHome || ($SettingsMenuIndex === -1 && wide700.current && !$MobileGUI))}
                            <SettingsDirectory mode="home" search={()=>{ searchOpen=true }} {phone} appShell={appShellAvailable} developer={devPanelEnabled} narrow={!wide700.current || $MobileGUI}/>
                        {:else if !previous}
                            <SettingsDirectory mode="path" search={()=>{ searchOpen=true }} {phone} appShell={appShellAvailable} developer={devPanelEnabled} narrow={!wide700.current || $MobileGUI}/>
                        {/if}
                        {#if $SettingsMenuIndex === 28 && !$isLite}
                            {#await import('../Story/StorySettings.svelte') then page}
                                <page.default/>
                            {/await}
                        {:else if $SettingsMenuIndex === 29 && !$isLite}
                            {#await import('../Transfer/TransferPage.svelte') then page}
                                <page.default/>
                            {/await}
                        {:else if standaloneWeb && [0, 21, 22, 30, 32].includes($SettingsMenuIndex)}
                            {#await import('../Web/WebStorage.svelte') then page}
                                <page.default/>
                            {:catch}
                                <p>{DBState.db.language === 'ko' ? '인터넷을 확인한 후 다시 열어 주세요.' : 'Check your connection and try again.'}</p>
                            {/await}
                        {:else if $SettingsMenuIndex === 0}
                            <MigrationSettings />
                        {:else if $SettingsMenuIndex === 1}
                            <BotSettings />
                        {:else if $SettingsMenuIndex === 2}
                            <OtherBotSettings />
                        {:else if $SettingsMenuIndex === 3}
                            <DisplaySettings />
                        {:else if $SettingsMenuIndex === 7}
                            <NotificationSoundSettings />
                        {:else if $SettingsMenuIndex === 4}
                            <PluginSettings />
                        {:else if $SettingsMenuIndex === 5}
                            <FilesSettings />
                        {:else if $SettingsMenuIndex === 6}
                            <AdvancedSettings />
                        {:else if $SettingsMenuIndex === 8}
                            <GlobalLoreBookSettings bind:openLoreList />
                        {:else if $SettingsMenuIndex === 9}
                            <GlobalRegex/>
                        {:else if $SettingsMenuIndex === 10}
                            <LanguageSettings/>
                        {:else if $SettingsMenuIndex === 11}
                            <AccessibilitySettings/>
                        {:else if $SettingsMenuIndex === 12}
                            <PersonaSettings/>
                        {:else if $SettingsMenuIndex === 24}
                            <MemorySettings/>
                        {:else if $SettingsMenuIndex === 27}
                            <IllustrationSettingsPage/>
                        {:else if $SettingsMenuIndex === 25}
                            <SetupBundleSettings/>
                        {:else if $SettingsMenuIndex === 14}
                            <ModuleSettings/>
                        {:else if $SettingsMenuIndex === 13}
                            <PromptSettings onGoBack={() => {
                                $SettingsMenuIndex = 1
                            }}/>
                        {:else if $SettingsMenuIndex === 15}
                            <HotkeySettings/>
                        {:else if $SettingsMenuIndex === 16}
                            <ModelPresetSettings/>
                        {:else if $SettingsMenuIndex === 17}
                            <PromptPresetSettings/>
                        {:else if $SettingsMenuIndex === 23}
                            <InlayImageGallery/>
                        {:else if $SettingsMenuIndex === 21}
                            <RemoteAccessSettings/>
                        {:else if $SettingsMenuIndex === 30 || ($SettingsMenuIndex === 32 && phone)}
                            <ConnectionSettings legacyPhone={$SettingsMenuIndex === 32}/>
                        {:else if $SettingsMenuIndex === 31 && appShellAvailable}
                            <AppShellSettings/>
                        {:else if $SettingsMenuIndex === 22}
                            <SystemSettings/>
                        {:else if $SettingsMenuIndex === 99 && devPanelEnabled}
                            <DevPanel/>
                        {/if}
                    </div>
            </div>
            {/key}
            {#if !$MobileGUI}
                <button class="absolute top-2 right-2 hover:text-primary text-textcolor" onclick={() => {
                    if(window.innerWidth >= 700){
                        settingsOpen.set(false)
                    }
                    else{
                        $SettingsMenuIndex = -1
                    }
                }}>
                    <CircleXIcon size={DBState.db.settingsCloseButtonSize} />
                </button>
            {/if}
        {/if}
    </div>
</div>
{#if openLoreList}
    <Lorepreset close={() => {openLoreList = false}} />
{/if}
<SettingsSearch bind:open={searchOpen} />
<style>
    .setting-bg{
        background: linear-gradient(to right, var(--risu-theme-darkbg) 50%, var(--risu-theme-bgcolor) 50%);

    }
    .settings-layout {
        display:flex; align-items:center; gap:8px; flex:none;
        width:100%; min-height:40px; padding:8px 10px;
        font-size:13px; line-height:1.4; text-align:start; word-break:keep-all;
        color:var(--risu-theme-textcolor);
        border-radius:9px; cursor:pointer;
        border:1px solid color-mix(in srgb,var(--risu-theme-textcolor) 16%,transparent);
        background:color-mix(in srgb,var(--risu-theme-textcolor) 4%,transparent);
    }
    .settings-layout :global(svg){flex:none;color:var(--risu-theme-textcolor2)}
    .settings-layout:hover,.settings-layout:focus-visible{
        background:color-mix(in srgb,var(--risu-theme-primary) 10%,transparent);
        border-color:var(--risu-theme-primary);
    }
    .organized .setting-setup,.organized .rs-setting-cont-2{max-width:1140px}
    .setting-setup>div>div{flex-wrap:wrap}
    .setting-setup>div{flex-wrap:nowrap}
    .setting-setup>div>button{flex:none}
    .organized .rs-setting-cont-3{padding:18px 14px 12px;scrollbar-width:thin;border-inline-end:1px solid color-mix(in srgb,var(--risu-theme-textcolor) 10%,transparent)}
    .organized .rs-setting-cont-3.w-60{width:clamp(222px,23vw,268px)}
    .organized .rs-setting-cont-4{padding:18px clamp(14px,3vw,42px) 44px}
    .organized .rs-setting-cont-4>div{max-width:740px}
    @media(max-width:699px){.organized .rs-setting-cont-4{padding:10px 16px 50px}.organized .rs-setting-cont-3{padding-top:14px}}
    .organized.classic-settings .rs-setting-cont-4{padding-inline-end:46px}
    @media(max-width:699px){.classic-settings .rs-setting-cont-3{padding-top:42px}}
</style>
