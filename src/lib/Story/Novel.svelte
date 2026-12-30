<script lang="ts" module>
    const unsent = new Map<string, string>()
</script>

<script lang="ts">
    import { onMount, tick, untrack } from 'svelte'
    import {
        ArrowLeftIcon,
        ArrowRightIcon,
        BookOpenIcon,
        ChevronLeftIcon,
        ChevronRightIcon,
        EyeOffIcon,
        FastForwardIcon,
        HistoryIcon,
        LayoutGridIcon,
        MessageCircleIcon,
        MoreHorizontalIcon,
        PauseIcon,
        PlayIcon,
        SendIcon,
        Settings2Icon,
        SlidersHorizontalIcon,
        SquareIcon,
        XIcon
    } from '@lucide/svelte'
    import { DBState } from 'src/ts/stores.svelte'
    import { withShownScope } from 'src/ts/process/generationPin'
    import { getUserIcon } from 'src/ts/util'
    import { studioModel } from 'src/ts/postTools/model'
    import { assist, submodel } from 'src/ts/story/assist'
    import { inlineIllustrations } from 'src/ts/postTools/illustrations'
    import { anchor, sameSource } from 'src/ts/story/passages'
    import { prefs, preferences, stages } from 'src/ts/story/preferences'
    import { composerStatus, inChat, openMode, storyBack } from 'src/ts/story/navigation'
    import {
        splitBeats,
        spoken,
        beatIndex,
        namedChoices,
        sceneHint,
        type StageImage as Picture,
        type StageOverride,
        type Beat
    } from 'src/ts/story/novel'
    import { boundaries } from 'src/ts/story/pagination'
    import type { Desk } from 'src/ts/story/desk'
    import Interlude from './Interlude.svelte'
    import StageImage from './StageImage.svelte'
    import './novel.css'
    let { desk }: { desk: Desk } = $props()
    const ko = $derived(desk.ko)
    const t = (a: string, b: string) => (ko ? a : b)
    const shelf = $derived(desk.shelf),
        char = $derived(desk.char),
        chat = $derived(desk.chat),
        lines = $derived(desk.lines)
    const beats = $derived(splitBeats(lines))
    let at = $state(
        untrack(() =>
            beatIndex(
                beats,
                desk.focus,
                desk.page.spot?.offset ?? (desk.page.at == null ? shelf.mark.cursor?.offset : 0) ?? 0
            )
        )
    )
    let page = $state<'design' | 'adjust' | 'history' | 'options' | 'reply' | 'model' | 'swipe' | 'source' | ''>('')
    let audition = $state<number>()
    const style = $derived(audition ?? shelf.data.stage ?? $prefs.stage)
    const b = $derived(beats[at] ?? beats.at(-1))
    const item = $derived(chat.message[b.line.at])
    const spot = $derived(anchor(b.line, b.offset))
    const last = $derived(at === beats.length - 1)
    const currentPrefs = $derived(shelf.data.direction ?? {})
    let changes = $state<StageOverride>({})
    const direction = $derived(page === 'adjust' ? changes : (currentPrefs[b.token] ?? {}))
    const actor = $derived(direction.name ?? b.actor)
    const narration = $derived(!actor && b.narration)
    const label = $derived(actor || (narration ? t('지문', 'Narration') : t('화자 미정', 'Unnamed speaker')))
    const emotion = $derived(char.emotionImages?.filter((pair) => pair?.[1]) ?? [])
    const backgrounds = $derived(
        char.additionalAssets?.filter(
            (a) => /\.(png|jpe?g|webp|avif)$/i.test(a[0]) || /^(?:png|jpe?g|webp|avif)$/i.test(a[2])
        ) ?? []
    )
    const people = $derived.by(() => {
        const map = new Map<string, string>()
        if (String(char.type) === 'group') {
            const ids = (char as unknown as { characters: string[] }).characters
            for (const member of DBState.db.characters) {
                if (ids?.includes(member?.chaId) && member.name)
                    map.set(member.name, map.has(member.name) ? '' : member.image)
            }
        } else map.set(char.name, char.image)
        const name = DBState.db.username || t('나', 'Me')
        map.set(name, map.has(name) ? '' : withShownScope(getUserIcon))
        return map
    })
    const prior = $derived(beats.slice(Math.max(0, at - 4), at))
    function nameFor(row: Beat) {
        return currentPrefs[row.token]?.name ?? row.actor
    }
    function picture(row: Beat, options: StageOverride = currentPrefs[row.token] ?? {}): Picture {
        if (!row || DBState.db.hideAllImages || options.art === 'none') return
        const match = inlineIllustrations(chat, chat.message[row.line.at]).find(
            (art) =>
                art.paragraph === row.line.paragraph || (!art.paragraph && lines[row.index + 1]?.at !== row.line.at)
        )
        if (match && options.art !== 'cast') return { art: match }
        if (options.art === 'scene') return
        const who = options.name ?? row.actor
        const asset = emotion.find(([name]) => name === options.face)?.[1] || (who && people.get(who))
        if (asset) return { asset, person: true }
    }
    const art = $derived(picture(b, direction))
    const back = $derived(!DBState.db.hideAllImages && backgrounds.find((a) => a[0] === direction.background)?.[1])
    const partner = $derived(prior.findLast((p) => nameFor(p) && nameFor(p) !== actor))
    const players = $derived.by(() => {
        const arr = partner && actor ? [partner, b] : [b]
        return arr.sort((a, c) => Number(a.line.role === 'char') - Number(c.line.role === 'char'))
    })
    const clues = $derived(prior.filter((p) => picture(p)?.art).slice(-2))
    const replies = $derived(
        last
            ? namedChoices(
                  lines
                      .filter((p) => p.at === b.line.at)
                      .map((p) => p.text)
                      .join('\n')
              )
            : []
    )
    const status = $derived(composerStatus())
    const model = $derived(studioModel(chat, 'model'))
    const aux = $derived(submodel(chat))
    let auto = $state(false),
        hiding = $state(false),
        instant = $state(false),
        reduced = $state(false)
    let replay = $state<number>()
    let writing = $state(untrack(() => unsent.get(shelf.key) || ''))
    let working = $state(false),
        retry = $state(''),
        message = $state('')
    let count = $state(0)
    let request: AbortController
    let reading = $state<HTMLElement>()
    let confirmNew = $state(false)
    let sameName = $state(false)
    const speech = $derived(spoken(b))
    const remaining = $derived(!instant && $prefs.vnMotion && !reduced && $prefs.vnSpeed > 0 && count < speech.length)
    const copy = $derived(remaining ? speech.slice(0, count) : speech)
    const took = $derived(!!status?.draft.trim() || !!status?.files)
    function followTrack(node: HTMLElement) {
        // Keep the active line in view even with a large reader font.
        const frame = requestAnimationFrame(() => (node.scrollTop = node.scrollHeight))
        return { destroy: () => cancelAnimationFrame(frame) }
    }
    function panel(value: typeof page) {
        if (page === 'model') request?.abort()
        audition = undefined
        if (value) {
            instant = true
            auto = false
            hiding = false
        }
        if (value === 'adjust') {
            changes = { ...currentPrefs[b.token] }
            sameName = false
        }
        confirmNew = false
        page = value
    }
    function saveScene() {
        const next = { ...currentPrefs, [b.token]: { ...changes } }
        if (sameName && b.actor) {
            for (const other of beats.slice(0, at)) {
                if (other.actor === b.actor && !next[other.token] && changes.name)
                    next[other.token] = { name: changes.name }
            }
        }
        shelf.change({ direction: next })
        panel('')
    }
    function move(i: number, log = true) {
        if (!beats[i]) return
        at = i
        const row = beats[i]
        if (log) shelf.note(row.line, row.offset, false)
        instant = false
        count = 0
        message = ''
        if (reading) reading.scrollTop = 0
    }
    function advance() {
        if (hiding) {
            hiding = false
            return
        }
        if (page || working) return
        if (remaining) {
            instant = true
            return
        }
        if (reading && reading.scrollHeight > reading.clientHeight + reading.scrollTop + 3) {
            reading.scrollBy({ top: Math.max(30, reading.clientHeight - 22), behavior: 'instant' })
            return
        }
        shelf.read([
            { p: b.line, start: b.offset, end: b.offset + b.text.length, last: beats[at + 1]?.line.at !== b.line.at }
        ])
        if (last) {
            if (auto) {
                auto = false
                return
            }
            panel('reply')
        } else move(at + 1)
    }
    function goBack() {
        if (hiding) hiding = false
        else if (page) panel('')
        else storyBack()
    }
    function skip() {
        auto = false
        const stop = beats.findIndex((row, n) => n > at && row.line.at > desk.end)
        if (b.line.at <= desk.end) move(stop >= 0 ? stop : beats.length - 1)
    }
    function key(e: KeyboardEvent) {
        if (
            e.isComposing ||
            e.metaKey ||
            e.altKey ||
            e.ctrlKey ||
            page ||
            e.repeat ||
            e.target instanceof HTMLTextAreaElement
        )
            return
        if ((e.key === ' ' || e.key === 'Enter') && (e.target as Element)?.closest('button')) return
        if ([' ', 'Enter', 'ArrowRight', 'ArrowLeft', 'h', 'H'].includes(e.key)) {
            e.preventDefault()
            e.stopImmediatePropagation()
            if (e.key === 'ArrowLeft') {
                auto = false
                move(at - 1)
            } else if (e.key.toLowerCase() === 'h') {
                auto = false
                hiding = !hiding
            } else advance()
        }
    }
    $effect(() => {
        const beat = b,
            delay = $prefs.vnSpeed
        if (!beat || !delay || instant || !$prefs.vnMotion || reduced || page) return
        const stops = boundaries(spoken(beat))
        let n = 0
        const timer = setInterval(() => {
            if (document.hidden) return
            count = stops[++n]
            if (n === stops.length - 1) clearInterval(timer)
        }, delay)
        return () => clearInterval(timer)
    })
    $effect(() => {
        if (!auto || page || remaining || status?.busy || message || working || writing || took) return
        const time = Math.min(30000, $prefs.vnWait * 1000 + b.text.length * 28)
        const timer = setTimeout(() => {
            if (!document.hidden) advance()
        }, time)
        return () => clearTimeout(timer)
    })
    onMount(() => {
        const mq = matchMedia('(prefers-reduced-motion: reduce)')
        const change = () => (reduced = mq.matches)
        const back = (e: Event) => {
            if (page || hiding) {
                e.preventDefault()
                goBack()
            }
        }
        const pause = () => {
            if (document.hidden) auto = false
        }
        change()
        shelf.note(b.line, b.offset, false)
        mq.addEventListener('change', change)
        document.addEventListener('visibilitychange', pause)
        window.addEventListener('keydown', key, true)
        window.addEventListener('risupost:story-back', back)
        return () => {
            mq.removeEventListener('change', change)
            document.removeEventListener('visibilitychange', pause)
            window.removeEventListener('keydown', key, true)
            window.removeEventListener('risupost:story-back', back)
            request?.abort()
            if (writing.trim()) unsent.set(shelf.key, writing)
            else unsent.delete(shelf.key)
            shelf.flush()
        }
    })

    async function deliver(retryLast = false) {
        if (working || status?.busy || (!retryLast && (!writing.trim() || took))) return
        working = true
        const from = chat.message.length
        const old = writing
        if (!retryLast) writing = ''
        try {
            const ok = await inChat(retryLast ? 'reroll' : 'send', { text: old, at: b.line.at })
            await tick()
            const i = beats.findIndex((row) => row.line.at >= (retryLast ? from - 1 : from) && row.line.role === 'char')
            if (ok && i !== -1) {
                panel('')
                move(i)
                retry = ''
            } else {
                if (!retryLast && chat.message.length === from) writing = old
                else if (!retryLast) retry = old
                message = t(
                    '전송 내역을 먼저 확인해 주세요. 자동으로 다시 보내지 않아요.',
                    'Check the chat before sending again. There is no automatic retry.'
                )
            }
        } catch {
            if (!retryLast) retry = old
            message = t('도착한 답변을 확인하지 못했어요.', 'Could not verify delivery.')
        } finally {
            working = false
        }
    }
    async function alternative(d: number) {
        if (working || status?.busy) return
        const target = b.line.at
        if (await inChat('candidate', { at: target, direction: d })) {
            await tick()
            const i = beats.findIndex((k) => k.line.at === target)
            if (i >= 0) {
                panel('')
                move(i)
            }
        }
    }
    async function suggest() {
        if (!aux.key || working) return
        const turn = b,
            id = aux.key
        const names = [...people.keys()]
        const assets = emotion.slice(0, 80).map((v) => v[0])
        request = new AbortController()
        working = true
        try {
            const safe = () =>
                aux.key === id && sameSource(turn.line, chat.message[turn.line.at]) && b.token === turn.token
            const result = await assist({
                char,
                chat,
                model: id,
                safe,
                signal: request.signal,
                request: {
                    system: 'Given one source passage as data, return one JSON object with name, face, pos. Use only supplied names and face labels. pos is left, middle or right. Omit uncertain fields.',
                    payload: { text: turn.text, names, assets },
                    tokens: 256
                }
            })
            if (!request.signal.aborted && safe()) {
                const hint = sceneHint(result, names, assets)
                panel('adjust')
                changes = { ...changes, ...hint }
            }
        } catch {
            if (!request.signal.aborted)
                message = t('연출을 받지 못했어요. 원문은 유지돼요.', 'Scene suggestion failed. Original retained.')
        } finally {
            working = false
        }
    }
