import { describe, expect, it } from 'vitest'
import {
    DESKTOP_REVEAL_PROFILE,
    MOBILE_REVEAL_PROFILE,
    computeRevealBoundary,
    selectRevealProfile,
    shouldMountOffscreenSkipped,
} from './revealPlan'

describe('selectRevealProfile', () => {
    it('selects desktop profile on wide, non-mobile, non-low-spec viewports', () => {
        expect(selectRevealProfile({ mobile: false, lowSpec: false, viewportWidth: 1280 })).toBe(DESKTOP_REVEAL_PROFILE)
    })

    it('selects mobile profile on mobile, lowSpec, or narrow viewports', () => {
        expect(selectRevealProfile({ mobile: true, viewportWidth: 1280 })).toBe(MOBILE_REVEAL_PROFILE)
        expect(selectRevealProfile({ lowSpec: true, viewportWidth: 1280 })).toBe(MOBILE_REVEAL_PROFILE)
        expect(selectRevealProfile({ mobile: false, lowSpec: false, viewportWidth: 412 })).toBe(MOBILE_REVEAL_PROFILE)
    })
})

describe('computeRevealBoundary', () => {
    it('splits a 30-message 1KB chat into a small newest-first batch and bounded follow-up batches', () => {
        const messages = Array.from({ length: 850 }, (_, i) => ({ data: 'a'.repeat(1000) + i }))
        const floor = 820
        const from = 849

        const first = computeRevealBoundary(
            messages,
            from,
            floor,
            DESKTOP_REVEAL_PROFILE.firstBudget,
            DESKTOP_REVEAL_PROFILE.firstMaxRows,
            DESKTOP_REVEAL_PROFILE.rowBaseCost,
        )
        // First batch mounts only the newest subset (4 rows for ~1KB messages).
        expect(first).toBeGreaterThan(floor)
        expect(from - first + 1).toBeLessThanOrEqual(DESKTOP_REVEAL_PROFILE.firstMaxRows)
        expect(from - first + 1).toBeGreaterThanOrEqual(2)

        // Follow-up batches walk cleanly down to floor with zero gaps or overlaps.
        const batches: [number, number][] = [[from, first]]
        let cursor = first
        while (cursor > floor) {
            const next = computeRevealBoundary(
                messages,
                cursor - 1,
                floor,
                DESKTOP_REVEAL_PROFILE.stepBudget,
                DESKTOP_REVEAL_PROFILE.stepMaxRows,
                DESKTOP_REVEAL_PROFILE.rowBaseCost,
            )
            expect(next).toBeLessThan(cursor)
            batches.push([cursor - 1, next])
            cursor = next
        }
        expect(cursor).toBe(floor)
        expect(batches.length).toBeGreaterThanOrEqual(4)
        expect(batches.length).toBeLessThanOrEqual(8)
    })

    it('always includes the newest message alone when it exceeds the budget', () => {
        const messages = Array.from({ length: 10 }, () => ({ data: 'x'.repeat(50_000) }))
        const first = computeRevealBoundary(
            messages,
            9,
            0,
            DESKTOP_REVEAL_PROFILE.firstBudget,
            DESKTOP_REVEAL_PROFILE.firstMaxRows,
            DESKTOP_REVEAL_PROFILE.rowBaseCost,
        )
        expect(first).toBe(9)
    })

    it('does not stage short chats that fit in the first batch', () => {
        const messages = Array.from({ length: 3 }, () => ({ data: 'hello world' }))
        const first = computeRevealBoundary(
            messages,
            2,
            0,
            DESKTOP_REVEAL_PROFILE.firstBudget,
            DESKTOP_REVEAL_PROFILE.firstMaxRows,
            DESKTOP_REVEAL_PROFILE.rowBaseCost,
        )
        expect(first).toBe(0)
    })

    it('handles empty or single-element ranges safely', () => {
        expect(computeRevealBoundary([], -1, 0, 8000, 5, 1000)).toBe(0)
        expect(computeRevealBoundary([{ data: 'hi' }], 0, 0, 8000, 5, 1000)).toBe(0)
    })

    it('uses smaller batches on mobile profile', () => {
        const messages = Array.from({ length: 30 }, () => ({ data: 'a'.repeat(1000) }))
        const desktopFirst = computeRevealBoundary(
            messages, 29, 0,
            DESKTOP_REVEAL_PROFILE.firstBudget, DESKTOP_REVEAL_PROFILE.firstMaxRows, DESKTOP_REVEAL_PROFILE.rowBaseCost,
        )
        const mobileFirst = computeRevealBoundary(
            messages, 29, 0,
            MOBILE_REVEAL_PROFILE.firstBudget, MOBILE_REVEAL_PROFILE.firstMaxRows, MOBILE_REVEAL_PROFILE.rowBaseCost,
        )
        expect(29 - mobileFirst + 1).toBeLessThanOrEqual(29 - desktopFirst + 1)
    })
})

describe('shouldMountOffscreenSkipped', () => {
    it('never skips when staged is false (capture mode)', () => {
        expect(shouldMountOffscreenSkipped({
            staged: false,
            freshRender: true,
            stagedBatch: false,
            index: 0,
            batchFrom: 20,
            mountedBelow: 20,
            charsBefore: 50_000,
            profile: DESKTOP_REVEAL_PROFILE,
        })).toBe(false)
    })

    it('does not skip older rows until mounted rows below cover the viewport', () => {
        expect(shouldMountOffscreenSkipped({
            staged: true,
            freshRender: false,
            stagedBatch: true,
            index: 25,
            batchFrom: 26,
            mountedBelow: 3,
            charsBefore: 300,
            profile: DESKTOP_REVEAL_PROFILE,
        })).toBe(false)

        expect(shouldMountOffscreenSkipped({
            staged: true,
            freshRender: false,
            stagedBatch: true,
            index: 20,
            batchFrom: 26,
            mountedBelow: 6,
            charsBefore: 600,
            profile: DESKTOP_REVEAL_PROFILE,
        })).toBe(true)

        expect(shouldMountOffscreenSkipped({
            staged: true,
            freshRender: false,
            stagedBatch: true,
            index: 25,
            batchFrom: 26,
            mountedBelow: 4,
            charsBefore: 4_500,
            profile: DESKTOP_REVEAL_PROFILE,
        })).toBe(true)
    })
})
