// Keep native scrolling, text selection and copy available on an inactive
// snapshot. Making the entire main element inert breaks wheel and touch
// scrolling. The activation banner and dialog portals live outside main.
export function readOnlyScreen(node: HTMLElement, enabled: boolean) {
    const events = ['click', 'dblclick', 'auxclick', 'submit', 'beforeinput', 'paste', 'cut', 'drop',
        'dragstart', 'dragover', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend',
        'keydown', 'keyup', 'keypress', 'focusin']
    let active = false
    function guard(event: Event) {
        const target = event.target
        if (!(target instanceof Element)) return
        const key = event instanceof KeyboardEvent
        if (!node.contains(target) && !(key && (target === document.body || target === document.documentElement))) return
        if (event.type === 'focusin' && target instanceof HTMLElement && target.matches('input,textarea,select,button,a,[contenteditable]')) {
            target.blur()
        }
        // Stop app shortcuts/gesture handlers, leaving default selection,
        // wheel and touch scrolling to the browser.
        event.stopImmediatePropagation()
        if (/^(pointer|mouse|touch|focus)/.test(event.type)) return
        if (key && (['Tab', 'PageUp', 'PageDown', 'Home', 'End', 'ArrowDown', 'ArrowUp'].includes(event.key)
            || ((event.ctrlKey || event.metaKey) && ['a', 'c', 'f'].includes(event.key.toLowerCase())))) return
        event.preventDefault()
    }
    function update(next: boolean) {
        if (active === next) return
        active = next
        if (next && document.activeElement instanceof HTMLElement && node.contains(document.activeElement)) {
            document.activeElement.blur()
        }
        node.toggleAttribute('data-rp-read-only', next)
        for (const name of events) {
            if (next) window.addEventListener(name, guard, { capture: true, passive: false })
            else window.removeEventListener(name, guard, true)
        }
    }
    update(enabled)
    return { update, destroy: () => update(false) }
}