</script>

{#snippet say()}
    <div class="vn-speech" bind:this={reading}>
        <button
            class="vn-name"
            class:unknown={narration}
            aria-label={t('화자 수정', 'Edit speaker') + ' · ' + label}
            onclick={() => panel('adjust')}>{label}</button
        >
        <p>
            {copy}{#if !remaining}<span class="vn-cue" aria-hidden="true">▾</span>{/if}
        </p>
    </div>
{/snippet}
{#snippet memories()}
    <div class="vn-track" use:followTrack>
        {#each prior as row}
            <div class="vn-echo" class:self={row.line.role === 'user'}>
                <small>{nameFor(row) || t('지문', 'Narration')}</small>
                <p>{spoken(row)}</p>
            </div>
        {/each}
        {@render say()}
    </div>
{/snippet}
{#snippet visual(pic: Picture, name: string, fit = false)}
    <div class="vn-art">
        {#if pic}<StageImage image={pic} {fit} {name} {ko} soften={!back && pic.person && fit && style !== 8} />
        {:else if !back}<Interlude compact stage={style} {name} number={b.line.at + 1} />{/if}
    </div>
{/snippet}

<div
    class="novel"
    class:bare={hiding}
    class:noMedia={!art && !back}
    class:still={reduced || !$prefs.vnMotion}
    data-stage={style + 1}
    data-position={direction.pos ?? 'middle'}
    style:--vn-size={$prefs.vnSize + 'px'}
    style:--vn-alpha={$prefs.vnOpacity / 100}
>
    <header class="vn-nav">
        <button onclick={goBack} aria-label={t('돌아가기', 'Back')}
            ><ChevronLeftIcon size={20} /><span>{desk.page.back ? t('돌아가기', 'Back') : t('채팅으로', 'Chat')}</span
            ></button
        >
        <strong>{chat.name || char.name}</strong>
        <button onclick={() => panel('design')} aria-label={t('모양', 'Styles')}
            ><LayoutGridIcon size={17} /><span>{stages[style][ko ? 0 : 1]}</span></button
        >
        <button onclick={() => panel('options')} aria-label={t('재생 설정', 'Playback settings')}
            ><Settings2Icon size={18} /></button
        >
    </header>
    <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
    <div
        class="vn-scene"
        onclick={(e) => {
            if (!getSelection()?.toString() && !(e.target as Element).closest('button')) advance()
        }}
    >
        {#if back}<div class="vn-back"><StageImage image={{ asset: back }} name="" {ko} /></div>{/if}
        {#if !art && !back && [0, 1, 3, 5, 8].includes(style) && !(style === 3 && partner && actor) && !(style === 8 && partner && people.get(nameFor(partner)))}
            <Interlude stage={style} name={chat.name || char.name} number={b.line.at + 1} />
        {/if}
        {#key b.token}
            {#if style === 2 || style === 4 || style === 9}
                <div class="vn-side">
                    {@render visual(art, label, !!art?.person)}
                    <div class="vn-caption">
                        <small>#{b.line.at + 1}</small><strong>{style === 2 ? chat.name : label}</strong>
                    </div>
                </div>
                {@render memories()}
            {:else if style === 3 && partner && actor}
                <div class="vn-faces">
                    {#each players as row}
                        {@const who = row === b ? label : nameFor(row)}
                        <div class="vn-face" class:focus={row === b}>
                            {@render visual(row === b ? art : picture(row), who)}
                            {#if row === b}{@render say()}{:else}
                                <div class="vn-speech">
                                    <div class="vn-name">{who}</div>
                                    <p>{spoken(row)}</p>
                                </div>
                            {/if}
                        </div>
                    {/each}
                </div>
            {:else if style === 6}
                <div class="vn-panels">
                    {#each clues as clue}
                        <div class="vn-inset">
                            {@render visual(picture(clue), nameFor(clue))}
                            <span>#{clue.line.at + 1}</span>
                        </div>
                    {/each}
                    <div class="vn-inset focus">
                        {@render visual(art, label)}
                        <span>#{b.line.at + 1}</span>
                    </div>
                </div>
                {@render say()}
            {:else if style === 7}
                {@render memories()}
            {:else}
                {#if style === 8 && !art?.art && !narration && direction.art !== 'none'}
                    <div class="vn-party">
                        {#each players as row}
                            {@const who = row === b ? label : nameFor(row)}
                            {@const pic =
                                row === b
                                    ? art
                                    : people.get(who)
                                      ? { asset: people.get(who), person: true }
                                      : undefined}
                            {#if pic}<div class:focus={row === b}>{@render visual(pic, who, true)}</div>{/if}
                        {/each}
                    </div>
                {:else if art}
                    {@render visual(art, label, style === 1 || !!art.person)}
                {/if}
                {@render say()}
            {/if}
        {/key}
    </div>
    <div class="vn-tools">
        {#if replay != null}<button
                onclick={() => {
                    move(replay)
                    replay = undefined
                }}><ArrowLeftIcon size={15} />{t('읽던 곳', 'Return')}</button
            >{/if}
        <button onclick={() => panel('history')} aria-label={t('기록', 'History')}
            ><HistoryIcon size={17} /><span>{t('기록', 'Log')}</span></button
        >
        <button class="vn-wide" disabled={b.line.at > desk.end} onclick={skip}
            ><FastForwardIcon size={16} />{t('읽은 곳만', 'Skip read')}</button
        >
        <button
            disabled={!!status?.busy || working || took || !!writing}
            aria-pressed={auto}
            onclick={() => (auto = !auto)}
            aria-label={t('자동 재생', 'Auto')}
        >
            {#if auto}<PauseIcon size={17} />{:else}<PlayIcon size={17} />{/if}<span>{t('자동', 'Auto')}</span>
        </button>
        <button onclick={() => panel('adjust')} aria-label={t('장면 조정', 'Scene')}
            ><SlidersHorizontalIcon size={17} /><span>{t('장면 조정', 'Scene')}</span></button
        >
        <button onclick={() => panel('source')} aria-label={t('더 보기', 'More')}
            ><MoreHorizontalIcon size={18} /></button
        >
        <div class="vn-spring"></div>
        <button
            disabled={!at || working}
            onclick={() => {
                auto = false
                move(at - 1)
            }}
            aria-label={t('이전', 'Previous')}><ChevronLeftIcon size={19} /></button
        >
        <small>{at + 1} / {beats.length}</small>
        <button class="vn-next" disabled={working} onclick={advance}>
            {#if last && !remaining}<MessageCircleIcon size={17} />{t('답장', 'Reply')}{:else}{t(
                    '다음',
                    'Next'
                )}<ChevronRightIcon size={18} />{/if}
        </button>
    </div>
    {#if page}
        <button class="vn-veil" aria-label={t('닫기', 'Close')} onclick={() => panel('')}></button>
        <aside class="vn-drawer story-ui">
            <div class="st-head">
                <div>
                    <h2>
                        {{
                            design: t('화면 모양', 'Stage designs'),
                            adjust: t('장면 조정', 'Direct this scene'),
                            history: t('기록', 'Log'),
                            options: t('재생 설정', 'Playback settings'),
                            source: t('원문과 이동', 'Source & navigation'),
                            model: t('보조 연출', 'Scene suggestion'),
                            reply: t('답장', 'Reply'),
                            swipe: t('답변 후보', 'Reply variants')
                        }[page]}
                    </h2>
                    <span>{chat.name} · #{b.line.at + 1} · ¶{b.line.paragraph}</span>
                </div>
                <button class="st-icon" aria-label={t('닫기', 'Close')} onclick={() => panel('')}
                    ><XIcon size={18} /></button
                >
            </div>
            <div class="st-scroll st-stack">
                {#if message}<p role="status" class="st-warning">{message}</p>{/if}
                {#if page === 'design'}
                    <div class="vn-presets">
                        {#each stages as pair, i}
                            <button aria-pressed={i === style} onclick={() => (audition = i)}>
                                <span class="vn-diagram" data-template={i + 1}><i></i><i></i><i></i></span>
                                <span>{pair[ko ? 0 : 1]}</span>
                            </button>
                        {/each}
                    </div>
                    <div class="st-row">
                        <button
                            onclick={() => {
                                preferences({ stage: style })
                                shelf.change({ stage: undefined })
                                panel('')
                            }}>{t('기기 기본으로', 'Set default')}</button
                        >
                        <button
                            class="st-primary"
                            onclick={() => {
                                shelf.change({ stage: style })
                                panel('')
                            }}>{t('이 채팅에 적용', 'Apply to chat')}</button
                        >
                    </div>
                {:else if page === 'adjust'}
                    <p class="st-quote">{b.text}</p>
                    <label
                        >{t('화자', 'Speaker')}<input
                            class="st-fill"
                            maxlength="60"
                            value={actor}
                            oninput={(e) => (changes.name = e.currentTarget.value)}
                        /></label
                    >
                    <div class="st-row">
                        {#each [...people.keys()] as name}
                            <button aria-pressed={name === actor} onclick={() => (changes.name = name)}>{name}</button>
                        {/each}
                        <button onclick={() => (changes.name = '')}>{t('이름 없음', 'Unnamed')}</button>
                    </div>
                    <label
                        >{t('그림', 'Art')}
                        <select
                            value={changes.art ?? 'auto'}
                            onchange={(e) => (changes.art = e.currentTarget.value as StageOverride['art'])}
                        >
                            <option value="auto">{t('현재 삽화 우선', 'Current art first')}</option><option value="cast"
                                >{t('인물 중심', 'Portrait')}</option
                            ><option value="scene">{t('삽화만', 'Scene only')}</option><option value="none"
                                >{t('숨기기', 'Hide')}</option
                            >
                        </select>
                    </label>
                    {#if emotion.length}
                        <label
                            >{t('표정', 'Expression')}<select
                                value={changes.face ?? ''}
                                onchange={(e) => {
                                    changes.face = e.currentTarget.value
                                    changes.art = 'cast'
                                }}
                            >
                                <option value="">{t('대표 이미지', 'Profile')}</option>
                                {#each emotion as pair}<option value={pair[0]}>{pair[0]}</option>{/each}
                            </select></label
                        >
                    {/if}
                    {#if backgrounds.length}
                        <label
                            >{t('배경', 'Backdrop')}<select
                                value={changes.background ?? ''}
                                onchange={(e) => (changes.background = e.currentTarget.value)}
                            >
                                <option value="">{t('기본', 'Default')}</option>
                                {#each backgrounds as pair}<option value={pair[0]}>{pair[0]}</option>{/each}
                            </select></label
                        >
                    {/if}
                    <div class="st-row">
                        {#each ['left', 'middle', 'right'] as const as pos, i}
                            <button aria-pressed={(changes.pos ?? 'middle') === pos} onclick={() => (changes.pos = pos)}
                                >{(ko ? ['왼쪽', '가운데', '오른쪽'] : ['Left', 'Center', 'Right'])[i]}</button
                            >
                        {/each}
                    </div>
                    {#if b.actor && changes.name && changes.name !== b.actor}
                        <label
                            ><input type="checkbox" bind:checked={sameName} />{t(
                                '앞에서 같은 화자도 수정',
                                'Also change this speaker in prior scenes'
                            )} · {beats.slice(0, at).filter((row) => row.actor === b.actor && !currentPrefs[row.token])
                                .length}</label
                        >
                    {/if}
                    <button onclick={() => panel('model')}
                        >{t('보조 모델로 연출 제안받기', 'Suggest with submodel')}</button
                    >
                    <div class="st-row">
                        <button onclick={() => (changes = {})}>{t('초기화', 'Reset')}</button><button
                            class="st-primary st-push"
                            onclick={saveScene}>{t('적용', 'Apply')}</button
                        >
                    </div>
                {:else if page === 'model'}
                    <div>{aux.label || t('보조 모델을 설정해 주세요.', 'Choose a submodel first.')}</div>
                    <p class="st-quote">{b.text}</p>
                    <p class="st-muted">
                        {t(
                            '이 문장, 인물 이름과 표정 목록을 한 번 보내요. 대사와 채팅은 바꾸지 않아요.',
                            'Send this line, cast names and expression labels once. Chat text stays intact.'
                        )}
                    </p>
                    <button class="st-primary" disabled={!aux.key || working} onclick={suggest}
                        >{working ? t('제안받는 중…', 'Waiting…') : t('한 번 요청', 'Request once')}</button
                    >
                {:else if page === 'history'}
                    {#each beats.slice(0, at + 1).reverse() as row, i}
                        <button
                            class="vn-line"
                            onclick={() => {
                                replay ??= at
                                move(at - i, false)
                                panel('')
                            }}
                        >
                            <small>#{row.line.at + 1} · {nameFor(row) || t('지문', 'Narration')}</small>{spoken(row)}
                        </button>
                    {/each}
                {:else if page === 'options'}
                    <label
                        >{t('글자 크기', 'Text size')}
                        {$prefs.vnSize}<input
                            type="range"
                            min="14"
                            max="36"
                            value={$prefs.vnSize}
                            oninput={(e) => preferences({ vnSize: +e.currentTarget.value })}
                        /></label
                    >
                    <label
                        >{t('글자 간격 시간', 'Typing delay')}
                        {$prefs.vnSpeed}ms<input
                            type="range"
                            min="0"
                            max="90"
                            step="5"
                            value={$prefs.vnSpeed}
                            oninput={(e) => preferences({ vnSpeed: +e.currentTarget.value })}
                        /></label
                    >
                    <label
                        >{t('자동 넘김', 'Auto delay')}
                        {$prefs.vnWait}s<input
                            type="range"
                            min="1"
                            max="12"
                            step=".5"
                            value={$prefs.vnWait}
                            oninput={(e) => preferences({ vnWait: +e.currentTarget.value })}
                        /></label
                    >
                    <label
                        >{t('대사창 농도', 'Panel opacity')}
                        {$prefs.vnOpacity}%<input
                            type="range"
                            min="60"
                            max="100"
                            value={$prefs.vnOpacity}
                            oninput={(e) => preferences({ vnOpacity: +e.currentTarget.value })}
                        /></label
                    >
                    <label
                        ><input
                            type="checkbox"
                            checked={!$prefs.vnMotion || reduced}
                            disabled={reduced}
                            onchange={(e) => preferences({ vnMotion: !e.currentTarget.checked })}
                        />{t('움직임 줄이기', 'Reduce motion')}</label
                    >
                    <button
                        onclick={() => {
                            panel('')
                            hiding = true
                        }}><EyeOffIcon size={16} />{t('그림만 보기 · 눌러서 복귀', 'Hide text · tap to return')}</button
                    >
                {:else if page === 'source'}
                    <p class="st-quote">{b.line.text}</p>
                    <button onclick={() => inChat('show', { spot })}>{t('채팅에서 원문 보기', 'Show in chat')}</button>
                    <button onclick={() => openMode({ mode: 'reader', spot }, spot)}
                        ><BookOpenIcon size={16} />{t('여기부터 이북으로', 'Read as ebook')}</button
                    >
                    <button
                        onclick={() => {
                            shelf.confirm(b.line.at)
                            panel('')
                        }}>{t('이 답변 끝까지 읽음', 'Mark this reply read')}</button
                    >
                    <button
                        onclick={() => {
                            panel('')
                            move(0)
                        }}>{t('처음부터', 'From the beginning')}</button
                    >
                    <button
                        disabled={b.line.at > desk.end}
                        onclick={() => {
                            panel('')
                            skip()
                        }}>{t('읽은 곳만 넘기기', 'Skip read sections')}</button
                    >
                    {#if last && b.line.role === 'char'}<button onclick={() => panel('swipe')}
                            >{t('답변 후보와 재생성', 'Variants and reroll')}</button
                        >{/if}
                {:else if page === 'swipe'}
                    <p>
                        {t(
                            '후보를 바꾸면 채팅에 표시되는 답변도 바뀌어요.',
                            'Changing variants also changes the active reply in chat.'
                        )}
                    </p>
                    {#if item.swipes?.length > 1}
                        <div class="st-row">
                            <button onclick={() => alternative(-1)}
                                ><ArrowLeftIcon size={16} />{t('이전 후보', 'Previous')}</button
                            >
                            {(item.swipeId ?? 0) + 1}/{item.swipes.length}<button onclick={() => alternative(1)}
                                >{t('다음 후보', 'Next')}<ArrowRightIcon size={16} /></button
                            >
                        </div>
                    {/if}
                    <button onclick={() => (confirmNew = true)}>{t('새 답변 받기', 'Request another answer')}</button>
                    {#if confirmNew}
                        <p class="st-warning">
                            {model.label} · {t('새 요청에 비용이 들 수 있어요.', 'A new request may incur costs.')}
                        </p>
                        <button class="st-primary" disabled={working || !model.id} onclick={() => deliver(true)}
                            >{t('재생성 요청', 'Confirm reroll')}</button
                        >
                    {/if}
                {:else if page === 'reply'}
                    <p class="st-quote">{b.text}</p>
                    <strong>{model.label || t('모델 연결 확인', 'Check model settings')}</strong>
                    <small
                        >{t('자동 삽화', 'Automatic art')} · {DBState.db.illustrationAuto?.length
                            ? t('설정에 따름', 'Per settings')
                            : t('꺼짐', 'Off')}</small
                    >
                    {#if took}
                        <p class="st-note">
                            {t(
                                '채팅에 쓰던 글이나 첨부가 있어요. 원래 입력창에서 이어서 보내세요.',
                                'Draft or attachments found. Continue in the original composer.'
                            )}
                        </p>
                        <button onclick={() => inChat('focus')}>{t('채팅에서 답하기', 'Reply in chat')}</button>
                    {:else if working || status?.busy}
                        <p role="status">{t('답변을 기다리는 중…', 'Waiting for a response…')}</p>
                        <button onclick={() => inChat('stop')}
                            ><SquareIcon size={16} />{t('생성 중지', 'Stop generation')}</button
                        >
                    {:else}
                        {#each replies as choice}<button onclick={() => (writing = choice)}>{choice}</button>{/each}
                        {#if retry}<button onclick={() => (writing = retry)}
                                >{t('보낸 문장 불러오기', 'Recover sent text')}</button
                            >{/if}
                        <textarea
                            rows="4"
                            bind:value={writing}
                            aria-label={t('답장', 'Reply')}
                            placeholder={t('다음 이야기를 이어 가세요…', 'Continue the story…')}
                        ></textarea>
                        <button
                            class="st-primary"
                            disabled={!writing.trim() || !model.id || writing.trim().startsWith('/')}
                            onclick={() => deliver()}><SendIcon size={16} />{t('보내기', 'Send')}</button
                        >
                        <button onclick={() => inChat('focus')}>{t('채팅으로', 'Back to chat')}</button>
                    {/if}
                {/if}
            </div>
        </aside>
    {/if}
</div>
