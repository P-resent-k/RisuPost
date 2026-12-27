import { describe, it, expect } from 'vitest'
import { handoffWait, switchResult } from './screenRest.svelte'
import type { SyncStatus, SyncQuestion } from './deviceSyncStatus.svelte'

describe('handoff receipt', () => {
    it('does not let repeated reconnects and replayed bytes hold the activation forever', () => {
        const expires = handoffWait(0)
        const retry = (n: number): SyncStatus => ({ name: 'phone', peers: [{
            id: 'pc', name: 'PC', url: '', state: 'offline', reconnecting: true, retryAttempt: n,
        }] })
        const sameChunk: SyncStatus = { name: 'phone', peers: [], progress: {
            phase: 'files', peerId: 'pc', percent: 2, done: 2, total: 100, batch: { done: 252, total: 400 },
        } }
        expect(expires(sameChunk, 'pc', 100)).toBe(false)
        expect(expires(retry(1), 'pc', 1_000)).toBe(false)
        expect(expires(sameChunk, 'pc', 4_000)).toBe(false)
        expect(expires(retry(2), 'pc', 10_000)).toBe(false)
        expect(expires({ name: 'phone', peers: [] }, 'pc', 11_000)).toBe(false)
        expect(expires(retry(4), 'pc', 25_000)).toBe(false)
        expect(expires(sameChunk, 'pc', 32_000)).toBe(true)
    })
    it('keeps waiting when bytes actually resume after losing the link', () => {
        const expires = handoffWait(0)
        const retry: SyncStatus = { name: 'phone', peers: [{
            id: 'pc', name: 'PC', url: '', state: 'offline', reconnecting: true, retryAttempt: 4,
        }] }
        const progress = (done: number): SyncStatus => ({ name: 'phone', peers: [], progress: {
            phase: 'transfer', peerId: 'pc', percent: 0, done: 0, total: 1, batch: { done, total: 700 },
        } })
        expect(expires(progress(1), 'pc', 1_000)).toBe(false)
        expect(expires(retry, 'pc', 2_000)).toBe(false)
        expect(expires(progress(10), 'pc', 28_000)).toBe(false)
        expect(expires(progress(600), 'pc', 120_000)).toBe(false)
        expect(expires(progress(650), 'pc', 208_000)).toBe(false)
    })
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
        expect(check({ activationPending: true, activeScreen: 'previous' })).toBe('pending')
        expect(check({ activationPending: true })).toBe('pending')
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
