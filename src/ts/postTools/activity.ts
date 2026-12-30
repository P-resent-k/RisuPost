import { derived, writable } from 'svelte/store'
import { artworkBusy } from './artActivity'
import type { PostTab } from './panel'

/** More than one tool may be open, and an image save can run inside a
 * generation. Only the final release may let the phone go idle. */
const running = writable(new Map<symbol, PostTab>())
export const activeTools = derived(running, tasks => new Set(tasks.values()))
export const panelBusy = derived(running, tasks => tasks.size > 0)
// A chat-initiated draw should keep the device awake but never trap an
// unrelated dialog in its close confirmation.
export const transferBusy = writable(false)
export const toolsBusy = derived([panelBusy, artworkBusy, transferBusy], ([panel, drawing, copying]) => panel || drawing || copying)
export const closeWarning = writable(false)

export function beginTool(tab: PostTab, signal?: AbortSignal) {
    const handle = Symbol(tab)
    if (signal?.aborted) return () => {}
    running.update(tasks => tasks.set(handle, tab))
    let released = false
    function release() {
        if (released) return
        released = true
        signal?.removeEventListener('abort', release)
        running.update(tasks => {
            tasks.delete(handle)
            if (!tasks.size) closeWarning.set(false)
            return tasks
        })
    }
    signal?.addEventListener('abort', release, { once: true })
    return release
}
