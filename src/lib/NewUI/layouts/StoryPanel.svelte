<script lang="ts">
    import { BookOpenIcon, ChevronDownIcon, ChevronRightIcon, FolderIcon, FolderOpenIcon, PlusIcon, UsersIcon } from '@lucide/svelte'
    import { language } from 'src/lang'
    import { DBState, selectedCharID } from 'src/ts/stores.svelte'
    import { newUiLayouts, type StoryLayout } from 'src/ts/gui/newUiLayouts'
    import { characterShortcuts, visibleCharacters } from '../data.svelte'
    import Avatar from '../Avatar.svelte'
    import ChatEntries from './ChatEntries.svelte'
    import { clockTime, itemNumber, lastLine } from './navigation'

    interface Props {
        mode: StoryLayout
        query: string
        searching: boolean
        add: () => void
        browse: () => void
        switchCharacter: (index: number) => void
        onPick: () => void
    }
    let { mode, query, searching, add, browse, switchCharacter, onPick }: Props = $props()
    const t = $derived(language.newUi)
    const config = $derived(newUiLayouts[mode])
    const panel = $derived(config.panel)
    const chara = $derived(DBState.db.characters[$selectedCharID])
    const subjects = $derived(visibleCharacters())
    const quick = $derived(characterShortcuts(mode === 'pixel' ? 4 : 5))
    const contacts = $derived([...subjects].sort((a,b) => b.last - a.last))
    const name = $derived(panel === 'book' ? t.volumes : t.history)
    let listChats = $state(false)
    let folded = $state(false)
</script>

{#snippet heading(label: string, count: number, action: () => void, expandable = false)}
    <div class="nu-index-heading">
        <button class="nu-btn" onclick={action} aria-expanded={expandable ? !folded : undefined}>
            <span class="nu-row-title">{label}</span><small>{count}</small>
            {#if expandable && !folded}<ChevronDownIcon size={14} />{:else}<ChevronRightIcon size={14} />{/if}
        </button>
        <button class="nu-btn nu-btn-icon" title={t.newChat} aria-label={t.newChat} data-nu-new-chat onclick={add}><PlusIcon size={17} /></button>
    </div>
{/snippet}
{#snippet subject()}
    <button class="nu-identity" data-nu-identity title={t.switchCharacter + ' · ' + chara?.name} onclick={browse}>
        <Avatar image={chara?.image} name={chara?.name} />
        <span class="nu-identity-title">
            <strong class="nu-row-title">{chara?.name}</strong>
            {#if panel === 'files' || panel === 'radio' || panel === 'route'}
                <small class="nu-row-title">{chara?.chats[chara.chatPage]?.name || t.untitledChat}</small>
            {/if}
        </span>
        <ChevronDownIcon size={16} />
    </button>
{/snippet}
{#snippet strip()}
    <div class="nu-picks" aria-label={t.characters} role="group">
        {#each quick as c (c.chaId)}
            <button title={c.name} aria-label={c.name} data-cha-id={c.chaId}
                aria-current={c.index === $selectedCharID ? 'true' : undefined} onclick={() => switchCharacter(c.index)}>
                <Avatar image={c.image} name={c.name} />
                {#if panel === 'party' || mode === 'everyday'}<span class="nu-row-title">{c.name}</span>{/if}
            </button>
        {/each}
    </div>
{/snippet}
{#snippet history()}
    <ChatEntries {mode} {query} {onPick} />
{/snippet}

<div class="nu-story nu-scroll">
    {#if searching}
        <div class="nu-group-label">{t.searchChats} · {chara?.name}</div>
        {@render history()}
    {:else if panel === 'contacts' || panel === 'shelf'}
        <div class="nu-index-heading">
            <button class="nu-btn" data-nu-list-switch onclick={() => listChats = !listChats}>
                {#if listChats}<UsersIcon size={16} />{t.characters}
                {:else}<BookOpenIcon size={16} /><span class="nu-row-title">{chara?.name} · {t.chats}</span>{/if}
                <ChevronRightIcon size={14} />
            </button>
            <button class="nu-btn nu-btn-icon" title={t.newChat} aria-label={t.newChat} data-nu-new-chat onclick={add}><PlusIcon size={17} /></button>
        </div>
        {#if listChats}
            {@render history()}
        {:else}
            {#if mode === 'everyday'}
                {@render strip()}
            {:else if mode === 'wasteland'}
                {@render subject()}
            {/if}
            <div class="nu-contacts" data-collection={panel}>
                {#each (panel === 'contacts' ? contacts : subjects) as c, i (c.chaId)}
                    {@const contact = DBState.db.characters[c.index]}
                    {@const active = c.index === $selectedCharID}
                    {@const last = contact?.chats[contact.chatPage]}
                    <button data-cha-id={c.chaId} title={c.name} aria-current={active ? 'true' : undefined}
                        onclick={() => { if (active) listChats = true; else switchCharacter(c.index) }}>
                        <Avatar image={c.image} name={c.name} />
                        <span class="nu-contact-info">
                            <strong class="nu-row-title">{c.name}</strong>
                            <small class="nu-row-title">{panel === 'shelf' ? last?.name || t.untitledChat : lastLine(last) || last?.name || t.emptyConversation}</small>
                        </span>
                        {#if panel === 'shelf'}
                            <span class="nu-contact-number">{itemNumber(i, mode)}</span>
                        {:else if last?.message?.at(-1)?.time}
                            <small class="nu-contact-time">{clockTime(last.message.at(-1)?.time)}</small>
                        {/if}
                    </button>
                {/each}
            </div>
        {/if}
    {:else if panel === 'tree'}
        {@render heading(t.characters, subjects.length, browse)}
        <div class="nu-tree">
            {#each subjects as c (c.chaId)}
                {@const active = c.index === $selectedCharID}
                <button data-cha-id={c.chaId} title={c.name} aria-expanded={active && !folded}
                    onclick={() => { if (active) folded = !folded; else switchCharacter(c.index) }}>
                    <span aria-hidden="true">{active && !folded ? '−' : '+'}</span>
                    {#if active && !folded}<FolderOpenIcon size={17} />{:else}<FolderIcon size={17} />{/if}
                    <span class="nu-row-title">{c.name}</span>
                </button>
                {#if active && !folded}{@render history()}{/if}
            {/each}
        </div>
    {:else}
        {#if panel === 'party'}
            {@render heading(mode === 'pixel' ? t.party : t.characters, subjects.length, browse)}
            {@render strip()}
            <div class="nu-index-label">{config[DBState.db.language === 'ko' ? 'ko' : 'en']} <span>{chara?.name}</span></div>
        {:else}
            {@render subject()}
            {#if mode === 'abyss'}{@render strip()}{/if}
            {@render heading(name, chara?.chats.length ?? 0, () => folded = !folded, true)}
        {/if}
        {#if !folded}
            {@render history()}
        {/if}
        {#if panel === 'book' || panel === 'files' || panel === 'route'}
            <button class="nu-browse-link" onclick={browse}>
                <UsersIcon size={15} />{t.allCharacters}<ChevronRightIcon size={14} />
            </button>
        {/if}
    {/if}
</div>
