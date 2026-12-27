import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount, tick, unmount } from 'svelte'
import {
    createActivityReader, knownDevices, restoreSyncTarget, showSyncActivity, syncActivity, syncReloadTarget,
    type TransferBatch, type TransferFeed,
} from './transferActivity.svelte'
import type { SyncProgress, SyncStatus } from './deviceSyncStatus.svelte'

vi.mock('../globalApi.svelte', () => ({ forageStorage: { createAuth: async () => 'auth' } }))
vi.mock('../storage/nodeStorage', () => ({ NodeStorage: { currentSessionId: () => 'screen' } }))
vi.mock('../stores.svelte', () => ({ DBState: { db: { characters: [{ chaId: 'cha', name: '연우' }] } } }))
vi.mock('src/ts/log', () => ({ addLog: vi.fn() }))
vi.mock('src/ts/log-capture', () => ({ nativeConsoleError: () => {} }))
vi.mock('@lucide/svelte', async () => ({ XIcon: (await import('@lucide/svelte/icons/x')).default }))
vi.mock('src/lang', async () => ({ language: (await import('src/lang/ko')).languageKorean }))
const { deviceSyncState, summarizeDeviceSync } = await import('./deviceSyncStatus.svelte')
const { default: SyncTransferList } = await import('src/lib/Others/SyncTransferList.svelte')
const { default: DeviceSyncActivity } = await import('src/lib/Others/DeviceSyncActivity.svelte')
const { default: RestSyncStatus } = await import('src/lib/Others/RestSyncStatus.svelte')

const status: SyncStatus = {
    name: 'PC',
    peers: [{ id: 'one', name: '태블릿', state: 'idle', url: 'http://private-url' }],
    inbound: [
        { id: 'one', name: '구형 이름', lastSeenAt: null },
        { id: 'two', name: '휴대폰', lastSeenAt: 1 },
    ],
}
function batch(props: Partial<TransferBatch> = {}): TransferBatch {
    return {
        id: 1, at: 1_700_000_000_000, peerId: 'one', direction: 'receive', state: 'applied', count: 1, bytes: 0,
        groups: [{ kind: 'chat', count: 1, remove: false }],
        items: [{ kind: 'chat', name: '주말 여행', cha: 'cha', messages: 79 }],
        ...props,
    }
}
function response(version = 1, batches = [batch()], status = 200) {
    return { status, ok: status === 200, data: { version, batches } satisfies TransferFeed }
}
afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    deviceSyncState.status = null
    deviceSyncState.unreachable = false
    syncActivity.open = false
    syncActivity.manual = false
})

