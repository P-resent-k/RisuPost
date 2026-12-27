import { afterEach, describe, expect, it, vi } from 'vitest'
import { beforeOpeningChat, setEditorCheck, trackHomeArrival, reopeningAfterSync, takeReopenTarget } from './editorEntry'

function pending() {
    let resolve!: () => void
    const promise = new Promise<void>(r => { resolve = r })
    return { promise, resolve }
}

afterEach(() => setEditorCheck())

describe('entering a conversation during a home update', () => {
    it('does not delay a local open', () => {
        const open = vi.fn()
        expect(beforeOpeningChat('alice', open)).toBeNull()
        expect(open).not.toHaveBeenCalled()
    })
    it('applies the newest selection only after the whole receipt queue', async () => {
        const a = pending(), b = pending()
        const open = vi.fn()
        trackHomeArrival(a.promise)
        const first = beforeOpeningChat('alice', () => open('alice'))
        const last = beforeOpeningChat('bob', () => open('bob'))
        trackHomeArrival(a.promise.then(() => b.promise))
        a.resolve()
        await first
        expect(open).not.toHaveBeenCalled()
        b.resolve()
        await last
        expect(open.mock.calls).toEqual([['bob']])
    })
    it('awaits an arrival during the reservation before rechecking the displayed epoch', async () => {
        const incoming = pending()
        const open = vi.fn()
        const check = vi.fn(async () => 'open' as const)
        setEditorCheck(check)
        const done = beforeOpeningChat('alice', open)
        trackHomeArrival(incoming.promise)
        await Promise.resolve()
        expect(open).not.toHaveBeenCalled()
        incoming.resolve()
        await done
        expect(check).toHaveBeenCalledTimes(2)
        expect(open).toHaveBeenCalledOnce()
    })
    it('bounds retries and cancels a delayed selection on logout', async () => {
        const open = vi.fn()
        const check = vi.fn(async () => 'retry' as const)
        setEditorCheck(check)
        await beforeOpeningChat('alice', open)
        expect(check).toHaveBeenCalledTimes(4)
        setEditorCheck(async () => 'open')
        const pending = beforeOpeningChat('alice', open)
        setEditorCheck()
        await pending
        expect(open).not.toHaveBeenCalled()
    })
    it('carries only the selected character through one necessary reload', async () => {
        const open = vi.fn()
        const work = pending()
        trackHomeArrival(work.promise)
        const done = beforeOpeningChat('alice', open)
        reopeningAfterSync()
        work.resolve()
        await done
        expect(open).not.toHaveBeenCalled()
        expect(takeReopenTarget()).toBe('alice')
        expect(takeReopenTarget()).toBeNull()
    })
})
