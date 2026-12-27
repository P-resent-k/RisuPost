// Home can receive a new outline while a person is clicking a character.
// Keep the selection out of Svelte until the replacement view is installed
// and acknowledged. Neither side is allowed to silently reclaim a writer.
export type EntryResult = 'open' | 'retry' | 'stop'
type Check = () => Promise<EntryResult> | null
let check: Check | undefined
let arrival: Promise<void> | undefined
let requested: { id: string } | undefined
let reloading = false
const REOPEN = 'risu-sync-open-after-refresh'

export function setEditorCheck(next?: Check) {
    check = next
    if (!next) requested = undefined
}

export function trackHomeArrival(work: Promise<void>) {
    arrival = work
    const clear = () => { if (arrival === work) arrival = undefined }
    void work.then(clear, clear)
}

// Keep the ordinary path synchronous, including offline/local opens.
export function beforeOpeningChat(id: string, open: () => void): Promise<void> | null {
    const intent = { id }
    requested = intent
    const first = arrival ? null : check?.()
    if (!arrival && !first && !reloading) {
        requested = undefined
        return null
    }
    return (async () => {
        let next = first
        // A changed epoch can race a second update. Coalesce superseded
        // clicks and bound rechecks if a peer streams changes continuously.
        for (let attempts = 0; attempts < 4; attempts++) {
            if (requested !== intent || reloading) return
            if (arrival) {
                await arrival
                if (requested !== intent || reloading) return
                if (arrival) continue
            }
            const gate = next ?? check?.()
            next = null
            const result = gate ? await gate : 'open'
            if (requested !== intent || reloading || result === 'stop') return
            if (result === 'retry' || arrival) continue
            open()
            return
        }
    })().finally(() => { if (requested === intent) requested = undefined })
}

export function reopeningAfterSync() {
    reloading = true
    if (requested) {
        try { sessionStorage.setItem(REOPEN, JSON.stringify({ id: requested.id, at: Date.now() })) } catch { /* optional */ }
    }
}

export function takeReopenTarget(): string | null {
    try {
        const raw = sessionStorage.getItem(REOPEN)
        if (!raw) return null
        sessionStorage.removeItem(REOPEN)
        const { id, at } = JSON.parse(raw)
        if (typeof id === 'string' && Date.now() - at < 60_000) return id
    } catch { /* optional */ }
    return null
}
