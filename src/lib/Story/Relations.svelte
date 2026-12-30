<script lang="ts">
    import { edges, neighborhood, type Row } from 'src/ts/story/wiki'
    import { MinusIcon, PlusIcon, ArrowRightIcon } from '@lucide/svelte'
    let { ko, rows, select }: { ko: boolean; rows: Row[]; select: (row: Row) => void } = $props()
    const t = (a: string, b: string) => (ko ? a : b)
    let steady = $state(false)
    let focus = $state('')
    let depth = $state(1)
    let extra = $state(0)
    let zoom = $state(1)
    let width = $state(720)
    const lines = $derived(edges(rows, steady))
    const names = $derived(Array.from(new Set(lines.flatMap(({ fact: f }) => [f.from, f.to]))))
    const center = $derived(names.includes(focus) ? focus : names[0])
    const max = $derived((width < 520 ? 4 : 8) + extra)
    const group = $derived(neighborhood(lines, center, max, depth))
    const size = $derived(zoom * Math.max(width - 2, group.people.length > 3 ? 480 : 310, group.people.length * 75))
    const active = $derived.by(() => {
        const seen = new Set<string>()
        return group.shown.flatMap((row) => {
            const key = JSON.stringify([row.fact.from, row.fact.to])
            if (seen.has(key)) return []
            seen.add(key)
            return [row]
        })
    })
    function point(name: string) {
        const i = group.people.indexOf(name)
        if (group.people.length === 2) return i === 0 ? [154, 275] : [646, 275]
        const a = (Math.PI * 2 * (i - 1)) / (group.people.length - 1) - Math.PI / 2
        return i === 0 ? [400, 275] : [400 + 300 * Math.cos(a), 275 + 216 * Math.sin(a)]
    }
    function path(f: Row['fact']) {
        const [x, y] = point(f.from),
            [x2, y2] = point(f.to)
        const len = Math.hypot(x2 - x, y2) || 1,
            dx = (x2 - x) / len,
            dy = (y2 - y) / len
        const bend = active.some((q) => q.fact.from === f.to && q.fact.to === f.from) ? 68 : 22
        const hx = (x + x2) / 2 - dy * bend,
            hy = (y + y2) / 2 + dx * bend
        const trim = Math.min(len * 0.31, Math.max(31, 19000 / size) + Math.abs(dx) * Math.max(30, 13400 / size))
        return {
            d:
                'M ' +
                (x + dx * trim) +
                ' ' +
                (y + dy * trim) +
                ' Q ' +
                hx +
                ' ' +
                hy +
                ' ' +
                (x2 - dx * trim) +
                ' ' +
                (y2 - dy * trim),
            left: ((x + x2) * 0.25 + hx * 0.5) / 8,
            top: ((y + y2) * 0.25 + hy * 0.5) / 5.5
        }
    }
</script>

