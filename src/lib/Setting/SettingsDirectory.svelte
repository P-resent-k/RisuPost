<script lang="ts">
    import {
        AccessibilityIcon,
        ActivityIcon,
        CogIcon,
        MonitorIcon,
        RefreshCwIcon,
        Sailboat,
        AppWindowIcon,
        BookOpenTextIcon,
        BotIcon,
        BrainIcon,
        ChevronDownIcon,
        ChevronRightIcon,
        CodeIcon,
        ContactIcon,
        FileBoxIcon,
        FlaskConicalIcon,
        HardDriveIcon,
        HeartIcon,
        HouseIcon,
        ImageIcon,
        ImagesIcon,
        KeyboardIcon,
        LanguagesIcon,
        LayersIcon,
        MonitorSmartphoneIcon,
        PackageIcon,
        PaletteIcon,
        PinIcon,
        SearchIcon,
        ServerIcon,
        Settings2Icon,
        ScrollTextIcon,
        TruckIcon,
        Volume2Icon,
        WandSparklesIcon,
        ArrowDownToLineIcon,
        Clock3Icon
    } from '@lucide/svelte'
    import { untrack } from 'svelte'
    import { language } from 'src/lang'
    import { DBState, SettingsMenuIndex, additionalSettingsMenu } from 'src/ts/stores.svelte'
    import { SettingsRoute as R } from 'src/ts/routing'
    import { standaloneWeb } from 'src/ts/web/standalone'
    import { isLite } from 'src/ts/lite'
    import { supportDialogOpen, supportEnabled } from 'src/ts/support'
    import PluginDefinedIcon from '../Others/PluginDefinedIcon.svelte'

    let {
        mode,
        search,
        phone,
        appShell,
        developer,
        narrow
    }: {
        mode: 'menu' | 'home' | 'path' | 'previous'
        search: () => void
        phone: boolean
        appShell: boolean
        developer: boolean
        narrow: boolean
    } = $props()
    const ko = $derived(DBState.db.language === 'ko')
    const t = (a: string, b: string) => (ko ? a : b)
    type Link = { id: number; label: string; icon: typeof BotIcon; hint: string }
    function link(id: number, label: string, icon: typeof BotIcon, hint = ''): Link {
        return { id, label, icon, hint }
    }
    const groups = $derived.by(() => {
        const full = !$isLite
        return [
            {
                name: t('AI와 대화', 'AI & conversation'),
                key: 'ai',
                items: full
                    ? [
                          link(
                              R.ChatBot,
                              language.chatBot,
                              BotIcon,
                              t('모델 연결, API 키, 응답 길이', 'Provider, API key and response length')
                          ),
                          link(R.ModelPreset, language.modelPresetMenu, FileBoxIcon),
                          link(R.PromptPreset, language.promptPresetMenu, ScrollTextIcon),
                          link(R.LongTermMemory, t('장기 기억 · Hypa', 'Memory · Hypa'), BrainIcon),
                          link(R.OtherBots, language.otherBots, WandSparklesIcon),
                          link(R.SetupBundle, language.setupBundle.title, LayersIcon)
                      ]
                    : []
            },
            {
                name: t('이야기와 창작', 'Story & creation'),
                key: 'stories',
                items: full
                    ? [
                          link(
                              R.Stories,
                              t('읽기와 이야기 도구', 'Reading & story tools'),
                              BookOpenTextIcon,
                              t('이북, 비주얼노벨, 위키, 교정, 문단 수정', 'Reader, visual novel, wiki and editing')
                          ),
                          link(
                              R.Illustration,
                              ko
                                  ? '삽화'
                                  : DBState.db.language === 'ja'
                                    ? '挿絵'
                                    : ['cn', 'zh-Hant'].includes(DBState.db.language)
                                      ? '插画'
                                      : 'Illustration',
                              ImageIcon,
                              t('이미지 모델, 태그, 인물 참조', 'Image model, tags and references')
                          ),
                          link(R.InlayImageGallery, language.playground.inlayImageGallery, ImagesIcon),
                          link(R.Persona, language.persona, ContactIcon),
                          link(R.Module, language.modules, PackageIcon),
                          link(R.Plugin, language.plugin, CodeIcon)
                      ]
                    : []
            },
            {
                name: t('화면과 조작', 'Appearance & controls'),
                key: 'interface',
                items: [
                    ...(full
                        ? [
                              link(
                                  R.Display,
                                  language.display,
                                  PaletteIcon,
                                  t('테마, 글씨 크기, 말풍선', 'Theme, font size and bubbles')
                              ),
                              link(
                                  R.Accessibility,
                                  language.accessibility,
                                  AccessibilityIcon,
                                  t('편집, 스크롤, 사이드바', 'Editing, scrolling and sidebar')
                              ),
                              link(R.SoundAndNotification, language.soundAndNotification, Volume2Icon)
                          ]
                        : []),
                    link(R.Hotkey, language.hotkey, KeyboardIcon),
                    link(R.Language, language.language, LanguagesIcon)
                ]
            },
            {
                name: t('데이터와 기기', 'Data & devices'),
                key: 'data',
                items: [
                    ...(full
                        ? [
                              link(
                                  R.Transfer,
                                  t('원클릭 이사', 'Bring your chats'),
                                  ArrowDownToLineIcon,
                                  t('다른 리스에서 원하는 대화만 가져오기', 'Choose conversations from another Risu')
                              )
                          ]
                        : []),
                    ...(standaloneWeb || full || phone
                        ? [
                              link(
                                  R.DeviceSync,
                                  standaloneWeb
                                      ? t('저장 · 백업 · 동기화', 'Storage · backup · sync')
                                      : language.deviceSync.title,
                                  MonitorSmartphoneIcon,
                                  t('기기 연결과 저장 위치', 'Connect devices and manage storage')
                              )
                          ]
                        : []),
                    ...(!standaloneWeb ? [link(R.Migration, language.migration, TruckIcon)] : []),
                    ...(appShell ? [link(R.AppShell, language.appShell.title, AppWindowIcon)] : []),
                    ...(!standaloneWeb && full
                        ? [
                              link(R.RemoteAccess, language.remoteAccess, ServerIcon),
                              link(R.System, language.system, HardDriveIcon)
                          ]
                        : [])
                ]
            },
            {
                name: t('고급 및 지원', 'Advanced & support'),
                key: 'advanced',
                items: full
                    ? [
                          link(R.Advanced, language.advancedSettings, Settings2Icon),
                          ...(developer ? [link(R.DevPanel, 'Dev Panel', FlaskConicalIcon)] : [])
                      ]
                    : []
            }
        ].filter((g) => g.items.length)
    })
    const links = $derived(groups.flatMap((g) => g.items))
    const route = $derived(
        $SettingsMenuIndex === R.Prompt ? R.ChatBot : $SettingsMenuIndex === 32 ? R.DeviceSync : $SettingsMenuIndex
    )
    const group = $derived(groups.find((g) => g.items.some((item) => item.id === route)))
    const active = $derived(links.find((i) => i.id === route))
    function readList(key: string): number[] {
        try {
            const ids: unknown = JSON.parse(localStorage.getItem('risupost.settings.' + key) ?? '[]')
            return Array.isArray(ids) ? [...new Set(ids.filter(Number.isInteger))].slice(0, 24) : []
        } catch {
            return []
        }
    }
    function setList(key: string, ids: number[]) {
        try {
            localStorage.setItem('risupost.settings.' + key, JSON.stringify(ids))
        } catch {
            /* session only */
        }
        window.dispatchEvent(new Event('risupost:settings-list'))
    }
    let pins = $state(readList('pins'))
    let history = $state(readList('recent'))
    const selectLinks = (ids: number[]) => ids.map((id) => links.find((i) => i.id === id)).filter(Boolean)
    const pinned = $derived(selectLinks(pins))
    const recent = $derived(selectLinks(history.filter((v) => !pins.includes(v))).slice(0, 4))
    const quick = $derived(selectLinks([R.ChatBot, R.Stories, R.Display, R.Transfer, R.Accessibility, R.Illustration]))
    const mobileLinks = $derived(quick.filter((item) => !pins.includes(item.id)).slice(0, 4))
    const home = $derived(route === R.SettingsHome || route === -1)
    $effect(() => {
        window.addEventListener('risupost:settings-list', sync)
        return () => window.removeEventListener('risupost:settings-list', sync)
    })
    function sync() {
        pins = readList('pins')
        history = readList('recent')
    }
    $effect(() => {
        if (mode !== 'path' || !active) return
        const id = active.id
        untrack(() => {
            const arr = readList('recent')
            if (arr[0] !== id) setList('recent', [id, ...arr.filter((k) => k !== id)].slice(0, 6))
        })
    })
    function toggle(id: number) {
        const ids = pins.includes(id) ? pins.filter((k) => k !== id) : [...pins, id]
        setList('pins', ids)
        pins = ids
    }
    let folded = $state<string[]>([])
    $effect(() => {
        const key = group?.key
        if (key)
            untrack(() => {
                folded = folded.filter((k) => k !== key)
            })
    })
    const moreIds: number[] = [R.OtherBots, R.InlayImageGallery, R.SoundAndNotification, R.Hotkey, R.Advanced]
    const moreKey = 'risupost.settings.moreOpen'
    let moreOpen = $state(
        (() => {
            try {
                return localStorage.getItem(moreKey) === '1'
            } catch {
                return false
            }
        })()
    )
    function toggleMore() {
        moreOpen = !moreOpen
        try {
            localStorage.setItem(moreKey, moreOpen ? '1' : '0')
        } catch {}
    }
    $effect(() => {
        if (mode === 'previous' && moreIds.includes(route)) moreOpen = true
    })
    const previousIcons: Record<number, typeof BotIcon> = {
        [R.Display]: MonitorIcon,
        [R.Illustration]: PaletteIcon,
        [R.DeviceSync]: standaloneWeb ? HardDriveIcon : RefreshCwIcon,
        [R.System]: CogIcon,
        [R.RemoteAccess]: MonitorSmartphoneIcon,
        [R.OtherBots]: Sailboat,
        [R.InlayImageGallery]: ImageIcon,
        [R.Advanced]: ActivityIcon
    }
