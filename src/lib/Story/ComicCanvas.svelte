<script lang="ts">
    import { DBState } from 'src/ts/stores.svelte'
    import { paint, type PageIssue, type PageLook } from 'src/ts/story/ink'
    import { type Sheet, inPercent } from 'src/ts/story/comicLayout'
    import { between, copy, type Box } from 'src/ts/story/edition'
    import type { Placed } from 'src/ts/story/comicLayout'
    let {
        sheet,
        look,
        ko,
        active = '',
        letter = '',
        select,
        move,
        report,
        drop,
        editing = false
    }: {
        sheet: Sheet
        look: PageLook
        ko: boolean
        active?: string
        letter?: string
        editing?: boolean
        select?: (cut: string, letter?: string) => void
        move?: (id: string, letter: string, x: number, y: number) => void
        report?: (issues: PageIssue[]) => void
        drop?: (id: string, ref: string) => void
    } = $props()
    const t = (a: string, b: string) => (ko ? a : b)
    let root: HTMLDivElement, canvas: HTMLCanvasElement
    let hits = $state.raw<{ cut: string; placed: Placed }[]>([])
    let failure = $state(false)
    let visible = $state(false)
    let waiting = $state(true)
    let drag: { element: HTMLButtonElement; id: number; x: number; y: number }
    const hidden = $derived(DBState.db.hideAllImages)
    const description = $derived(sheet.frames.map((f) => f.cut.letters.map((l) => l.text).join(' ')).join(' · '))
    $effect(() => {
        if (!root) return
        if (!('IntersectionObserver' in window)) {
            visible = true
            return
        }
        const observer = new IntersectionObserver(([e]) => (visible = e.isIntersecting), { rootMargin: '480px' })
        observer.observe(root)
        return () => observer.disconnect()
    })
    $effect(() => {
        if (!canvas || !visible || hidden) {
            if (canvas) {
                canvas.width = canvas.height = 1
            }
            hits = []
            waiting = true
            return
        }
        const snapshot = copy(sheet)
        const options = { format: look.format, dots: look.dots, tone: look.tone, paper: look.paper }
        const controller = new AbortController()
        const buffer = document.createElement('canvas')
        failure = false
        const token = requestAnimationFrame(async () => {
            try {
                const data = await paint(buffer, snapshot, options, controller.signal, editing)
                if (controller.signal.aborted || !canvas) return
                canvas.width = buffer.width
                canvas.height = buffer.height
                canvas.getContext('2d').drawImage(buffer, 0, 0)
                hits = data.hits
                waiting = false
                report?.(data.issues)
            } catch {
                if (!controller.signal.aborted) failure = true
            } finally {
                buffer.width = buffer.height = 1
            }
        })
        return () => {
            controller.abort()
            cancelAnimationFrame(token)
        }
    })
    const position = (b: Box) => {
        const v = inPercent(b, sheet)
        return 'left:' + v.x + '%;top:' + v.y + '%;width:' + v.w + '%;height:' + v.h + '%'
    }
    function begin(e: PointerEvent, cut: string, id: string) {
        if (!move) return
        const element = e.currentTarget as HTMLButtonElement
        element.setPointerCapture(e.pointerId)
        drag = { element, id: e.pointerId, x: e.clientX, y: e.clientY }
        select?.(cut, id)
    }
    function dragTo(e: PointerEvent) {
        if (!drag || e.pointerId !== drag.id) return
        drag.element.style.transform = 'translate(' + (e.clientX - drag.x) + 'px,' + (e.clientY - drag.y) + 'px)'
    }
    function end(e: PointerEvent, id: string, placed: Placed) {
        if (!drag || e.pointerId !== drag.id) return
        const start = drag
        start.element.style.transform = ''
        drag = undefined
        const frame = sheet.frames.find((f) => f.cut.id === id)
        if (!frame || e.type === 'pointercancel') return
        const scale = sheet.w / root.getBoundingClientRect().width
        const safe = Math.round(Math.min(frame.box.w, frame.box.h) * 0.025)
        const dx = ((e.clientX - start.x) * scale) / Math.max(1, frame.box.w - placed.rect.w - 2 * safe)
        const dy = ((e.clientY - start.y) * scale) / Math.max(1, frame.box.h - placed.rect.h - 2 * safe)
        const x = (placed.rect.x - frame.box.x - safe) / Math.max(1, frame.box.w - placed.rect.w - 2 * safe)
        const y = (placed.rect.y - frame.box.y - safe) / Math.max(1, frame.box.h - placed.rect.h - 2 * safe)
        if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 2)
            move?.(id, placed.letter.id, between((x + dx) * 100, 0, 100), between((y + dy) * 100, 0, 100))
    }
