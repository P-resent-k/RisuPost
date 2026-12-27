import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const center = vi.hoisted(() => ({
    notify: vi.fn(), deleteNotification: vi.fn(), notificationState: { list: [] as unknown[] },
}))
vi.mock('../notifications/center.svelte', () => center)
vi.mock('../../lang', () => ({ language: { appUpdate: {
    notifyTitle: (v: string) => 'New ' + v, webNotice: (v: string) => 'Server ' + v,
} } }))

const request = vi.fn<typeof fetch>()
let stop: (() => void) | undefined
const release = (version: string) => Response.json({ version })

async function session(version = '1.6.0') {
    vi.resetModules()
    const { webSession, webHostInfo } = await import('./personal.svelte')
    Object.assign(webSession, webHostInfo(new Headers({
        'x-risupost-web': '1', 'x-risupost-web-version': version, 'x-risupost-web-arch': 'aarch64',
    })))
    const updates = await import('./update.svelte')
    return { ...updates, webSession, webHostInfo }
}

beforeEach(() => {
    vi.useFakeTimers()
    localStorage.clear()
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    vi.stubGlobal('fetch', request)
})

afterEach(() => {
    stop?.()
    stop = undefined
    request.mockReset()
    center.notificationState.list = []
    vi.unstubAllGlobals()
    vi.clearAllMocks()
    vi.restoreAllMocks()
    vi.useRealTimers()
})

describe('personal web release checks', () => {
    it('identifies the server build separately and leaves other hosts and legacy servers alone', async () => {
        const { webSession, webHostInfo, checkWebUpdate } = await session()
        expect(webSession).toMatchObject({ personal: true, arch: 'ARM64', version: '1.6.0' })
        Object.assign(webSession, webHostInfo(new Headers({ 'x-risupost-web-version': '1.2.3' })))
        expect(webSession).toMatchObject({ personal: false, version: '', arch: '' })
        await checkWebUpdate()
        Object.assign(webSession, webHostInfo(new Headers({ 'x-risupost-web': '1' })))
        expect(webSession).toMatchObject({ personal: true, version: '' })
        await checkWebUpdate()
        expect(request).not.toHaveBeenCalled()
    })

    it('uses a single same-origin check, preserves a read notice on reload and removes it after upgrade', async () => {
        const updater = await session()
        request.mockResolvedValueOnce(release('1.10.0')).mockResolvedValueOnce(release('1.10.0'))
        stop = updater.watchWebUpdates()
        expect(request).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(3000)
        expect(request).toHaveBeenCalledWith('/web/check-update', expect.objectContaining({ method: 'POST', redirect: 'error' }))
        expect(updater.availableWebVersion()).toBe('1.10.0')
        expect(center.notify).toHaveBeenCalledWith(expect.objectContaining({
            kind: 'system', event: 'system.webUpdate', target: { type: 'settings', page: 30 },
            title: 'New 1.10.0', body: 'Server 1.6.0',
        }))
        center.notificationState.list = [{ ...center.notify.mock.calls[0][0], read: true }]
        stop()
        const reloaded = await session()
        stop = reloaded.watchWebUpdates()
        await vi.advanceTimersByTimeAsync(60_000)
        expect(request).toHaveBeenCalledTimes(1)
        await Promise.all([reloaded.checkWebUpdate(), reloaded.checkWebUpdate()])
        expect(request).toHaveBeenCalledTimes(2)
        expect(center.notify).toHaveBeenCalledTimes(1)
        expect(center.deleteNotification).not.toHaveBeenCalled()
        stop()
        const upgraded = await session('1.10.0')
        stop = upgraded.watchWebUpdates()
        expect(upgraded.availableWebVersion()).toBe('')
        expect(center.deleteNotification).toHaveBeenCalledWith('risupost-web-update')
    })

    it('does not contact the server while hidden or opted out, but allows a manual check', async () => {
        const updater = await session()
        const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
        request.mockResolvedValueOnce(release('1.6.0')).mockResolvedValueOnce(release('1.6.2'))
        stop = updater.watchWebUpdates()
        await vi.advanceTimersByTimeAsync(6 * 3600_000)
        expect(request).not.toHaveBeenCalled()
        visible.mockReturnValue('visible')
        document.dispatchEvent(new Event('visibilitychange'))
        await vi.advanceTimersByTimeAsync(3000)
        expect(request).toHaveBeenCalledTimes(1)
        expect(center.notify).not.toHaveBeenCalled()
        updater.setAutoWebUpdate(false)
        await vi.advanceTimersByTimeAsync(24 * 3600_000)
        expect(request).toHaveBeenCalledTimes(1)
        await updater.checkWebUpdate()
        expect(updater.availableWebVersion()).toBe('1.6.2')
        expect(center.notify).toHaveBeenCalledTimes(1)
        stop()
        stop = undefined
        expect((await session()).webUpdate.auto).toBe(false)
    })

    it('backs off on failures and never announces malformed versions, previews or downgrades', async () => {
        const updater = await session()
        request.mockResolvedValueOnce(new Response('', { status: 429 }))
            .mockRejectedValueOnce(Error('offline'))
            .mockResolvedValueOnce(release('v1.7.0'))
            .mockResolvedValueOnce(release('1.7.0-beta.1'))
            .mockResolvedValueOnce(release('1.5.2'))
        stop = updater.watchWebUpdates()
        await vi.advanceTimersByTimeAsync(3000)
        expect(updater.webUpdate.result.rateLimited).toBe(true)
        await vi.advanceTimersByTimeAsync(15 * 60_000 - 1)
        expect(request).toHaveBeenCalledTimes(1)
        await vi.advanceTimersByTimeAsync(1)
        expect(request).toHaveBeenCalledTimes(2)
        for (let i = 0; i < 2; i++) {
            await updater.checkWebUpdate()
            expect(updater.webUpdate.result.checkedAt).toBe(0)
            expect(updater.webUpdate.result.failedAt).toBeGreaterThan(0)
        }
        await updater.checkWebUpdate()
        expect(updater.webUpdate.result.failedAt).toBe(0)
        expect(updater.availableWebVersion()).toBe('')
        expect(center.notify).not.toHaveBeenCalled()
    })

    it('cancels a background check on opt-out without dropping a subsequent manual check', async () => {
        const updater = await session()
        let finish!: (value: Response) => void
        request.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
            .mockResolvedValueOnce(release('1.6.1'))
        stop = updater.watchWebUpdates()
        const first = updater.checkWebUpdate(false)
        updater.setAutoWebUpdate(false)
        expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true)
        expect(updater.webUpdate.checking).toBe(false)
        await updater.checkWebUpdate()
        finish(release('9.9.9'))
        await first
        expect(updater.availableWebVersion()).toBe('1.6.1')
        expect(center.notify).toHaveBeenCalledTimes(1)
    })

    it('ignores a late response after leaving the server', async () => {
        const updater = await session()
        let finish!: (value: Response) => void
        request.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
        const cleanup = updater.watchWebUpdates()
        const pending = updater.checkWebUpdate()
        cleanup()
        expect(request.mock.calls[0][1]?.signal?.aborted).toBe(true)
        finish(release('2.0.0'))
        await pending
        expect(updater.webUpdate.checking).toBe(false)
        expect(updater.webUpdate.result.checkedAt).toBe(0)
        expect(center.notify).not.toHaveBeenCalled()
    })
})
