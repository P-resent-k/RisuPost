<script lang="ts">
    import { ArrowUpIcon, PlusIcon, SearchIcon, UsersIcon } from '@lucide/svelte'
    import { language } from 'src/lang'
    import { DBState, openCharacterManager } from 'src/ts/stores.svelte'
    import { addCharacter, changeChar } from 'src/ts/characters'
    import { matches, visibleCharacters } from '../data.svelte'
    import Avatar from '../Avatar.svelte'

    const gemini = $derived(DBState.db.newUiNavigation === 'gemini')
    const t = $derived(language.newUi)
    const all = $derived(visibleCharacters().sort((a, b) => b.last - a.last))
    let query = $state('')
    const results = $derived((query ? all.filter(c => matches(c.name, query)) : all).slice(0, query ? 12 : 5))
    function pick() {
        const first = results[0]
        if (first) changeChar(first.index)
    }
</script>

<section class="nu-start" aria-labelledby="nu-start-title">
    <h1 id="nu-start-title">
        {#if gemini && DBState.db.username}<span>{t.greetUser(DBState.db.username)}</span>{/if}
        {t.welcomeTitle}
    </h1>
    <form class="nu-start-search" onsubmit={e => { e.preventDefault(); pick() }}>
        <button class="nu-btn nu-btn-icon" type="button" title={t.addCharacter} aria-label={t.addCharacter}
            onclick={() => addCharacter()}><PlusIcon size={21} /></button>
        <input type="search" bind:value={query} aria-label={t.searchCharacters} placeholder={t.searchCharacters} />
        <button class="nu-btn nu-btn-icon" type="submit" disabled={!results.length} title={t.continueChat} aria-label={t.continueChat}>
            {#if gemini}<SearchIcon size={19} />{:else}<ArrowUpIcon size={20} />{/if}
        </button>
    </form>
    <div class="nu-start-picks">
        {#each results as c (c.chaId)}
            <button class="nu-btn" data-cha-id={c.chaId} data-name={c.name} title={c.name} onclick={() => changeChar(c.index)}>
                <Avatar image={c.image} name={c.name} /><span class="nu-row-title">{c.name}</span>
            </button>
        {:else}
            <span class="nu-faint">{query ? t.noMatch(query) : t.noCharacters}</span>
        {/each}
        <button class="nu-btn" title={t.characterManager} aria-label={t.characterManager} onclick={() => openCharacterManager.set(true)}>
            <UsersIcon size={17} />
        </button>
    </div>
</section>
