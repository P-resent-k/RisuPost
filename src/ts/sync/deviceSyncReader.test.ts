import { afterEach, describe, expect, it, vi } from 'vitest'

const seen = vi.hoisted(() => vi.fn())
vi.mock('../globalApi.svelte', () => ({ forageStorage: { createAuth: async () => 'auth' } }))
vi.mock('../storage/nodeStorage', () => ({ NodeStorage: { currentSessionId: () => 'screen' } }))
vi.mock('./screenRest.svelte', () => ({ isScreenResting: () => true }))
vi.mock('./screenPresence.svelte', () => ({ startScreenPresence: () => {} }))
vi.mock('./continueElsewhere.svelte', () => ({ startContinueTracking: () => {} }))
vi.mock('./dataEpoch', () => ({ dataEpoch: { observe: seen }, SYNC_DATA_ARRIVED_EVENT: 'arrived' }))

const {
    deviceSyncState, refreshDeviceSync, startDeviceSyncPolling, stopDeviceSyncPolling, syncApi, webSession,
} = await import('./deviceSyncStatus.svelte')

function reply(epoch: number, extra = {}) {
    return Response.json({ name: 'local', peers: [], dataEpoch: epoch, ...extra })
}

function delayed() {
    let finish!: (response: Response) => void
    const promise = new Promise<Response>(resolve => { finish = resolve })
    return { promise, finish }
}

afterEach(() => {
    stopDeviceSyncPolling()
    deviceSyncState.status = null
    deviceSyncState.unreachable = false
    Object.assign(webSession, { personal: false, version: '', arch: '' })
    vi.unstubAllGlobals()
    vi.useRealTimers()
    seen.mockClear()
})

