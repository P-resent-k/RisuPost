import { describe, expect, it, vi } from 'vitest'

vi.mock('../globalApi.svelte', () => ({
    forageStorage: { createAuth: async () => 'tok' },
}))

const { summarizeDeviceSync, standbyReason } = await import('./deviceSyncStatus.svelte')

describe('summarizeDeviceSync', () => {
    const basePeer = {
        id: 'peer-1',
        name: 'Phone',
        url: 'http://10.0.0.2:16100',
        state: 'idle' as const,
        lastSyncAt: 1_700_000_000_000,
    }

    it('returns synced when peer has no conflicts, divergence, or skipped categories', () => {
        expect(summarizeDeviceSync({
            name: 'PC',
            peers: [{ ...basePeer, lastReport: { conflictCount: 0, diverged: 0, skipped: [] } }],
        }, false)).toBe('synced')
    })

    it('distinguishes an active reconnect from a completed sync or a request to leave the chat', () => {
        const state = { name: 'PC', peers: [{ ...basePeer, state: 'standby' as const, reconnecting: true }] }
        expect(summarizeDeviceSync(state, false)).toBe('syncing')
        expect(standbyReason(state)).toBeNull()
        expect(summarizeDeviceSync(state, true)).toBe('offline')
        expect(summarizeDeviceSync({ ...state, paused: { at: 1 } }, false)).toBe('paused')
        expect(summarizeDeviceSync({ name: 'PC', peers: [{ ...basePeer, state: 'offline' }] }, false)).toBe('offline')
    })

    it('returns problem when diverged > 0', () => {
        expect(summarizeDeviceSync({
            name: 'PC',
            peers: [{ ...basePeer, lastReport: { conflictCount: 0, diverged: 2 } }],
        }, false)).toBe('problem')
    })

    it('returns problem when skipped categories are present', () => {
        expect(summarizeDeviceSync({
            name: 'PC',
            peers: [{ ...basePeer, lastReport: { conflictCount: 0, diverged: 0, skipped: ['personas'] } }],
        }, false)).toBe('problem')
    })
})
