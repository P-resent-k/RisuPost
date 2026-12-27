import { isIOS } from '../platform'

/**
 * Safari (also home-screen apps) may cover the layout viewport with the
 * keyboard and pan it. WKWebView normally resizes via keyboardLayoutGuide.
 * Only compensate for a real remaining obstruction. Never follow toolbar
 * animations or interfere with pinch zoom.
 */
export function keyboardFrame(layoutHeight: number, viewport: Pick<VisualViewport,'height'|'scale'|'pageTop'>) {
    if (Math.abs(viewport.scale - 1) > 0.01 || !Number.isFinite(viewport.height) ||
        viewport.height < 120 || layoutHeight - viewport.height < 96) return null
    return { height: Math.floor(viewport.height), top: Math.max(0, Math.round(viewport.pageTop || 0)) }
}

/** Sizes are in layout pixels after UI scaling. The toolbar can occupy more
 * than one row. Leave space for it and the pinned composer's vertical padding
 * before allocating the remaining height to the scrollable text field. */
export function composerTextLimit(frame: number, controls?: number) {
    const normal = Math.max(44, Math.round(frame * 0.55))
    if (controls === undefined) return normal
    return Math.max(36, Math.min(normal, Math.floor(frame * 0.78) - controls - 16))
}

export function composerViewport(input: HTMLTextAreaElement) {
    if (!isIOS() || !window.visualViewport) return
    const viewport = window.visualViewport
    const root = document.getElementById('app')
    if (!root) return

    let frame = 0, watching = false, applied = false
    const reset = () => {
        if (!applied) return
        root.style.removeProperty('--rp-keyboard-height')
        root.style.removeProperty('--rp-keyboard-top')
        root.removeAttribute('data-rp-keyboard')
        applied = false
    }
    const update = () => {
        frame = 0
        if (!watching || document.activeElement !== input || !input.closest('[data-composer][data-pinned=true]')) {
            reset()
            return
        }
        const size = keyboardFrame(window.innerHeight, viewport)
        if (!size) { reset(); return }
        root.style.setProperty('--rp-keyboard-height', size.height + 'px')
        root.style.setProperty('--rp-keyboard-top', size.top + 'px')
        root.setAttribute('data-rp-keyboard', '')
        applied = true
    }
    const queue = () => { if (!frame) frame = requestAnimationFrame(update) }
    const focus = () => {
        if (watching) return
        watching = true
        viewport.addEventListener('resize', queue)
        viewport.addEventListener('scroll', queue)
        window.addEventListener('resize', queue)
        queue()
    }
    const blur = () => {
        watching = false
        viewport.removeEventListener('resize', queue)
        viewport.removeEventListener('scroll', queue)
        window.removeEventListener('resize', queue)
        if (frame) cancelAnimationFrame(frame)
        frame = 0
        reset()
    }
    input.addEventListener('focus', focus)
    input.addEventListener('blur', blur)
    if (document.activeElement === input) focus()
    return { destroy() {
        input.removeEventListener('focus', focus)
        input.removeEventListener('blur', blur)
        blur()
    } }
}