describe('transfer detail reader', () => {
    it('coalesces bursts, keeps only one request in flight and ignores an unchanged version', async () => {
        vi.useFakeTimers()
        let resolve!: (value: ReturnType<typeof response>) => void
        const read = vi.fn(async (_signal: AbortSignal) => response())
            .mockReturnValueOnce(new Promise(ok => { resolve = ok }))
        const show = vi.fn()
        const reader = createActivityReader(read, show)
        try {
            for (let i = 0; i < 60; i++) reader.changed()
            await vi.advanceTimersByTimeAsync(500)
            expect(read).toHaveBeenCalledTimes(1)
            resolve(response())
            await vi.advanceTimersByTimeAsync(180)
            expect(read).toHaveBeenCalledTimes(2)
            expect(show.mock.calls).toEqual([[[batch()], null], [null, null]])
            await vi.advanceTimersByTimeAsync(10_000)
            expect(read).toHaveBeenCalledTimes(2)
        } finally { reader.close() }
        expect(vi.getTimerCount()).toBe(0)
    })

    it('refreshes during a continuous stream and reuses stable rows without masking a changed state', async () => {
        vi.useFakeTimers()
        const read = vi.fn(async () => response(3, [batch({ id: 2 }), batch()]))
            .mockResolvedValueOnce(response())
            .mockResolvedValueOnce(response(2, [batch({ id: 2, state: 'working' }), batch()]))
        const show = vi.fn()
        const reader = createActivityReader(read, show)
        try {
            await vi.advanceTimersByTimeAsync(1)
            for (let i = 0; i < 5; i++) {
                reader.changed()
                await vi.advanceTimersByTimeAsync(40)
            }
            expect(read).toHaveBeenCalledTimes(2)
            expect(show.mock.calls[1][0][1]).toBe(show.mock.calls[0][0][0])
            await vi.advanceTimersByTimeAsync(40)
            expect(read).toHaveBeenCalledTimes(3)
            expect(show.mock.calls[2][0][0].state).toBe('applied')
            expect(show.mock.calls[2][0][1]).toBe(show.mock.calls[0][0][0])
        } finally { reader.close() }
    })

    it('aborts on hide and close and never publishes a delayed response from another screen', async () => {
        vi.useFakeTimers()
        const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
        let resolve!: (value: ReturnType<typeof response>) => void
        const read = vi.fn((_signal: AbortSignal) => new Promise<ReturnType<typeof response>>(ok => { resolve = ok }))
        const show = vi.fn()
        const reader = createActivityReader(read, show)
        const old = resolve
        visibility.mockReturnValue('hidden')
        document.dispatchEvent(new Event('visibilitychange'))
        expect(read.mock.calls[0][0].aborted).toBe(true)
        reader.changed()
        await vi.advanceTimersByTimeAsync(30_000)
        expect(read).toHaveBeenCalledTimes(1)
        visibility.mockReturnValue('visible')
        document.dispatchEvent(new Event('visibilitychange'))
        expect(read).toHaveBeenCalledTimes(2)
        old(response())
        reader.close()
        expect(read.mock.calls[1][0].aborted).toBe(true)
        resolve(response(2))
        document.dispatchEvent(new Event('visibilitychange'))
        await vi.advanceTimersByTimeAsync(60_000)
        expect(show).not.toHaveBeenCalled()
        expect(read).toHaveBeenCalledTimes(2)
    })

    it('recovers from a hung read, validates replies and clears names after losing access', async () => {
        vi.useFakeTimers()
        const read = vi.fn(async (_signal: AbortSignal) => response())
            .mockReturnValueOnce(new Promise(() => {}))
            .mockResolvedValueOnce(response(1, [batch({ at: NaN })]))
            .mockResolvedValueOnce(response(2, [batch({ state: 'working' })]))
            .mockResolvedValueOnce(response(3, [], 423))
        const show = vi.fn()
        const reader = createActivityReader(read, show)
        try {
            await vi.advanceTimersByTimeAsync(8_100)
            expect(read.mock.calls[0][0].aborted).toBe(true)
            expect(show).toHaveBeenLastCalledWith(null, 'offline')
            await reader.retry()
            expect(show).toHaveBeenLastCalledWith(null, 'offline')
            await reader.retry()
            expect(show).toHaveBeenLastCalledWith([batch({ state: 'working' })], null)
            await vi.advanceTimersByTimeAsync(1_500)
            expect(show).toHaveBeenLastCalledWith([], 'offline')
        } finally { reader.close() }
    })

    it.each([400, 401, 403, 423])('clears transfer names after authentication or session error %i', async status => {
        vi.useFakeTimers()
        const read = vi.fn(async () => response())
            .mockResolvedValueOnce(response())
            .mockResolvedValueOnce(response(1, [], status))
        const show = vi.fn()
        const reader = createActivityReader(read, show)
        try {
            await vi.advanceTimersByTimeAsync(1)
            expect(show).toHaveBeenLastCalledWith([batch()], null)
            await reader.retry()
            expect(show).toHaveBeenLastCalledWith([], 'offline')
            await reader.retry()
            expect(show).toHaveBeenLastCalledWith([batch()], null)
        } finally { reader.close() }
    })

    it('refreshes the list after a restart even if the activity counter repeats', async () => {
        vi.useFakeTimers()
        const fresh = batch({ at: 1_800_000_000_000, items: [{ kind: 'chat', name: 'Other chat' }] })
        const read = vi.fn(async () => response(1, [fresh])).mockResolvedValueOnce(response())
        const show = vi.fn()
        const reader = createActivityReader(read, show)
        try {
            await vi.advanceTimersByTimeAsync(1)
            await reader.retry()
            expect(show).toHaveBeenLastCalledWith([fresh], null)
        } finally { reader.close() }
    })

    it('leaves older servers on phase progress without repeatedly querying a missing endpoint', async () => {
        vi.useFakeTimers()
        const read = vi.fn(async () => response(0, [], 404))
        const show = vi.fn()
        const reader = createActivityReader(read, show)
        try {
            await vi.advanceTimersByTimeAsync(10)
            reader.changed()
            await reader.retry()
            await vi.advanceTimersByTimeAsync(30_000)
            expect(read).toHaveBeenCalledTimes(1)
            expect(show).toHaveBeenCalledWith([], 'unsupported')
        } finally { reader.close() }
    })
})

