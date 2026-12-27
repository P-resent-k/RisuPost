// Staged reveal budget for fresh chat mounts in Chats.svelte.
//
// Opening a long chat mounts the newest messages first so the visible
// conversation appears immediately, then mounts older messages in bounded
// batches across subsequent frames without blocking input or causing long tasks.

export interface RevealProfile {
    /** Combined row + character budget for the first paint batch. */
    firstBudget: number
    /** Maximum message rows mounted in the first paint batch. */
    firstMaxRows: number
    /** Combined row + character budget for each follow-up batch. */
    stepBudget: number
    /** Maximum message rows mounted in each follow-up batch. */
    stepMaxRows: number
    /** Fixed cost equivalent (in chars) of mounting one Svelte message root. */
    rowBaseCost: number
    /** Minimum chars already mounted below before older rows start offscreen-skipped. */
    farMinChars: number
    /** Minimum rows already mounted below before older rows start offscreen-skipped. */
    farMinRows: number
}

export const DESKTOP_REVEAL_PROFILE: RevealProfile = {
    firstBudget: 8_000,
    firstMaxRows: 5,
    stepBudget: 12_000,
    stepMaxRows: 16,
    rowBaseCost: 1_000,
    farMinChars: 4_000,
    farMinRows: 6,
}

export const MOBILE_REVEAL_PROFILE: RevealProfile = {
    firstBudget: 5_500,
    firstMaxRows: 4,
    stepBudget: 7_500,
    stepMaxRows: 8,
    rowBaseCost: 1_000,
    farMinChars: 2_500,
    farMinRows: 4,
}

export function selectRevealProfile(opts: { mobile?: boolean; lowSpec?: boolean; viewportWidth?: number } = {}): RevealProfile {
    const narrow = typeof opts.viewportWidth === 'number' && opts.viewportWidth > 0 && opts.viewportWidth < 720
    if (opts.mobile || opts.lowSpec || narrow) {
        return MOBILE_REVEAL_PROFILE
    }
    return DESKTOP_REVEAL_PROFILE
}

/**
 * Returns the oldest message index to include in a reveal batch starting from
 * `from` (newest) down toward `floor` (oldest). Always includes at least `from`
 * itself so a single very large message still renders on the first batch.
 */
export function computeRevealBoundary(
    messages: ReadonlyArray<{ data?: unknown } | null | undefined>,
    from: number,
    floor: number,
    budget: number,
    maxRows: number,
    rowBaseCost: number,
): number {
    if (from <= floor) return floor
    const clampedFloor = Math.max(floor, from - Math.max(1, maxRows) + 1)
    let cost = 0
    let i = from
    for (; i > clampedFloor; i--) {
        const d = messages[i]?.data
        const len = typeof d === 'string' ? d.length : 0
        cost += rowBaseCost + len
        if (cost >= budget) break
    }
    return i
}

/**
 * Whether a newly mounted older message is safely above the initial viewport
 * and can start offscreen-skipped without causing a visible blank flash.
 */
export function shouldMountOffscreenSkipped(opts: {
    staged: boolean
    freshRender: boolean
    stagedBatch: boolean
    index: number
    batchFrom: number
    mountedBelow: number
    charsBefore: number
    profile: RevealProfile
}): boolean {
    if (!opts.staged) return false
    const belowCoversViewport = opts.mountedBelow >= opts.profile.farMinRows || opts.charsBefore >= opts.profile.farMinChars
    if (!belowCoversViewport) return false
    return (opts.stagedBatch && opts.index < opts.batchFrom) || opts.freshRender
}
