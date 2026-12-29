<script lang="ts">
    import type { Illustration } from 'src/ts/postTools/illustrations'
    import { paragraphText, sceneWords } from 'src/ts/postTools/sceneSources'
    import { openPostPanel } from 'src/ts/postTools/panel'
    import ArtImage from './ArtImage.svelte'

    let { items, ko, turn, root, text }: {
        items: Illustration[], ko: boolean, turn: number, root?: HTMLElement, text: string
    } = $props()
    const paragraphs = $derived(items.some(i => i.paragraph) ? paragraphText(text) : [])

    // Keep Svelte's own button and its listeners. The chat renderer can
    // replace all of its HTML at any time (translation, markdown, swipes).
    // Use a paragraph only if its correspondence is unambiguous. Never
    // interpolate image markup into message data or parsed chat HTML.
    function place(home: HTMLElement, params: { root?: HTMLElement, paragraph?: number, parts: string[] }) {
        const element = home.firstElementChild as HTMLButtonElement
        let observer: MutationObserver
        function position() {
            const { root: body, paragraph, parts } = params
            const expected = parts[paragraph - 1]
            if (body && expected) {
                const blocks = body.querySelectorAll(':scope > p')
                const block = blocks[paragraph - 1]
                if (blocks.length === parts.length && block && sceneWords(block.textContent) === sceneWords(expected)) {
                    if (block.nextElementSibling !== element) block.after(element)
                    return
                }
            }
            if (element.parentElement !== home) home.append(element)
        }
        function update(next: typeof params) {
            observer?.disconnect()
            params = next
            position()
            if (!params.root || !params.paragraph) return
            observer = new MutationObserver(position)
            observer.observe(params.root, { childList: true })
        }
        update(params)
        return {
            update,
            destroy() { observer?.disconnect(); element.remove() }
        }
    }
</script>

{#each items as item (item.ref)}
    <span class="post-slot" use:place={{ root, paragraph: item.paragraph, parts: paragraphs }}>
        <button type="button" class="post-inline-art"
            onclick={e => { e.stopPropagation(); openPostPanel('illustration', turn, undefined, { ref: item.ref }) }}
            aria-label={(ko ? '삽화 크게 보기' : 'View illustration') + (item.paragraph ? ' · ' + item.paragraph + (ko ? '문단' : '¶') : '')}>
            <ArtImage {item} {ko}/>
        </button>
    </span>
{/each}

<style>
    .post-slot { display:contents }
    .post-inline-art { display:block; width:min(100%,32rem); margin:1rem auto; padding:0; border:0; border-radius:10px; overflow:hidden; background:transparent; cursor:zoom-in }
    .post-inline-art :global(img) { margin:0 }
    .post-inline-art:focus-visible { outline:2px solid var(--risu-theme-primary); outline-offset:3px }
</style>