<section bind:clientWidth={width} class="st-stack">
    <div class="st-row">
        {#if names.length}
            <label
                >{t('중심', 'Focus')}
                <select
                    value={center}
                    onchange={(e) => {
                        focus = e.currentTarget.value
                        extra = 0
                    }}
                    >{#each names as name}<option>{name}</option>{/each}</select
                ></label
            >
        {/if}
        <button aria-pressed={steady} onclick={() => (steady = !steady)}>{t('관계만', 'Relationships only')}</button>
        <button aria-pressed={depth === 2} onclick={() => (depth = depth === 1 ? 2 : 1)}
            >{t('한 단계 더', 'Second degree')}</button
        >
        <div class="st-row st-push">
            <button
                class="st-icon"
                aria-label={t('축소', 'Zoom out')}
                disabled={zoom <= 0.7}
                onclick={() => (zoom -= 0.2)}><MinusIcon size={16} /></button
            >
            <button onclick={() => (zoom = 1)}>{Math.round(zoom * 100)}%</button>
            <button class="st-icon" aria-label={t('확대', 'Zoom in')} disabled={zoom >= 2} onclick={() => (zoom += 0.2)}
                ><PlusIcon size={16} /></button
            >
        </div>
    </div>
    {#if names.length}
        <div class="board">
            <div class="web" class:pair={group.people.length === 2} style:width={size + 'px'}>
                <svg viewBox="0 0 800 550" aria-hidden="true">
                    <defs
                        ><marker id="rp-arrow" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto"
                            ><path d="M 0 0 L 7 3.5 L 0 7 z" fill="var(--st-tone)" /></marker
                        ></defs
                    >
                    {#each active as { fact: f }}
                        <path
                            d={path(f).d}
                            fill="none"
                            stroke="var(--st-tone)"
                            stroke-width="1.8"
                            stroke-dasharray={f.kind === 'relation' ? 'none' : '6 4'}
                            marker-end="url(#rp-arrow)"
                        />
                    {/each}
                </svg>
                {#each active as row}
                    {@const p = path(row.fact)}
                    <button
                        class="edge"
                        style:left={p.left + '%'}
                        style:top={p.top + '%'}
                        onclick={() => select(row)}
                        title={row.fact.from + ' → ' + row.fact.to + ' #' + (row.p.at + 1)}>{row.fact.verb}</button
                    >
                {/each}
                {#each group.people as name, i}
                    {@const pos = point(name)}
                    <button
                        class="node"
                        class:st-primary={i === 0}
                        style:left={pos[0] / 8 + '%'}
                        style:top={pos[1] / 5.5 + '%'}
                        onclick={() => {
                            focus = name
                            extra = 0
                        }}>{name}</button
                    >
                {/each}
            </div>
        </div>
        <div class="st-row">
            <small
                >{t(
                    '실선은 관계, 점선은 행동이에요. 문구를 누르면 근거가 열려요.',
                    'Solid lines are relationships, dashed lines actions. Select a label for its source.'
                )}</small
            >
            {#if max < names.length - 1}<button class="st-push" onclick={() => (extra += 6)}
                    >{t('더 보기', 'Show more')}</button
                >{/if}
        </div>
        <h3>{t('관계와 변화', 'Relationships over time')}</h3>
        {#each group.shown as row}
            <button class="linkrow" onclick={() => select(row)}
                ><strong>{row.fact.from}</strong>
                {row.fact.verb}
                <ArrowRightIcon size={15} /> <strong>{row.fact.to}</strong><small class="st-push">#{row.p.at + 1}</small
                ></button
            >
        {/each}
    {:else}
        <p class="st-message">
            {t(
                '출발 인물과 대상, 행동이 있는 항목을 등록하면 여기에 이어져요.',
                'Connect two people by recording an action or relationship.'
            )}
        </p>
    {/if}
</section>

<style>
    .board {
        max-height: 52dvh;
        overflow: auto;
        background: radial-gradient(var(--st-line) 1px, transparent 1px) 0 0/20px 20px;
        border-radius: 15px;
        border: 1px solid var(--st-line);
    }
    .web {
        position: relative;
        aspect-ratio: 800/550;
        margin: auto;
    }
    .pair button.node {
        max-width: 30%;
    }
    .pair button.edge {
        max-width: 29%;
    }
    .web svg {
        width: 100%;
        height: 100%;
    }
    .web button {
        position: absolute;
        transform: translate(-50%, -50%);
        display: block;
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
        max-width: 21%;
    }
    .node {
        border: 1px solid var(--st-tone);
        font-weight: 680;
        box-shadow: 0 5px 20px #0001;
        border-radius: 24px;
    }
    button.edge {
        font-size: 12px;
        min-height: 25px;
        padding: 4px 6px;
        border: 1px solid var(--st-line);
        background: var(--st-bg);
        max-width: 17%;
    }
    button.edge:hover,
    .node:hover {
        max-width: fit-content;
        z-index: 3;
    }
    .linkrow {
        justify-content: flex-start;
        text-align: start;
        flex-wrap: wrap;
    }
</style>
