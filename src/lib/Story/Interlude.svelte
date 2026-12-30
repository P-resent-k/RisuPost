<script lang="ts">
    // An abstract stage for text-only cards. No invented place, character
    // portrait, or model call is needed when the current line has no art.
    let {
        stage,
        name,
        number,
        compact = false
    }: { stage: number; name: string; number: number; compact?: boolean } = $props()
    const serial = $derived(String(number).padStart(3, '0'))
    const orbit = Array.from({ length: 60 }, (_, i) => i * 6)
    const flecks = [
        [54, 114, 5],
        [77, 194, 3],
        [119, 78, 2],
        [126, 160, 4],
        [150, 222, 4],
        [153, 45, 5],
        [198, 193, 3],
        [332, 48, 4],
        [342, 198, 5],
        [385, 95, 7],
        [383, 193, 2],
        [412, 222, 4],
        [419, 56, 3],
        [462, 156, 4],
        [497, 92, 3]
    ]
    const radio = Array.from({ length: 67 }, (_, i) =>
        Math.round(6 + Math.abs(Math.cos(i * 0.19) * Math.sin(i * 0.81)) * (1 - Math.abs(i - 33) / 34) * 110)
    )
</script>

<div class="interlude" class:compact aria-hidden="true">
    <svg viewBox="0 0 540 272" fill="none" stroke="currentColor" stroke-width="1">
        {#if stage === 1}
            <g stroke-width="1.5">
                <path d="M25 28H515V244H25ZM25 54H515M25 218H515M270 54V218M25 136H515" opacity=".45" />
                <path d="M35 41H505M35 231H505" stroke-width="11" stroke-dasharray="14 9" opacity=".48" />
                <circle cx="270" cy="136" r="93" /><circle cx="270" cy="136" r="86" opacity=".55" />
                <path d="M270 136V43A93 93 0 0 1 344 193Z" fill="currentColor" opacity=".22" />
                <path d="M270 136L344 193" />
                <text
                    x="270"
                    y="165"
                    text-anchor="middle"
                    font-family="Georgia,serif"
                    font-size="82"
                    fill="currentColor"
                    stroke="none">{number}</text
                >
            </g>
        {:else if stage === 2}
            <g transform="translate(270 126)" stroke-width="1.5" stroke-linejoin="round">
                <path d="M-219 8H-157L-147 16L-137 8L-147 0L-157 8M219 8H157L147 16L137 8L147 0L157 8" />
                <path d="M-122-34Q-44-97 0-38Q44-97 122-34V67Q58 39 0 86Q-58 39-122 67ZM0-38V86" />
                <path
                    d="M-122-24L-134-18V82Q-56 58 0 95Q56 58 134 82V-18L122-24M-100-19Q-58-49-20-24M-100 0Q-58-30-20-5M-100 19Q-58-11-20 14M-100 38Q-58 8-20 33"
                    opacity=".65"
                />
                <path d="M60-54V24L77 9L94 24V-50" fill="currentColor" fill-opacity=".26" />
                <path d="M0-76Q5-95 22-99Q5-103 0-121Q-5-103-22-99Q-5-95 0-76Z" fill="currentColor" />
            </g>
        {:else if stage === 3}
            {#each [1, -1] as sign}
                <g transform={'translate(270 134) scale(' + sign + ' 1)'}>
                    <path d="M-16-93C-125-75-143 69-16 94C-91 32-51-60-16-93Z" fill="currentColor" fill-opacity=".25" />
                    <path d="M-44-101C-163-52-138 79-43 106M-225 0H-130M-171-6L-164 0L-171 6L-178 0Z" opacity=".62" />
                    <path
                        d="M-21-39L-23-16L-11-1L-21 1L-18 8L-22 12L-18 17L-22 20Q-20 42-39 33L-50 28"
                        stroke-width="2"
                    />
                    <path d="M-57-16Q-48-11-34-16Q-46-7-57-16" fill="currentColor" />
                </g>
            {/each}
            <path d="M270 21V76M270 196V251" stroke-dasharray="2 5" />
        {:else if stage === 6}
            <g transform="skewX(-13) translate(30 0)">
                {#each Array(39) as _, i}
                    <path
                        d={'M' +
                            (i % 2 ? 0 : 540) +
                            ' ' +
                            (28 + i * 5.6) +
                            'h' +
                            (i % 2 ? 1 : -1) * (50 + ((i * 53) % 157))}
                        stroke-width={i % 7 === 0 ? 5 : 1}
                        opacity={0.2 + (i % 5) * 0.12}
                    />
                {/each}
                <path d="M193 51H340L297 118H349L215 245L248 156H178Z" fill="currentColor" stroke-width="7" />
                <path d="M203 64H316L273 129H319L241 202L266 144H197Z" fill="#222126" stroke="none" />
                <path d="M226 77H290L249 138H280L240 170L258 138H202Z" fill="currentColor" />
            </g>
        {:else if stage === 8}
            <path
                d="M54 128L158 68L216 162L328 106L389 170L484 77M54 128L153 212L216 162M328 106L375 40L484 77"
                stroke-width="1.6"
                opacity=".56"
            />
            {#each [[54, 128], [158, 68], [216, 162], [328, 106], [389, 170], [484, 77], [153, 212], [375, 40]] as [x, y], i}
                <g transform={'translate(' + x + ' ' + y + ')'}>
                    <circle r={i === 3 ? 37 : 15} stroke-dasharray={i === 3 ? '2 5' : '1 0'} opacity=".6" />
                    <path
                        d="M0-24Q2-2 20 0Q2 2 0 24Q-2 2-20 0Q-2-2 0-24Z"
                        transform={i === 3 ? 'scale(1.5)' : 'scale(.7)'}
                        fill="currentColor"
                    />
                </g>
            {/each}
        {:else if stage === 9}
            <path
                d="M16 180C117 172 148 123 110 118C73 113 66 253 232 161"
                stroke-width="3"
                stroke-dasharray="5 8"
                stroke-linecap="round"
            />
            <g transform="translate(20 -2) rotate(8 270 136)" stroke-linejoin="round" stroke-width="2.7">
                <path d="M143 135L393 47L318 228L258 171L223 217L226 152Z" fill="currentColor" fill-opacity=".24" />
                <path d="M226 152L393 47L258 171M223 217L249 164L258 171" fill="currentColor" fill-opacity=".72" />
                <path d="M143 135L393 47L226 152Z" fill="currentColor" fill-opacity=".35" />
            </g>
        {:else if stage === 4}
            <path d="M32 134H508M270 62V201M52 77h436M52 191h436" stroke-dasharray="2 4" opacity=".32" />
            <g stroke-width="3" stroke-linecap="round">
                {#each radio as h, i}<path
                        d={'M' + (72 + i * 6) + ' ' + (134 - h / 2) + 'v' + h}
                        opacity={0.4 + h / 154}
                    />{/each}
            </g>
        {:else if stage === 5}
            <path d="M50 136h105m230 0h105M116 130l12 6-12 6m308-12-12 6 12 6" opacity=".6" />
            <g transform="translate(270 136)" stroke-width="1.4">
                <circle r="109" opacity=".28" /><circle r="101" stroke-dasharray="1 5" opacity=".78" />
                {#each [0, 60, 120, 180, 240, 300] as a}
                    <g transform={'rotate(' + a + ')'}>
                        <path d="M0 -9Q-58 -42 0 -87Q58 -42 0 -9ZM0 -23Q-22 -43 0 -75Q22 -43 0 -23Z" />
                        <path d="M0-9V-75M0-48Q-57 -43 -51 -75Q-24 -76 -21 -47" opacity=".65" />
                        <circle cy="-90" r="3" fill="currentColor" />
                    </g>
                {/each}
                <circle r="8" fill="currentColor" />
            </g>
        {:else}
            <g opacity=".5">
                <path d="M18 135h116m272 0h116M88 131l9 4-9 4-9-4zM452 131l9 4-9 4-9-4z" />
                <circle cx="270" cy="135" r="117" stroke-dasharray="1 5" />
                <circle cx="270" cy="135" r="108" />
                <circle cx="270" cy="135" r="104" stroke-dasharray="104 24 4 41" />
                <ellipse cx="270" cy="135" rx="192" ry="56" transform="rotate(-18 270 135)" />
                <ellipse cx="270" cy="135" rx="150" ry="69" transform="rotate(27 270 135)" opacity=".4" />
            </g>
            {#each orbit as angle}
                <path
                    d={angle % 30 ? 'M270 38v4' : 'M270 33v13'}
                    transform={'rotate(' + angle + ' 270 135)'}
                    opacity={angle % 30 ? 0.36 : 0.72}
                />
            {/each}
            <path
                d="M270 60C267 113 258 129 198 135C258 141 267 157 270 210C273 157 282 141 342 135C282 129 273 113 270 60Z"
                fill="currentColor"
                opacity=".22"
            />
            <path d="M270 88Q269 133 231 135Q269 137 270 182Q271 137 309 135Q271 133 270 88Z" fill="currentColor" />
            <path d="M218 83L322 187M218 187L322 83" opacity=".45" />
            <path d="M270 51l9 37 39 39 37 8-37 8-39 39-9 37-9-37-39-39-37-8 37-8 39-39z" stroke-width="1.2" />
            {#each flecks as [x, y, r], i}
                <path
                    d="M0-1Q.1-.1 1 0Q.1.1 0 1Q-.1.1-1 0Q-.1-.1 0-1"
                    transform={'translate(' + x + ' ' + y + ') scale(' + r + ')'}
                    stroke="none"
                    fill="currentColor"
                    opacity={0.35 + (i % 4) * 0.17}
                />
            {/each}
        {/if}
    </svg>
    {#if !compact}
        {#if stage !== 1}<div class="number"><span>{serial}</span></div>{/if}
        <strong>{name}</strong>
    {/if}
</div>

<style>
    .interlude {
        position: absolute;
        inset: 0 6% 32%;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        pointer-events: none;
        user-select: none;
        color: var(--vn-accent);
        z-index: -1;
        isolation: isolate;
    }
    .interlude:before {
        content: '';
        position: absolute;
        inset: -35%;
        background: radial-gradient(
            ellipse closest-side,
            color-mix(in srgb, currentColor 12%, transparent),
            transparent
        );
        z-index: -1;
    }
    .compact {
        inset: 0 2% 10%;
    }
    svg {
        width: min(100%, 610px);
        height: 68%;
        max-height: 310px;
        overflow: visible;
        filter: drop-shadow(0 0 18px color-mix(in srgb, currentColor 22%, transparent));
    }
    .number {
        font-family: Georgia, serif;
        font-size: 13px;
        letter-spacing: 0.28em;
        display: flex;
        align-items: center;
        gap: 12px;
        margin: 0.8vh auto 1.3vh;
        opacity: 0.93;
    }
    .number:before,
    .number:after {
        content: '';
        width: 46px;
        height: 1px;
        background: linear-gradient(90deg, transparent, currentColor);
    }
    .number:after {
        transform: rotate(180deg);
    }
    strong {
        font-family: 'KoPub Batang', 'Noto Serif KR', Batang, serif;
        color: var(--vn-ink);
        font-weight: 500;
        letter-spacing: 0.13em;
        font-size: clamp(17px, 2.35vw, 34px);
        max-width: 100%;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }
    :global(.novel[data-stage='6']) .interlude {
        inset: 0 0 0 42%;
    }
    :global(.novel[data-stage='3']) .interlude {
        color: #efce94;
    }
    :global(.novel[data-stage='10']) .interlude {
        color: #bcdbff;
    }
    @media (max-width: 740px) {
        .interlude,
        :global(.novel[data-stage='6']) .interlude {
            inset: 4% 0 34%;
        }
        .interlude.compact {
            inset: 0 0 6%;
        }
        svg {
            height: auto;
            max-height: 64%;
        }
    }
    @media (max-height: 500px) {
        .number,
        strong {
            display: none;
        }
    }
</style>