describe('shared device status reader', () => {
    it('shows the first wake immediately and reads the latest revision once after a burst', async () => {
        vi.useFakeTimers()
        vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }))
        vi.stubGlobal('window', {})
        const fetch = vi.fn()
            .mockResolvedValueOnce(reply(1, { eventRevision: 1, otherScreens: 1 }))
            .mockResolvedValueOnce(Response.json({ revision: 2 }))
            .mockResolvedValueOnce(reply(2, { eventRevision: 2, otherScreens: 1 }))
            .mockResolvedValueOnce(Response.json({ revision: 3 }))
            .mockResolvedValueOnce(reply(6, { eventRevision: 6, otherScreens: 1 }))
            .mockReturnValueOnce(delayed().promise)
        vi.stubGlobal('fetch', fetch)
        startDeviceSyncPolling()
        await vi.advanceTimersByTimeAsync(1)
        expect(deviceSyncState.status?.dataEpoch).toBe(2)
        expect(fetch).toHaveBeenCalledTimes(4)
        await vi.advanceTimersByTimeAsync(100)
        expect(deviceSyncState.status?.dataEpoch).toBe(6)
        expect(fetch.mock.calls[5][0]).toBe('/api/sync/events/6')
        expect(seen.mock.calls).toEqual([[1], [2], [6]])
    })
    it('recovers from a failed status read in 350ms and does not activate a resting screen', async () => {
        vi.useFakeTimers()
        vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }))
        vi.stubGlobal('window', {})
        const fetch = vi.fn().mockRejectedValueOnce(Error('transient')).mockResolvedValueOnce(reply(42))
        vi.stubGlobal('fetch', fetch)
        startDeviceSyncPolling()
        await refreshDeviceSync()
        expect(deviceSyncState.unreachable).toBe(true)
        await vi.advanceTimersByTimeAsync(349)
        expect(fetch).toHaveBeenCalledTimes(1)
        await vi.advanceTimersByTimeAsync(1)
        expect(deviceSyncState.unreachable).toBe(false)
        expect(deviceSyncState.status?.dataEpoch).toBe(42)
        expect(fetch).toHaveBeenCalledTimes(2)
        expect(fetch.mock.calls[1][1].headers['x-risu-resting']).toBe('1')
        expect(fetch.mock.calls[1][1].headers['x-activation-screen']).toBeUndefined()
    })
    it('does not wait on a suspended status read when the phone comes back', async () => {
        const page = Object.assign(new EventTarget(), { visibilityState: 'visible' })
        vi.stubGlobal('document', page)
        vi.stubGlobal('window', {})
        const slow = delayed()
        const fetch = vi.fn().mockReturnValueOnce(slow.promise).mockResolvedValueOnce(reply(67))
        vi.stubGlobal('fetch', fetch)
        startDeviceSyncPolling()
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
        page.visibilityState = 'hidden'
        page.dispatchEvent(new Event('visibilitychange'))
        expect(fetch.mock.calls[0][1].signal.aborted).toBe(true)
        page.visibilityState = 'visible'
        page.dispatchEvent(new Event('visibilitychange'))
        await vi.waitFor(() => expect(deviceSyncState.status?.dataEpoch).toBe(67))
        slow.finish(reply(12))
        expect(fetch).toHaveBeenCalledTimes(2)
        expect(seen.mock.calls).toEqual([[67]])
    })
    it('updates web server identity on unchanged status bodies and drops it on a non-web host', async () => {
        const status = { name: 'local', peers: [], dataEpoch: 5 }
        const web = (version: string) => Response.json(status, { headers: {
            'x-risupost-web': '1', 'x-risupost-web-version': version, 'x-risupost-web-arch': 'aarch64',
        } })
        vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(web('1.6.0')).mockResolvedValueOnce(web('1.6.1'))
            .mockResolvedValueOnce(Response.json(status)))
        const original = await refreshDeviceSync()
        expect(webSession).toMatchObject({ personal: true, version: '1.6.0', arch: 'ARM64' })
        expect(await refreshDeviceSync()).toBe(original)
        expect(webSession.version).toBe('1.6.1')
        await refreshDeviceSync()
        expect(webSession).toMatchObject({ personal: false, version: '', arch: '' })
    })

    it('coalesces simultaneous reads, reuses identical snapshots and honours the periodic freshness limit', async () => {
        const fetch = vi.fn(async () => reply(4))
        vi.stubGlobal('fetch', fetch)
        const [a, b] = await Promise.all([refreshDeviceSync(), refreshDeviceSync()])
        expect(a).toBe(b)
        expect(fetch).toHaveBeenCalledTimes(1)
        expect(await refreshDeviceSync({ maxAgeMs: 2_000 })).toBe(a)
        expect(fetch).toHaveBeenCalledTimes(1)
        expect(await refreshDeviceSync()).toBe(a)
        expect(fetch).toHaveBeenCalledTimes(2)
        expect(seen).toHaveBeenCalledTimes(2)
    })

    it('discards a read overtaken by a pause and shares one fresh read across all callers', async () => {
        const first = delayed()
        const fetch = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce(Response.json({ ok: true }))
            .mockResolvedValueOnce(reply(8))
        vi.stubGlobal('fetch', fetch)
        const before = refreshDeviceSync()
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
        await syncApi('/api/sync/pause', { paused: false })
        const after = refreshDeviceSync()
        expect(after).toBe(before)
        first.finish(reply(1))
        expect((await after)?.dataEpoch).toBe(8)
        expect(fetch).toHaveBeenCalledTimes(3)
        expect(seen.mock.calls).toEqual([[8]])
    })

    it('coalesces event bursts during a request without losing the final change', async () => {
        const first = delayed()
        const fetch = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce(reply(3))
        vi.stubGlobal('fetch', fetch)
        const before = refreshDeviceSync()
        const events = Array.from({ length: 50 }, () => refreshDeviceSync({ afterChange: true }))
        first.finish(reply(2))
        expect((await Promise.all([before, ...events])).every(s => s?.dataEpoch === 3)).toBe(true)
        expect(fetch).toHaveBeenCalledTimes(2)
        expect(seen.mock.calls).toEqual([[3]])
    })

    it('keeps the last valid peer list on invalid JSON, a partial response, or a network error', async () => {
        const fetch = vi.fn().mockResolvedValueOnce(reply(7))
            .mockResolvedValueOnce(new Response('{')).mockResolvedValueOnce(Response.json({}))
            .mockRejectedValueOnce(Error('offline')).mockResolvedValueOnce(reply(9))
        vi.stubGlobal('fetch', fetch)
        const last = await refreshDeviceSync()
        for (let n = 0; n < 3; n++) {
            expect(await refreshDeviceSync()).toBe(last)
            expect(deviceSyncState.unreachable).toBe(true)
        }
        expect((await refreshDeviceSync())?.dataEpoch).toBe(9)
        expect(deviceSyncState.unreachable).toBe(false)
        expect(seen.mock.calls).toEqual([[7], [9]])
    })

    it('aborts a stopped read, even when fetch ignores cancellation, and protects the next reader', async () => {
        const slow = delayed()
        const fetch = vi.fn().mockReturnValueOnce(slow.promise).mockResolvedValueOnce(reply(20))
        vi.stubGlobal('fetch', fetch)
        const pending = refreshDeviceSync()
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
        stopDeviceSyncPolling()
        expect(fetch.mock.calls[0][1].signal.aborted).toBe(true)
        expect(await pending).toBeNull()
        expect((await refreshDeviceSync())?.dataEpoch).toBe(20)
        slow.finish(Response.json({ name: 'old', dataEpoch: 12, peers: [] }, { headers: { 'x-risupost-web': '1' } }))
        await new Promise(resolve => setTimeout(resolve, 0))
        expect(deviceSyncState.status?.dataEpoch).toBe(20)
        expect(webSession.personal).toBe(false)
        expect(seen.mock.calls).toEqual([[20]])
    })

    it('releases an unresponsive reader at its deadline so the next read can recover', async () => {
        vi.useFakeTimers()
        const fetch = vi.fn().mockReturnValueOnce(delayed().promise).mockResolvedValueOnce(reply(2))
        vi.stubGlobal('fetch', fetch)
        const read = refreshDeviceSync()
        await vi.advanceTimersByTimeAsync(12_000)
        expect(await read).toBeNull()
        expect(deviceSyncState.unreachable).toBe(true)
        expect((await refreshDeviceSync())?.dataEpoch).toBe(2)
        expect(deviceSyncState.unreachable).toBe(false)
    })

    it('stops a live watch while hidden and obtains one fresh snapshot on return', async () => {
        const page = Object.assign(new EventTarget(), { visibilityState: 'visible' })
        vi.stubGlobal('document', page)
        vi.stubGlobal('window', {})
        const fetch = vi.fn().mockResolvedValueOnce(reply(1, { eventRevision: 1, otherScreens: 1 }))
            .mockReturnValueOnce(delayed().promise).mockResolvedValueOnce(reply(2))
        vi.stubGlobal('fetch', fetch)
        startDeviceSyncPolling()
        startDeviceSyncPolling()
        await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
        expect(fetch.mock.calls[1][0]).toBe('/api/sync/events/1')
        page.visibilityState = 'hidden'
        page.dispatchEvent(new Event('visibilitychange'))
        expect(fetch.mock.calls[1][1].signal.aborted).toBe(true)
        page.visibilityState = 'visible'
        page.dispatchEvent(new Event('visibilitychange'))
        await vi.waitFor(() => expect(deviceSyncState.status?.dataEpoch).toBe(2))
        expect(fetch).toHaveBeenCalledTimes(3)
    })
})
