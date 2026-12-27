import { describe, expect, it, vi } from 'vitest'
import { languageKorean } from 'src/lang/ko'
import { languageEnglish } from 'src/lang/en'
import { describeSkippedGroups, describeSyncFailure, describeSyncPhase, transferMeters } from './syncDiagnostics'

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

    it('does not claim that a previous sync completed a pending choice', () => {
        expect(summarizeDeviceSync({ name: 'PC', peers: [{ ...basePeer, state: 'waiting' }] }, false)).toBe('syncing')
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

    it('distinguishes inbound contact, an idle listener and an explicit remote pause', () => {
        const incoming = { id: basePeer.id, name: 'Phone', lastSeenAt: 1, recent: true }
        const offline = { ...basePeer, state: 'offline' as const, reconnecting: true }
        const paired = { name: 'PC', peers: [offline], inbound: [incoming] }
        expect(summarizeDeviceSync(paired, false)).toBe('linked')
        expect(summarizeDeviceSync({ ...paired, transferActive: true }, false)).toBe('syncing')
        expect(summarizeDeviceSync({ ...paired, inbound: [{ ...incoming, recent: false }] }, false)).toBe('syncing')
        expect(summarizeDeviceSync({ ...paired, peers: [{ ...offline, reconnecting: false }] }, false)).toBe('linked')
        expect(summarizeDeviceSync({ ...paired, peers: [] }, false)).toBe('linked')
        expect(summarizeDeviceSync({ ...paired, peers: [], inbound: [{ ...incoming, recent: false }] }, false)).toBe('listening')
        expect(summarizeDeviceSync({ ...paired, peers: [], inbound: [{ ...incoming, paused: true }] }, false)).toBe('peerPaused')
        expect(summarizeDeviceSync({ ...paired, peers: [{ ...basePeer, state: 'paused' }] }, false)).toBe('peerPaused')
    })
    it('does not call a confirmed resting screen busy while an old standby notification is still visible', () => {
        const peer = { ...basePeer, state: 'standby' as const, resting: true, screens: { here: 'ready' as const, there: 'busy' as const } }
        expect(standbyReason({ name: 'PC', peers: [peer], canSync: true })?.why).toBe('confirm')
        expect(standbyReason({ name: 'PC', peers: [], inbound: [{ id: 'phone', name: 'Phone', lastSeenAt: 1,
            resting: true, standby: { here: 'busy', there: 'busy' },
        }] })).toMatchObject({ side: 'here', why: 'busy' })
        expect(standbyReason({ name: 'PC', peers: [{ ...peer, resting: false }] })).toMatchObject({ side: 'there', why: 'busy' })
    })
})

describe('sync diagnostics', () => {
    it('distinguishes raw file chunks from single framed files and compressed item batches', () => {
        const p = { peerId: 'pc', phase: 'files' as const, unit: 'bytes' as const, total: 1_048_576, done: 0, percent: 0,
            files: { done: 0, total: 1 }, batch: { done: 32_896, total: 65_792 } }
        // HTTP 413 can force segmentation well below the normal size threshold.
        expect(transferMeters(p)).toMatchObject({ segmented: true, currentBatch: false, percent: 0, secondary: 50 })
        expect(transferMeters({ ...p, batch: { done: 524_400, total: 1_048_800 } })).toMatchObject({
            segmented: false, currentBatch: true, percent: 50, secondary: undefined,
        })
        expect(transferMeters({ ...p, segmented: false })).toMatchObject({ currentBatch: true, percent: 50 })
        expect(transferMeters({ ...p, phase: 'apply', unit: 'items' })).toMatchObject({ currentBatch: true, percent: 50 })
        expect(transferMeters({ ...p, segmented: true, total: 0, files: undefined })).toMatchObject({
            currentBatch: false, percent: undefined, secondary: 50,
        })
        expect(transferMeters({ ...p, segmented: true, batch: { done: 4_000, total: 0 }, done: 131_072, percent: 12 })).toMatchObject({
            percent: 12, secondary: undefined,
        })
        const en = languageEnglish.deviceSync
        expect(describeSyncPhase({ ...p, segmentState: 'resuming' }, en)).toBe('Resuming file transfer')
        expect(describeSyncPhase({ ...p, direction: 'send', segmentState: 'resuming' }, en)).toBe('Resuming upload')
        expect(describeSyncPhase({ ...p, direction: 'receive', segmentState: 'resuming' }, en)).toBe('Resuming download')
        expect(describeSyncPhase({ ...p, segmentState: 'verifying' }, en)).toBe('Verifying file integrity')
        expect(describeSyncPhase({ ...p, segmentState: 'retrying' }, en)).toBe('Retrying file chunk')
    })
    it('shows the failed operation without copying arbitrary strings out of a proxy or old server', () => {
        const { deviceSync: ko } = languageKorean
        expect(describeSyncFailure('hello: connection refused', ko)).toContain('기기 확인 · 상대 기기가 연결을 거부')
        expect(describeSyncFailure('version: connect timeout', ko)).toContain('변경 확인 · 연결 시간 초과')
        expect(describeSyncFailure('blobs/read: transfer interrupted', ko)).toContain('파일 받기 · 데이터 전송')
        expect(describeSyncFailure('blobs/write: response timeout', languageEnglish.deviceSync)).toContain('Sending files')
        expect(describeSyncFailure('http://private-url: user-secret', ko)).toBe('')
        expect(describeSyncFailure('hello: constructor', ko)).toBe('')
        expect(describeSyncFailure('__proto__: response timeout', ko)).not.toContain('__proto__')
        expect(describeSyncFailure('/api/sync/apply answered 401', ko)).toContain('인증')
    })
    it('describes preserved groups without listing internal keys or character IDs', () => {
        const { deviceSync: ko } = languageKorean
        const label = describeSkippedGroups(['cha:A1', 'cha:A2', 'key:plugins', 'key:private-data'], ko)
        expect(label).toContain('대화 묶음 2개')
        expect(label).toContain('플러그인 1개')
        expect(label).toContain('기타 1개')
        expect(label).not.toMatch(/A1|A2|private-data/)
        expect(describeSkippedGroups({ characters: 4, other: 2 }, ko)).toContain('대화 묶음 4개')
        expect(describeSkippedGroups({ characters: 0, other: 0 }, ko)).toBe('')
    })
})