</script>

{#snippet row(item: Link, detailed = false)}
    {@const Icon = item.icon}
    <button
        type="button"
        class="place"
        class:detailed
        aria-current={route === item.id ? 'page' : undefined}
        onclick={() => {
            $SettingsMenuIndex = item.id
        }}
    >
        <Icon size={detailed ? 21 : 17} aria-hidden="true" />
        <span
            >{item.label}{#if detailed && item.hint}<small>{item.hint}</small>{/if}</span
        >
        {#if detailed || narrow}<ChevronRightIcon size={15} aria-hidden="true" />{/if}
    </button>
{/snippet}

{#snippet previousTitle(label: string, first = false)}
    <div class="text-xs text-textcolor2 px-1 font-semibold" class:mt-3={!first} class:mt-1={first}>{label}</div>
{/snippet}

{#snippet previousLinks(ids: number[])}
    {#each selectLinks(ids) as item (item.id)}
        {@const Icon = previousIcons[item.id] ?? item.icon}
        <button
            type="button"
            class="flex gap-2 items-center hover:text-textcolor"
            class:text-textcolor={route === item.id}
            class:text-textcolor2={route !== item.id}
            aria-current={route === item.id ? 'page' : undefined}
            onclick={() => {
                $SettingsMenuIndex = item.id
            }}
        >
            <Icon aria-hidden="true" />
            <span>{item.id === R.LongTermMemory ? 'Hypa' : item.label}</span>
        </button>
    {/each}
{/snippet}

{#if mode === 'previous'}
    <nav class="previous-directory" aria-label={language.settings}>
        <button
            type="button"
            class="flex items-center gap-2 border border-darkborderc hover:border-borderc rounded-md px-2 py-1.5 text-textcolor2 transition-colors"
            onclick={search}
        >
            <SearchIcon size={16} aria-hidden="true" />
            <span class="text-sm">{language.searchSettingsPlaceholder}</span>
        </button>
        {#if !$isLite}
            {@render previousTitle(language.uiPolish.settingsGroupAi, true)}
            {@render previousLinks([R.ChatBot, R.ModelPreset, R.PromptPreset, R.SetupBundle])}
            {@render previousTitle(language.longTermMemory)}
            {@render previousLinks([R.LongTermMemory])}
            {@render previousTitle(language.uiPolish.settingsGroupCharacter)}
            {@render previousLinks([R.Persona, R.Module, R.Plugin])}
        {/if}
        {@render previousTitle(language.uiPolish.settingsGroupScreen, $isLite)}
        {@render previousLinks([R.Display, R.Illustration, R.Stories, R.Accessibility, R.Language])}
        {@render previousTitle(language.uiPolish.settingsGroupData)}
        {@render previousLinks([R.DeviceSync, R.AppShell, R.System, R.Transfer, R.Migration, R.RemoteAccess])}
        {#if !$isLite && $supportEnabled}
            <button
                type="button"
                class="flex gap-2 items-center text-textcolor2 hover:text-textcolor"
                onclick={() => supportDialogOpen.set(true)}
            >
                <HeartIcon aria-hidden="true" /><span>{language.support}</span>
            </button>
        {/if}
        {@render previousLinks([R.DevPanel])}
        <button
            type="button"
            class="mt-3 flex gap-1 items-center text-textcolor2 hover:text-textcolor font-semibold text-xs"
            aria-expanded={moreOpen}
            onclick={toggleMore}
        >
            <ChevronRightIcon size={14} class="transition-transform {moreOpen ? 'rotate-90' : ''}" />
            <span>{language.uiPolish.settingsGroupMore}</span>
        </button>
        {#if moreOpen}{@render previousLinks(moreIds)}{/if}
        {#if !$isLite && additionalSettingsMenu.length}
            <hr class="border-darkborderc my-2" />
            <span class="text-textcolor2 text-xs ml-1">{language.plugin}</span>
            {#each additionalSettingsMenu as menu}
                <button
                    type="button"
                    class="flex gap-2 items-center text-textcolor2 hover:text-textcolor"
                    onclick={() => menu.callback()}
                >
                    <PluginDefinedIcon ico={menu} className="w-5 h-5 shrink-0" /><span>{menu.name}</span>
                </button>
            {/each}
        {/if}
    </nav>
{:else if mode === 'menu'}
    <nav class="directory" class:narrow aria-label={language.settings}>
        {#if narrow || !home}
            <button class="lookup" type="button" onclick={search}
                ><SearchIcon size={17} aria-hidden="true" />{language.searchSettingsPlaceholder}</button
            >
        {/if}
        {#if narrow && !pinned.length && !recent.length && mobileLinks.length}
            <div class="mobile-quick" aria-label={t('자주 찾는 설정', 'Quick access')}>
                {#each mobileLinks as item (item.id)}
                    {@const Icon = item.icon}
                    <button
                        type="button"
                        onclick={() => {
                            $SettingsMenuIndex = item.id
                        }}
                    >
                        <Icon size={18} aria-hidden="true" />
                        {item.id === R.Stories ? t('이야기 도구', 'Story tools') : item.label}
                    </button>
                {/each}
            </div>
        {/if}
        {#if !narrow}
            {@render row(link(R.SettingsHome, t('설정 홈', 'Overview'), HouseIcon))}
        {/if}
        {#if pinned.length}
            <div class="caption"><PinIcon size={13} />{t('고정', 'Pinned')}</div>
            {#each pinned as item (item.id)}{@render row(item)}{/each}
        {/if}
        {#if narrow && recent.length}
            <div class="caption"><Clock3Icon size={13} />{t('최근 설정', 'Recent')}</div>
            <div class="recents">
                {#each recent as item (item.id)}{@render row(item)}{/each}
            </div>
        {/if}
        {#each groups as g (g.key)}
            <button
                type="button"
                class="caption"
                aria-expanded={!folded.includes(g.key)}
                onclick={() =>
                    (folded = folded.includes(g.key) ? folded.filter((k) => k !== g.key) : [...folded, g.key])}
            >
                {g.name}<ChevronDownIcon size={14} aria-hidden="true" />
            </button>
            {#if !folded.includes(g.key)}
                {#each g.items as item (item.id)}{@render row(item)}{/each}
                {#if g.key === 'advanced' && $supportEnabled}
                    <button type="button" class="place" onclick={() => supportDialogOpen.set(true)}
                        ><HeartIcon size={17} />{language.support}</button
                    >
                {/if}
            {/if}
        {/each}
        {#if !$isLite && additionalSettingsMenu.length}
            <div class="caption">{language.plugin}</div>
            {#each additionalSettingsMenu as menu}
                <button type="button" class="place" onclick={() => menu.callback()}
                    ><PluginDefinedIcon ico={menu} className="w-5 h-5 shrink-0" /><span>{menu.name}</span></button
                >
            {/each}
        {/if}
    </nav>
{:else if mode === 'path' && group && active}
    {@const label = pins.includes(route) ? t('고정 해제', 'Unpin') : t('설정에 고정', 'Pin page')}
    <div class="crumb">
        <button
            type="button"
            onclick={() => {
                $SettingsMenuIndex = narrow ? -1 : R.SettingsHome
            }}>{language.settings}</button
        >
        <ChevronRightIcon size={14} aria-hidden="true" /><span>{group.name}</span>
        <button
            type="button"
            class="pin"
            title={label}
            aria-label={label}
            aria-pressed={pins.includes(route)}
            onclick={() => toggle(route)}><PinIcon size={16} /></button
        >
        {#if narrow}<button type="button" aria-label={language.searchSettingsPlaceholder} onclick={search}
                ><SearchIcon size={17} /></button
            >{/if}
    </div>
{:else if mode === 'home'}
    <section class="overview">
        <h2>{t('설정', 'Settings')}</h2>
        <button class="lookup" type="button" onclick={search}
            ><SearchIcon size={19} />{t(
                '모델, 테마, 단축키 등 설정 검색',
                'Search for a model, theme, shortcut…'
            )}</button
        >
        <h3>{t('자주 찾는 설정', 'Quick access')}</h3>
        <div class="quick">
            {#each quick as item (item.id)}{@render row(item, true)}{/each}
        </div>
        {#if recent.length}
            <h3>{t('최근에 열어 본 설정', 'Recently viewed')}</h3>
            <div class="recents">
                {#each recent as item (item.id)}{@render row(item)}{/each}
            </div>
        {/if}
        <p>
            <PinIcon size={15} />{t(
                '설정 화면 위의 핀을 누르면 메뉴 맨 위에서 바로 열 수 있어요.',
                'Pin any page to the top of the settings menu.'
            )}
        </p>
    </section>
{/if}

<style>
    .previous-directory {
        display: flex;
        flex-direction: column;
        flex: none;
        gap: 0.5rem;
    }
    .previous-directory button {
        cursor: pointer;
        text-align: start;
    }
    .previous-directory span {
        overflow-wrap: anywhere;
    }
    .previous-directory :global(svg),
    .previous-directory :global(img) {
        flex-shrink: 0;
    }
    .directory,
    .overview,
    .crumb {
        --ink: var(--risu-theme-textcolor);
        --dim: color-mix(in srgb, var(--ink) 70%, transparent);
        --edge: color-mix(in srgb, var(--ink) 13%, transparent);
        --tone: color-mix(in srgb, var(--risu-theme-primary) 66%, var(--ink));
        --tint: color-mix(in srgb, var(--risu-theme-primary) 13%, transparent);
        color: var(--ink);
        font-size: 14px;
        line-height: 1.45;
        word-break: keep-all;
        overflow-wrap: anywhere;
    }
    button {
        display: flex;
        align-items: center;
        gap: 10px;
        text-align: start;
        cursor: pointer;
        border-radius: 9px;
        min-width: 0;
        transition:
            background 0.12s,
            color 0.12s;
    }
    button:focus-visible {
        outline: 2px solid var(--tone);
        outline-offset: -2px;
    }
    button:hover {
        background: color-mix(in srgb, var(--ink) 6%, transparent);
        color: var(--ink);
    }
    button :global(svg),
    .crumb :global(svg),
    p :global(svg) {
        flex: none;
    }
    .directory {
        display: flex;
        flex-direction: column;
        gap: 2px;
        padding: 0 2px 20px;
    }
    .directory > * {
        flex-shrink: 0;
    }
    .place {
        padding: 8px 11px;
        min-height: 37px;
        color: color-mix(in srgb, var(--ink) 86%, transparent);
    }
    .place span {
        flex: 1;
        min-width: 0;
    }
    .place :global(svg) {
        color: var(--dim);
    }
    .place[aria-current],
    .pin[aria-pressed='true'] {
        color: var(--tone);
        background: var(--tint);
        font-weight: 670;
    }
    .place[aria-current] :global(svg) {
        color: inherit;
    }
    .lookup {
        width: 100%;
        border: 1px solid var(--edge);
        background: var(--risu-theme-bgcolor);
        padding: 11px;
        color: var(--dim);
        font-size: 13px;
        margin-bottom: 10px;
    }
    .directory .lookup {
        position: sticky;
        top: -1px;
        z-index: 1;
        box-shadow: 0 -6px 0 var(--risu-theme-darkbg);
    }
    .caption {
        display: flex;
        align-items: center;
        gap: 6px;
        color: var(--dim);
        font-size: 12px;
        font-weight: 650;
        margin: 12px 0 2px;
        padding: 7px 11px;
    }
    button.caption {
        justify-content: space-between;
    }
    .caption[aria-expanded='false'] :global(svg) {
        transform: rotate(-90deg);
    }
    .mobile-quick {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 8px;
        margin-block: 3px 8px;
    }
    .mobile-quick button {
        min-height: 50px;
        padding: 9px 11px;
        gap: 9px;
        border: 1px solid var(--edge);
        font-size: 14px;
        font-weight: 600;
    }
    .mobile-quick :global(svg) {
        color: var(--tone);
    }
    .narrow .place {
        min-height: 46px;
        font-size: 15px;
    }
    .narrow .caption {
        border-top: 1px solid var(--edge);
        border-radius: 0;
        padding-top: 15px;
    }
    .crumb {
        display: flex;
        align-items: center;
        gap: 4px;
        margin: 0 0 6px;
        color: var(--dim);
        font-size: 12px;
    }
    .crumb button {
        min-height: 36px;
        padding: 0 8px;
    }
    .crumb button:first-child {
        margin-inline-start: -8px;
    }
    .crumb .pin {
        margin-inline-start: auto;
    }
    .overview {
        container-type: inline-size;
    }
    .overview h2 {
        font-size: 26px;
        font-weight: 700;
        margin: 12px 0 20px;
    }
    .overview .lookup {
        font-size: 15px;
        padding: 15px;
        border-radius: 13px;
        background: color-mix(in srgb, var(--ink) 4%, transparent);
    }
    .overview h3 {
        font-size: 15px;
        font-weight: 650;
        margin: 30px 0 12px;
    }
    .quick {
        display: grid;
        gap: 12px;
        grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    .detailed {
        min-height: 92px;
        gap: 14px;
        border: 1px solid var(--edge);
        padding: 16px;
        font-size: 15px;
        font-weight: 650;
        color: var(--ink);
        border-radius: 14px;
    }
    .detailed:hover {
        border-color: var(--tone);
        background: var(--tint);
    }
    .detailed :global(svg:first-child) {
        color: var(--tone);
    }
    .detailed small {
        display: block;
        font-weight: 400;
        color: var(--dim);
        font-size: 12px;
        margin-top: 4px;
    }
    .recents {
        display: flex;
        flex-wrap: wrap;
        gap: 7px;
    }
    .recents .place {
        border: 1px solid var(--edge);
        font-size: 13px;
        min-height: 36px;
    }
    p {
        display: flex;
        gap: 8px;
        align-items: center;
        font-size: 13px;
        color: var(--dim);
        margin: 26px 0;
    }
    @container (max-width:470px) {
        .quick {
            grid-template-columns: 1fr;
        }
        .detailed {
            min-height: 74px;
        }
    }
</style>
