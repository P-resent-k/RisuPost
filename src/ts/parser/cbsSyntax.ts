// Keep the plain-text fast path identical for the normal parser and the
// before/after-send passes. A lone CSS {#id is not a legacy {# ... #} block.
export function hasPotentialCbs(text: string): boolean {
    if (!text) return false
    if (text.includes('{{')) return true
    if (text.includes('{#') && text.includes('#}')) return true
    return text.includes('<') && /<(?:user|bot|char)>/i.test(text)
}

// The display pipeline consumes these commands before either CBS engine runs.
// Require a complete flat literal: in particular, never skip a nested macro.
const passthrough = /^\{\{(?:img|image|video|audio|bg|asset|asset_prompt|inlay|inlayed|inlayeddata|raw|slot|data)(?:::[^{}#]*)?\}\}$/
export function isLiteralMediaTag(tag: string) {
    return passthrough.test(tag) && !/<(?:user|bot|char)>/i.test(tag)
}

// An editable Svelte message has no monotonic revision number. Check the
// exact source on every visit; skipping by id, index or a prefix length would
// silently lose writes after edits, rerolls, or branches.
export function createHistoryScan() {
    let plain = new WeakMap<object, string>()
    let units = 0
    function clear() {
        plain = new WeakMap()
        units = 0
    }
    function skip(message: { data: string }) {
        const text = message.data
        if (typeof text !== 'string') return false
        if (plain.get(message) === text) return true
        if (hasPotentialCbs(text) && !isLiteralMediaTag(text)) {
            plain.delete(message)
            return false
        }
        // Count the references conservatively even when the message would
        // have retained its own string. An eviction only repeats the scan.
        if (text.length <= 64 * 1024) {
            if (units + text.length + 32 > 6 * 1024 * 1024) clear()
            plain.set(message, text)
            units += text.length + 32
        }
        return true
    }
    return { skip, clear }
}

// The sender and the engine share this weak cache so an engine switch can
// release even the old text of messages edited since the last send.
export const historyScan = createHistoryScan()
