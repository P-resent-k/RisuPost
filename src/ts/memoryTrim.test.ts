import { afterEach, expect, it, vi } from 'vitest'

vi.mock('./gui/lowSpec.svelte', () => ({ isLowSpecDevice: () => true }))
import { initMemoryTrim, registerMemoryTrimHook } from './memoryTrim'

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

it('coalesces Android and low-spec trims and keeps a quick app switch warm without delaying pressure', async () => {
    vi.useFakeTimers()
    const page = Object.assign(new EventTarget(), { visibilityState: 'visible' })
    const shell = new EventTarget()
    vi.stubGlobal('document', page)
    vi.stubGlobal('window', shell)
    const hook = vi.fn()
    const remove = registerMemoryTrimHook(hook)
    const change = (state: string) => {
        page.visibilityState = state
        page.dispatchEvent(new Event('visibilitychange'))
    }
    const memory = (level: number) => shell.dispatchEvent(Object.assign(new Event('risupost-memory-trim'), { detail: { level } }))
    try {
        initMemoryTrim()
        change('hidden')
        await vi.advanceTimersByTimeAsync(500)
        change('visible')
        memory(20)
        await vi.advanceTimersByTimeAsync(5_000)
        expect(hook).not.toHaveBeenCalled()
        change('hidden')
        await vi.advanceTimersByTimeAsync(4_001)
        memory(20)
        memory(20)
        expect(hook.mock.calls).toEqual([[20]])
        memory(15)
        change('visible')
        memory(80)
        expect(hook.mock.calls).toEqual([[20], [15], [80]])
        change('hidden')
        memory(20)
        await vi.advanceTimersByTimeAsync(5_000)
        expect(hook.mock.calls).toEqual([[20], [15], [80], [20]])
    } finally { remove() }
})