</script>

<div class="comic-paper" bind:this={root} style:aspect-ratio={sheet.w + ' / ' + sheet.h}>
    <canvas bind:this={canvas} aria-label={description || t('만화', 'Comic')} aria-hidden={hidden}></canvas>
    {#if failure || hidden || waiting}
        <span
            >{hidden
                ? t('이미지 숨김', 'Images hidden')
                : failure
                  ? t('그림을 열 수 없어요', 'Unavailable')
                  : t('조판 중…', 'Composing…')}</span
        >
    {/if}
    {#if editing && !hidden}
        {#each sheet.frames as f, i}
            <button
                class="hit box"
                class:chosen={active === f.cut.id}
                style={position(f.box)}
                aria-label={t('컷 선택 ', 'Select panel ') + (i + 1)}
                onclick={() => select?.(f.cut.id)}
                ondragover={(e) => {
                    if (e.dataTransfer.types.includes('application/x-rp-art')) e.preventDefault()
                }}
                ondrop={(e) => {
                    const ref = e.dataTransfer.getData('application/x-rp-art')
                    if (ref) {
                        e.preventDefault()
                        e.stopPropagation()
                        drop?.(f.cut.id, ref)
                    }
                }}
            >
                {#if !f.cut.ref && !f.cut.textOnly}<b aria-hidden="true">{String(i + 1).padStart(2, '0')}</b>{/if}
            </button>
        {/each}
        {#each hits as hit (hit.placed.letter.id)}
            <button
                class="hit handle"
                style={position(hit.placed.rect)}
                class:chosen={letter === hit.placed.letter.id}
                aria-label={t('풍선 편집 ', 'Edit lettering ') + hit.placed.letter.text.slice(0, 26)}
                onpointerdown={(e) => begin(e, hit.cut, hit.placed.letter.id)}
                onpointermove={dragTo}
                onpointerup={(e) => end(e, hit.cut, hit.placed)}
                onpointercancel={(e) => end(e, hit.cut, hit.placed)}
                onclick={() => select?.(hit.cut, hit.placed.letter.id)}
            ></button>
        {/each}
    {/if}
</div>

<style>
    .comic-paper {
        position: relative;
        width: 100%;
        background: var(--st-raise);
        overflow: hidden;
        flex: none;
    }
    canvas {
        width: 100%;
        height: 100%;
        display: block;
    }
    span {
        position: absolute;
        inset: 0;
        display: grid;
        place-content: center;
        background: var(--st-bg);
        font-size: 12px;
        color: var(--st-muted);
    }
    button.hit {
        position: absolute;
        padding: 0;
        min-height: 0;
        background: none !important;
        border: 0;
        border-radius: 0;
        box-shadow: none;
        color: #171922;
    }
    button.hit.chosen,
    button.hit:hover {
        outline: 2px solid var(--st-accent);
        outline-offset: -2px;
    }
    button.handle {
        cursor: grab;
        touch-action: none;
        border-radius: 22px;
    }
    button.handle.chosen {
        outline-style: dashed;
    }
    button.handle:active {
        cursor: grabbing;
        background: #ffffff38 !important;
    }
    b {
        position: absolute;
        top: 3px;
        inset-inline-start: 3px;
        font-size: 10px;
        line-height: 1.4;
        padding: 0 4px;
        color: #454856;
        background: #ffffffa8;
        border-radius: 4px;
        font-variant-numeric: tabular-nums;
        font-weight: 600;
        pointer-events: none;
    }
    button.chosen b {
        background: var(--st-accent);
        color: #fff;
    }
</style>
