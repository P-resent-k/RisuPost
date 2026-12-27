import { describe, it, expect } from 'vitest'
import { handoffWait, switchResult } from './screenRest.svelte'
import type { SyncStatus, SyncQuestion } from './deviceSyncStatus.svelte'

describe('handoff receipt', () => {
    it('waits for real work and a final receipt after long transfers without extending a frozen phase forever', () => {
        const expired = handoffWait(0)
        const status: SyncStatus = { name: 'phone', peers: [] }
        const step = (done: number) => ({ ...status, progress: { phase: 'files' as const, peerId: 'pc', percent: done, done, total: 100 } })
        expect(expired(step(1), 'pc', 5_000)).toBe(false)
        expect(expired(step(50), 'pc', 99_000)).toBe(false)
        expect(expired(step(100), 'pc', 157_000)).toBe(false)
        expect(expired(status, 'pc', 157_200)).toBe(false)
        expect(expired(status, 'pc', 168_000)).toBe(false)
        expect(expired(status, 'pc', 169_300)).toBe(true)
        const frozen = handoffWait(0)
        expect(frozen(step(1), 'pc', 100)).toBe(false)
        expect(frozen(step(1), 'pc', 125_000)).toBe(true)
        const unrelated = handoffWait(0)
        expect(unrelated(step(1), 'tablet', 13_000)).toBe(true)
    })
    const ticket = { id: 'phone', counter: 6, from: 'pc' }
    const check = (fields: Partial<SyncStatus> = {}) => switchResult({
        name: 'phone', deviceId: 'phone', activeDevice: ticket, activeScreen: 'tab',
        peers: [], handoffReady: true, canSync: true, ...fields,
    }, ticket, 'tab')
    it('requires the exact activation and a settled, writable screen', () => {
        expect(check()).toBe('ready')
        expect(check({ canSync: false })).toBe('pending')
        expect(check({ activeDevice: { ...ticket, counter: 5 } })).toBe('pending')
        expect(check({ activeDevice: { ...ticket, counter: 7 } })).toBe('handoffNewer')
        expect(check({ activeScreen: 'someone else' })).toBe('handoffNewer')
        expect(check({ activeDevice: { ...ticket, id: 'pc' } })).toBe('handoffNewer')
        expect(check({ handoffReady: false })).toBe('pending')
        expect(check({ handoffReady: undefined })).toBe('pending')
    })
    it('keeps the merge choice reachable during a switch', () => {
        expect(check({ questions: [{ answered: null } as SyncQuestion] })).toBe('handoffQuestion')
    })
})