describe('sync details shown on this device', () => {
    it('clears a stale percentage when live activity has a batch or has finished without a meter', async () => {
        const target = document.createElement('div')
        const fetcher = vi.fn()
            .mockImplementationOnce(async () => Response.json({ ...response(4, [batch({ state: 'working' })]).data, progress: null }))
            .mockImplementation(async () => Response.json({ ...response(5).data, progress: null }))
        vi.stubGlobal('fetch', fetcher)
        deviceSyncState.status = { ...status, transferRevision: 1,
            progress: { peerId: 'one', phase: 'files', percent: 10, done: 1, total: 10 } }
        deviceSyncState.unreachable = true
        const component = mount(RestSyncStatus, { target })
        try {
            await tick()
            target.querySelector('button')!.click()
            const summary = target.querySelector('[data-testid=sync-progress]')!
            await vi.waitFor(() => expect(summary.textContent).not.toContain('10%'))
            expect(summary.textContent).toContain('받는 중')
            expect(summary.textContent).not.toContain('마지막으로 확인한 진행 상황')
            deviceSyncState.status = { ...deviceSyncState.status, transferRevision: 2 }
            await vi.waitFor(() => expect(summary.textContent).toContain('현재 전송 중인 항목이 없습니다.'))
            expect(target.querySelector('[role=progressbar]')).toBeNull()
            expect(deviceSyncState.unreachable).toBe(true)
        } finally { await unmount(component) }
    })
    it('keeps live progress and a bounded step log during a delayed device check, then clears them on loss of authorization', async () => {
        const target = document.createElement('div')
        const progress: SyncProgress = { peerId: 'one', phase: 'files', direction: 'receive', done: 16384,
            total: 65536, percent: 25, files: { done: 1, total: 4 } }
        const feed = {
            ...response(3, [batch({ state: 'working' })]).data,
            inventory: { at: Date.now(), bytes: 8388608, files: 106780 },
            steps: [{ at: Date.now(), phase: 'fileList', peerId: 'one', total: 0, files: 0 },
                { at: -1, phase: 'invalid phase', peerId: 'one' }],
            progress,
        }
        const fetcher = vi.fn().mockImplementationOnce(async () => Response.json(feed))
            .mockImplementation(async () => new Response('', { status: 423 }))
        vi.stubGlobal('fetch', fetcher)
        deviceSyncState.status = { ...status, transferRevision: 2, progress: { ...progress, percent: 10 },
            peers: [{ ...status.peers[0], state: 'offline', lastError: 'unreachable' }] }
        deviceSyncState.unreachable = true
        const component = mount(RestSyncStatus, { target })
        try {
            await tick()
            expect(target.textContent).toContain('마지막으로 확인한 진행 상황')
            expect(target.textContent).toContain('10%')
            target.querySelector('button')!.click()
            await vi.waitFor(() => expect(target.textContent).toContain('25%'))
            expect(target.textContent).toContain('106,780개 · 8.0 MB')
            expect(target.textContent).toContain('파일 4개 · 64 KB')
            expect(target.textContent).toContain('단계별 기록')
            expect(target.querySelector('[data-testid=sync-overview]')?.textContent).toContain('파일 목록 비교')
            expect(target.textContent).not.toContain('마지막으로 확인한 진행 상황')
            expect(target.textContent).not.toContain('invalid phase')
            expect(target.textContent).not.toContain('자동 재연결 대기')
            expect(deviceSyncState.unreachable).toBe(true)
            deviceSyncState.status = { ...deviceSyncState.status, transferRevision: 3 }
            await vi.waitFor(() => expect(target.textContent).toContain('이전 기록일 수 있습니다'))
            expect(target.textContent).not.toContain('주말 여행')
            expect(target.textContent).not.toContain('106,780')
            expect(target.textContent).not.toContain('25%')
        } finally { await unmount(component) }
    })

    it('keeps the quiet retry time and cause visible and prioritises an incoming transfer over a failed outgoing route', async () => {
        const target = document.createElement('div')
        const fail = {
            ...status.peers[0], state: 'offline' as const, retryAt: Date.now() + 15_000,
            lastError: 'blobs/write: transfer interrupted',
            stoppedAt: { peerId: 'one', phase: 'files' as const, percent: 31, done: 31, total: 100 },
        }
        deviceSyncState.status = { ...status, offlineHalted: true, peers: [fail] }
        const component = mount(RestSyncStatus, { target })
        try {
            await tick()
            expect(target.textContent).toContain('다음 자동 연결')
            expect(target.textContent).toContain('파일 보내기 · 데이터 전송 중 연결이 끊겼습니다.')
            expect(target.textContent).toContain('31%')
            deviceSyncState.status = { ...status, peers: [fail], transferActive: true,
                inbound: [{ ...status.inbound![0], recent: true }],
                latestTransfer: batch({ state: 'working', direction: 'receive' }) }
            await tick()
            expect(target.textContent).toContain('받는 중')
            expect(target.textContent).toContain('대화 1개')
            expect(target.textContent).not.toContain('31%')
            expect(target.textContent).not.toContain('연결이 끊겼습니다')
            expect(target.querySelector('[role=progressbar]')).toBeTruthy()
            deviceSyncState.status = { ...deviceSyncState.status, transferActive: false, latestTransfer: batch() }
            await tick()
            expect(target.textContent).toContain('상대 기기에서 접속 확인')
            expect(target.textContent).toContain('이 기기에 반영')
            expect(target.textContent).toContain('이 기기에서 시작한 연결만')
            expect(target.querySelector('[role=progressbar]')).toBeNull()
        } finally { await unmount(component) }
    })
    it('explains an uncommitted write in the transfer list', async () => {
        const target = document.createElement('div')
        const component = mount(SyncTransferList, { target, props: {
            status, characters: [], batches: [batch({ state: 'skipped' })],
        } })
        try {
            await tick()
            expect(target.textContent).toContain('이번 전송은 반영되지 않음')
            expect(target.textContent).toContain('다시 비교합니다')
            expect(target.textContent).not.toContain('이 기기에 반영')
        } finally { await unmount(component) }
    })
    it('separates file comparison, overall processed bytes, the current HTTP body and final verification', async () => {
        const target = document.createElement('div')
        const scan = { phase: 'files' as const, peerId: 'one', percent: 0, done: 0, total: 0 }
        deviceSyncState.status = { ...status, progress: scan }
        const component = mount(RestSyncStatus, { target })
        try {
            await tick()
            const bar = () => target.querySelector('[role=progressbar]')
            expect(target.textContent).toContain('파일 목록 비교 중')
            expect(bar()?.hasAttribute('aria-valuenow')).toBe(false)
            const files = { ...scan, percent: 60, done: 600, total: 1_000, files: { done: 6, total: 10 } }
            deviceSyncState.status = { ...status, progress: { ...files, direction: 'send', batch: { done: 5, total: 10 } } }
            await tick()
            expect(target.textContent).toContain('보내기')
            expect(target.textContent).toContain('현재 묶음 · 5 B / 10 B (50%)')
            expect(bar()?.getAttribute('aria-valuenow')).toBe('60')
            expect(target.querySelector('[aria-label="현재 묶음"]')?.getAttribute('aria-valuenow')).toBe('50')
            deviceSyncState.status = { ...status, progress: { ...files, percent: 100, done: 1_000, files: { done: 10, total: 10 } } }
            await tick()
            expect(target.textContent).toContain('파일 전송 결과 확인 중')
            expect(target.textContent).not.toContain('100%')
            expect(bar()?.hasAttribute('aria-valuenow')).toBe(false)
            expect(target.textContent).not.toContain('동기화됨')
        } finally { await unmount(component) }
    })
    it('moves the main bar during a single-file download and waits for confirmation after the last byte', async () => {
        const target = document.createElement('div')
        const file = { phase: 'files' as const, peerId: 'one', percent: 0, done: 0, total: 4_194_304,
            files: { done: 0, total: 1 }, direction: 'receive' as const }
        const update = (done: number) => {
            deviceSyncState.status = { ...status, progress: { ...file, batch: { done, total: 1_000_000 } } }
        }
        update(130_000)
        const component = mount(RestSyncStatus, { target })
        try {
            await tick()
            const bar = () => target.querySelector('[role=progressbar]')
            expect(bar()?.getAttribute('aria-valuenow')).toBe('13')
            expect(target.textContent).not.toContain('0 B / 4.0 MB')
            update(720_000)
            await tick()
            expect(bar()?.getAttribute('aria-valuenow')).toBe('72')
            update(1_000_000)
            await tick()
            expect(target.textContent).toContain('저장 확인 중')
            expect(target.textContent).not.toContain('100%')
            expect(bar()?.hasAttribute('aria-valuenow')).toBe(false)
        } finally { await unmount(component) }
    })
    it.each(['receive', 'send'] as const)('keeps one segmented file cumulative during %s, retry, resume and verification', async direction => {
        const target = document.createElement('div')
        const mib = 1024 * 1024
        const file = (done: number, body?: number, segmentState?: SyncProgress['segmentState']): SyncProgress => ({
            peerId: 'one', phase: 'files', unit: 'bytes', direction, segmented: true, segmentState,
            done: done * mib, total: 10 * mib, percent: done * 10, files: { done: 0, total: 1 },
            // The wire includes a small envelope in addition to the actual file bytes.
            batch: body === undefined ? undefined : { done: body * (2 * mib + 256), total: 2 * mib + 256 },
        })
        const update = async (progress: SyncProgress, percent: string | null, part?: string) => {
            deviceSyncState.status = { ...status, progress }
            await tick()
            expect(target.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow')).toBe(percent)
            expect(target.querySelector('[aria-label="현재 조각"]')?.getAttribute('aria-valuenow')).toBe(part)
            expect(target.textContent).not.toMatch(/100%|동기화됨|이 기기에 반영|상대 기기에 반영/)
        }
        deviceSyncState.status = { ...status, progress: file(0, 0.5) }
        const component = mount(RestSyncStatus, { target })
        try {
            await update(file(0, 0.5), '0', '50')
            expect(target.textContent).toContain(direction === 'send' ? '보내기' : '받기')
            await update(file(0, 1), '0')
            expect(target.textContent).not.toContain('저장 확인 중')
            await update(file(2, 0.25), '20', '25')
            expect(target.textContent).toContain('누적 2.0 MB / 10 MB')
            await update(file(2, undefined, 'retrying'), '20')
            expect(target.textContent).toContain('파일 조각 재시도 중')
            const stoppedAt = file(2)
            deviceSyncState.status = { ...status, peers: [{ ...status.peers[0], state: 'offline', retryAt: Date.now() + 5000, stoppedAt }] }
            await tick()
            expect(target.textContent).toContain('다음 자동 연결')
            expect(target.textContent).toContain('중단된 단계')
            expect(target.textContent).toContain('누적 2.0 MB / 10 MB')
            await update(file(2, undefined, 'resuming'), '20')
            expect(target.textContent).toContain(direction === 'send' ? '파일 이어 보내는 중' : '파일 이어받는 중')
            await update(file(2, 0.5), '20', '50')
            await update(file(4, 0), '40', '0')
            await update(file(8, 1), '80')
            await update(file(8, undefined, 'verifying'), '80')
            expect(target.textContent).toContain('파일 무결성 확인 중')
            expect(target.textContent).toContain('파일 0 / 1개')
            await update(file(10, undefined, 'verifying'), null)
            await update({ ...file(10), direction: undefined, files: { done: 1, total: 1 } }, null)
            expect(target.textContent).toContain('파일 전송 결과 확인 중')
        } finally { await unmount(component) }
    })

    it('keeps progress outside one labelled, scrollable resting history, even for a full feed', async () => {
        const file = '긴파일명'.repeat(18) + '.webp'
        const rows = Array.from({ length: 24 }, (_, i) => batch({
            id: i + 1, direction: i % 2 ? 'receive' : 'send',
            groups: [{ kind: 'assets', count: 1, remove: false }],
            items: [{ kind: 'assets', name: file }],
        }))
        vi.stubGlobal('fetch', vi.fn(async () => Response.json(response(24, rows).data)))
        deviceSyncState.status = { ...status, progress: {
            phase: 'files', peerId: 'one', done: 1024, total: 4096, percent: 25, files: { done: 1, total: 4 },
        } }
        const target = document.createElement('div')
        document.body.appendChild(target)
        const component = mount(RestSyncStatus, { target })
        try {
            const toggle = target.querySelector<HTMLButtonElement>('[data-testid=rest-sync] > button')!
            toggle.focus()
            toggle.click()
            await vi.waitFor(() => expect(target.querySelectorAll('li')).toHaveLength(24))
            expect(document.activeElement).toBe(toggle)
            const details = target.querySelector<HTMLElement>('[data-testid=rest-sync-details]')!
            const region = details.closest('section')!
            expect(region.id).toBe(toggle.getAttribute('aria-controls'))
            expect(region.getAttribute('aria-label')).toBe('전송 상세')
            const progress = target.querySelector('[role=progressbar]')!
            expect(progress.getAttribute('aria-valuenow')).toBe('25')
            expect(region.contains(progress)).toBe(false)
            expect(details.textContent).toContain('최근 10분 · 최대 24묶음 · 묶음당 16개')
            expect(details.textContent).toContain(file)
            expect(details.querySelector('select')).not.toBeNull()
            expect(details.querySelector('ul')!.classList.contains('overflow-y-auto')).toBe(false)
            const filters = details.querySelectorAll<HTMLButtonElement>('[aria-pressed]')
            expect(filters).toHaveLength(3)
            filters[1].focus()
            filters[1].click()
            await tick()
            expect(document.activeElement).toBe(filters[1])
            expect(details.querySelectorAll('li')).toHaveLength(12)
            expect(filters[1].getAttribute('aria-pressed')).toBe('true')
            toggle.focus()
            toggle.click()
            await tick()
            expect(document.activeElement).toBe(toggle)
            expect(toggle.hasAttribute('aria-controls')).toBe(false)
            expect(target.contains(region)).toBe(false)
        } finally {
            await unmount(component)
            target.remove()
        }
    })
    it('shows inbound batch bytes, the last interruption and names from the resting screen using GET only', async () => {
        const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json(response().data))
        vi.stubGlobal('fetch', fetch)
        const progress = { phase: 'apply' as const, peerId: 'one', percent: 0, done: 0, total: 2,
            direction: 'receive' as const, batch: { done: 512 * 1024, total: 1024 * 1024 } }
        deviceSyncState.status = { name: '내 PC', peers: [], inbound: status.inbound, inboundDevices: 2, progress, latestTransfer: batch() }
        const target = document.createElement('div')
        const component = mount(RestSyncStatus, { target })
        try {
            await tick()
            expect(target.textContent).toContain('구형 이름')
            expect(target.textContent).toContain('받기')
            expect(target.textContent).toContain('512 KB / 1.0 MB')
            expect(target.textContent).toContain('대화 1개')
            expect(target.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow')).toBe('50')
            expect(fetch).not.toHaveBeenCalled()
            const toggle = target.querySelector('button')!
            toggle.click()
            await vi.waitFor(() => expect(target.textContent).toContain('연우 · 주말 여행'))
            expect(toggle.getAttribute('aria-expanded')).toBe('true')
            expect(target.querySelector('[role=dialog]')).toBeNull()
            expect(syncActivity.open).toBe(false)
            deviceSyncState.status = { ...status, peers: [{ ...status.peers[0], state: 'offline', reconnecting: true,
                retryAttempt: 2, stoppedAt: progress }] }
            await tick()
            expect(target.textContent).toContain('재연결 2회차')
            expect(target.textContent).toContain('중단된 단계')
            expect(target.textContent).toContain('태블릿')
            expect(target.textContent).toContain('50%')
            expect(target.textContent).not.toContain('private-url')
            deviceSyncState.unreachable = true
            fetch.mockRejectedValueOnce(Error('brief loss'))
            await vi.waitFor(() => expect(target.textContent).toContain('이전 기록일 수 있습니다'))
            expect(target.textContent).toContain('연우 · 주말 여행')
            expect(fetch.mock.calls.every(([url, init]) => url === '/api/sync/activity' && init.method === 'GET'
                && !('x-activation-screen' in init.headers))).toBe(true)
            toggle.click()
            await tick()
            expect(target.querySelector('[data-testid=rest-sync-details]')).toBeNull()
        } finally { await unmount(component) }
    })
    it('uses indeterminate progress when a handoff is waiting for totals and labels paused devices', async () => {
        const target = document.createElement('div')
        deviceSyncState.status = { ...status, syncing: true }
        const component = mount(RestSyncStatus, { target, props: { switching: true } })
        try {
            await tick()
            const bar = target.querySelector('[role=progressbar]')
            expect(bar).toBeTruthy()
            expect(bar.hasAttribute('aria-valuenow')).toBe(false)
            deviceSyncState.status = { ...status, paused: { at: 1 } }
            await tick()
            expect(target.textContent).toContain('동기화 일시 중지')
            expect(target.querySelector('[role=progressbar]')).toBeNull()
        } finally { await unmount(component) }
    })
    it('reopens only an already open dialog after an automatic data reload', () => {
        for (const screen of ['home', 'sync'] as const) {
            syncActivity.open = false
            expect(syncReloadTarget(screen)).toBe(screen)
            expect(restoreSyncTarget(screen)).toBe(screen)
            expect(syncActivity.open).toBe(false)
            showSyncActivity()
            const target = syncReloadTarget(screen)
            expect(target).toBe(screen + '-details')
            syncActivity.open = false
            expect(restoreSyncTarget(target)).toBe(screen)
            expect(syncActivity.open).toBe(true)
        }
    })
    it('renders phase progress, refreshes a finished batch and closes without cancelling the actual run', async () => {
        const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
            Response.json(response(2, [batch({ direction: 'send', state: 'applied' })]).data))
            .mockResolvedValueOnce(Response.json(response(1).data))
        vi.stubGlobal('fetch', fetch)
        deviceSyncState.status = {
            ...status, transferRevision: 1, syncing: true,
            progress: { phase: 'files', peerId: 'one', percent: 25, done: 1024, total: 4096, files: { done: 2, total: 8 } },
        }
        syncActivity.manual = true
        showSyncActivity()
        const target = document.createElement('div')
        document.body.appendChild(target)
        const mounted = mount(DeviceSyncActivity, { target })
        try {
            const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!
            await vi.waitFor(() => expect(dialog()?.textContent).toContain('연우 · 주말 여행'))
            expect(dialog().textContent).toContain('동기화 상세')
            expect(dialog().querySelector('ul')!.classList.contains('overflow-y-auto')).toBe(true)
            expect(dialog().textContent).toContain('파일 2 / 8개')
            expect(dialog().querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('25')
            deviceSyncState.status = { ...status, transferRevision: 2 }
            await vi.waitFor(() => expect(dialog().textContent).toContain('상대 기기에 반영'))
            expect(dialog().querySelector('[role="progressbar"]')).toBeNull()
            const close = [...dialog().querySelectorAll('button')].find(b => b.textContent.trim() === '닫기')!
            close.click()
            await tick()
            expect(syncActivity.open).toBe(false)
            expect(syncActivity.manual).toBe(true)
            expect(fetch.mock.calls.every(([url, init]) => url === '/api/sync/activity' && init.method === 'GET')).toBe(true)
        } finally {
            await unmount(mounted)
            target.remove()
            document.body.removeAttribute('style')
        }
    })
    it('shows inbound work on a hub and resolves device names without displaying addresses', () => {
        expect(summarizeDeviceSync({ name: 'PC', peers: [], inboundDevices: 1, transferActive: true }, false)).toBe('syncing')
        expect(summarizeDeviceSync({ name: 'PC', peers: [], inboundDevices: 1, transferActive: true }, true)).toBe('offline')
        expect([...knownDevices(status)]).toEqual([['one', '태블릿'], ['two', '휴대폰']])
    })

    it('filters by peer and direction and distinguishes requests from confirmations', async () => {
        const batches = [
            batch(),
            batch({
                id: 2, peerId: 'two', direction: 'send', state: 'provided', bytes: 500,
                groups: [{ kind: 'assets', remove: false, count: 1 }],
                items: [{ kind: 'assets', name: '배경.webp', bytes: 500 }],
            }),
        ]
        const target = document.createElement('div')
        const component = mount(SyncTransferList, { target, props: {
            batches, status, characters: [{ chaId: 'cha', name: '연우' }],
        } })
        const click = async (label: string) => {
            const button = [...target.querySelectorAll('button')].find(el => el.textContent.trim() === label)
            expect(button).toBeDefined()
            button!.click()
            await tick()
        }
        try {
            await tick()
            expect(target.textContent).not.toContain('http://')
            expect(target.textContent).not.toContain('구형 이름')
            expect(target.textContent).toContain('배경.webp')
            expect(target.textContent).toContain('500 B')
            expect(target.textContent).toContain('전송 요청에 응답')
            expect(target.textContent).not.toContain('상대 기기에 반영')
            await click('받기')
            expect(target.textContent).toContain('이 기기에 반영')
            expect(target.textContent).toContain('연우 · 주말 여행')
            expect(target.textContent).toContain('메시지 79개')
            expect(target.textContent).not.toContain('배경.webp')
            const select = target.querySelector('select')!
            select.selectedIndex = 2
            expect(select.value).toBe('two')
            select.dispatchEvent(new Event('change', { bubbles: true }))
            await tick()
            expect(target.textContent).toContain('선택한 조건')
            await click('전체')
            expect(target.textContent).toContain('배경.webp')
            expect(target.textContent).not.toContain('주말 여행')
            const toggle = target.querySelector<HTMLButtonElement>('[aria-expanded]')!
            toggle.click()
            await tick()
            expect(toggle.getAttribute('aria-expanded')).toBe('false')
            expect(target.textContent).not.toContain('배경.webp')
        } finally { await unmount(component) }
    })

    it('prioritises live changes and shows removals, partial saves and interrupted transfers accurately', async () => {
        const target = document.createElement('div')
        const component = mount(SyncTransferList, { target, props: {
            status, characters: [{ chaId: 'cha', name: '연우', chats: [{ id: 'room', name: '지난 대화' }] }],
            batches: [
                batch({ id: 4, state: 'interrupted' }),
                batch({ id: 3, state: 'partial', written: 7, count: 20, groups: [{ kind: 'inlays', count: 20, remove: false }], items: [] }),
                batch({ id: 2, state: 'working', direction: 'send', groups: [{ kind: 'chat', count: 1, remove: true }],
                    items: [{ kind: 'chat', cha: 'cha', chat: 'room', remove: true }] }),
                batch({ id: 1, direction: 'send' }),
            ],
        } })
        try {
            await tick()
            expect(target.querySelector('li')!.textContent).toContain('보내는 중')
            expect(target.textContent).toContain('삭제')
            expect(target.textContent).toContain('연우 · 지난 대화')
            expect(target.textContent).toContain('일부 저장 · 7 / 20')
            expect(target.textContent).toContain('인레이 20개')
            expect(target.textContent).toContain('중단됨')
            expect(target.textContent).toContain('상대 기기에 반영')
        } finally { await unmount(component) }
    })
})
