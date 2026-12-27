// Centralized JS memory-trim coordinator.
// Native shells (Android MainActivity.onTrimMemory / onStop, iOS didReceiveMemoryWarning)
// dispatch `window.dispatchEvent(new CustomEvent('risupost-memory-trim', { detail: { level } }))`.
// On low-spec / mobile devices, hiding the tab while idle also triggers a light trim.
import { isLowSpecDevice } from './gui/lowSpec.svelte'

type TrimHook = (level: number) => void
const hooks = new Set<TrimHook>()
let initialized = false
let hiddenTimer: ReturnType<typeof setTimeout> | null = null

export function registerMemoryTrimHook(fn: TrimHook): () => void {
    hooks.add(fn)
    return () => hooks.delete(fn)
}

export function runMemoryTrim(level = 20) {
    for (const hook of hooks) {
        try {
            hook(level)
        } catch (err) {
            console.warn('[memoryTrim] hook error:', err)
        }
    }
}

export function initMemoryTrim() {
    if (initialized || typeof window === 'undefined') return
    initialized = true
    // The shell and the low-memory WebView can report the same background
    // transition. Never scan all inactive chats twice, or on a late callback
    // after the user has returned. Actual memory pressure is never deferred.
    let trimmedHidden = false
    function backgroundTrim() {
        if (trimmedHidden || document.visibilityState !== 'hidden') return
        trimmedHidden = true
        runMemoryTrim(20)
    }
    window.addEventListener('risupost-memory-trim', (e: Event) => {
        const level = Number((e as CustomEvent<{ level?: number }>)?.detail?.level ?? 15)
        if (level === 20 && typeof document !== 'undefined') return backgroundTrim()
        runMemoryTrim(Number.isFinite(level) ? level : 15)
    })
    if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState !== 'hidden') trimmedHidden = false
            if (hiddenTimer) {
                clearTimeout(hiddenTimer)
                hiddenTimer = null
            }
            if (document.visibilityState === 'hidden' && isLowSpecDevice()) {
                hiddenTimer = setTimeout(() => {
                    hiddenTimer = null
                    backgroundTrim()
                }, 4_000)
            }
        })
    }
}
