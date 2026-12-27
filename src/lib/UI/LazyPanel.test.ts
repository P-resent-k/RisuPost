// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushSync, mount, tick, unmount } from 'svelte'
import type { Writable } from 'svelte/store'
import { isAnyGenerating } from 'src/ts/process/generationState'
import LazyPanel from './LazyPanel.svelte'
import Probe from './__fixtures__/PanelProbe.svelte'
import { lazyPanel, type LazyPanelSource } from './lazyPanel'

const state = vi.hoisted(() => ({ flush: vi.fn(), dirty: vi.fn(), reload: vi.fn() }))
vi.mock('src/lang', () => ({
    language: { loading: 'Loading', close: 'Close', renderGuard: {
        failed: 'Could not open', retry: 'Retry', frozenSaveFailed: 'Not saved',
        frozenSaving: 'Saving', frozenReload: 'Reload', frozenGenerating: 'Generating',
    } },
}))
vi.mock('src/ts/process/generationState', async () => ({
    isAnyGenerating: (await import('svelte/store')).writable(false),
}))
vi.mock('src/ts/storage/saveLoop.svelte', () => ({ flushSaves: state.flush, hasUnsavedChanges: state.dirty }))
vi.mock('src/ts/log', () => ({ addLog: vi.fn() }))
vi.mock('src/ts/log-capture', () => ({ nativeConsoleError: vi.fn() }))
vi.mock('src/ts/plugins/safeMode', () => ({ isSafeModeBoot: () => false, enterSafeMode: vi.fn() }))

let target: HTMLElement
let instance: ReturnType<typeof mount> | null
const close = vi.fn()
const onSelect = vi.fn()
function show(source: LazyPanelSource) {
    instance = mount(LazyPanel, { target, props: { source, close, picker: true, inputs: { onSelect } } })
    flushSync()
}
async function finish() {
    await tick()
    await tick()
    await tick()
    flushSync()
}
async function hide() {
    if (instance) await unmount(instance)
    instance = null
}
function click(label: string) {
    const button = [...target.querySelectorAll('button')].find(b => b.textContent === label)
    expect(button).toBeDefined()
    button!.click()
}

beforeEach(() => {
    target = document.createElement('div')
    document.body.appendChild(target)
    vi.stubGlobal('location', { reload: state.reload })
    vi.clearAllMocks()
    state.flush.mockResolvedValue(true)
    state.dirty.mockReturnValue(false)
})
afterEach(async () => {
    await hide()
    target.remove()
    vi.useRealTimers()
    vi.unstubAllGlobals()
})

describe('on-demand panels', () => {
    it('deduplicates in-flight requests and caches the definition without reopening a dismissed panel', async () => {
        let done!: (module: { default: typeof Probe }) => void
        const load = vi.fn(() => new Promise<{ default: typeof Probe }>(resolve => { done = resolve }))
        const source = lazyPanel('picker', load)
        expect(load).not.toHaveBeenCalled()
        show(source)
        expect(target.querySelector('[role=status]')).not.toBeNull()
        const shared = source.load()
        expect(load).toHaveBeenCalledTimes(1)
        click('Close')
        expect(close).toHaveBeenCalledOnce()
        await hide()
        done({ default: Probe })
        await shared
        expect(target.querySelector('input')).toBeNull()
        show(source)
        expect(target.querySelector('input')).not.toBeNull()
        expect(target.querySelector('[role=status]')).toBeNull()
        expect(load).toHaveBeenCalledTimes(1)
        const input = target.querySelector('input')!
        input.value = 'draft'
        input.dispatchEvent(new Event('input', { bubbles: true }))
        click('Choose')
        expect(onSelect).toHaveBeenCalledWith('draft')
        click('Done')
        expect(close).toHaveBeenCalledTimes(2)
    })

    it('keeps close and retry available when a chunk cannot load, without reloading', async () => {
        const load = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ default: Probe })
        show(lazyPanel('picker', load))
        await finish()
        expect(target.querySelector('[role=alert]')?.textContent).toBe('Could not open')
        click('Retry')
        await finish()
        expect(target.querySelector('input')).not.toBeNull()
        expect(load).toHaveBeenCalledTimes(2)
        expect(state.reload).not.toHaveBeenCalled()
    })

    it('can retry a stalled request and ignores its late rejection', async () => {
        vi.useFakeTimers()
        let reject!: (error: Error) => void
        const load = vi.fn().mockImplementationOnce(() => new Promise((_, fail) => { reject = fail }))
            .mockResolvedValueOnce({ default: Probe })
        const source = lazyPanel('slow', load)
        show(source)
        await vi.advanceTimersByTimeAsync(12_000)
        click('Retry')
        await finish()
        expect(load).toHaveBeenCalledTimes(2)
        expect(target.querySelector('input')).not.toBeNull()
        reject(new Error('late failure'))
        await finish()
        expect(source.component).toBe(Probe)
        expect(target.querySelector('[role=alert]')).toBeNull()
    })

    it('Escape dismisses the pending popup without acting on the underlying page', async () => {
        const behind = vi.fn()
        document.addEventListener('keydown', behind)
        try {
            show(lazyPanel('pending', () => new Promise(() => {})))
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
            expect(close).toHaveBeenCalledOnce()
            expect(behind).not.toHaveBeenCalled()
            await hide()
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
            expect(behind).toHaveBeenCalledOnce()
        } finally { document.removeEventListener('keydown', behind) }
    })

    it('offers recovery for a stalled import and never reloads over a failed or superseded save', async () => {
        vi.useFakeTimers()
        show(lazyPanel('slow', () => new Promise(() => {})))
        await vi.advanceTimersByTimeAsync(12_000)
        state.flush.mockResolvedValueOnce(false)
        click('Reload')
        await finish()
        expect(state.reload).not.toHaveBeenCalled()
        expect(target.textContent).toContain('Not saved')
        state.dirty.mockReturnValueOnce(true)
        click('Reload')
        await finish()
        expect(state.reload).not.toHaveBeenCalled()
        let resume!: (saved: boolean) => void
        state.flush.mockReturnValueOnce(new Promise(resolve => { resume = resolve }))
        click('Reload')
        await hide()
        resume(true)
        await finish()
        expect(state.reload).not.toHaveBeenCalled()
    })

    it('allows a user-requested refresh after a clean save', async () => {
        show(lazyPanel('offline', async () => { throw new Error('version changed') }))
        await finish()
        click('Reload')
        await finish()
        expect(state.flush).toHaveBeenCalledOnce()
        expect(state.reload).toHaveBeenCalledOnce()
    })

    it('keeps a live reply on screen even when generation starts during a refresh request', async () => {
        const generating = isAnyGenerating as Writable<boolean>
        show(lazyPanel('offline', async () => { throw new Error('offline') }))
        await finish()
        try {
            generating.set(true)
            await finish()
            click('Reload')
            expect(state.flush).not.toHaveBeenCalled()
            generating.set(false)
            await finish()
            state.flush.mockImplementationOnce(async () => { generating.set(true); return true })
            click('Reload')
            await finish()
            expect(state.flush).toHaveBeenCalledOnce()
            expect(state.reload).not.toHaveBeenCalled()
        } finally { generating.set(false) }
    })
})
