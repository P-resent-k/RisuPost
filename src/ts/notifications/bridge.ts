// A dependency-free hand-off point so low-level modules (alert.ts) can pass
// notices to the notification center without importing it (no cycles, no
// cost before the center starts). Every call is guarded: a failing sink can
// never break the caller.

export type ForwardedNotice = { level: 'error' | 'warning', message: string, description?: string, source?: string }
type Sink = (notice: ForwardedNotice) => boolean | void

let sink: Sink | null = null

export function setNotificationSink(fn: Sink | null): void {
    sink = fn
}

/** Only an explicit opt-out can suppress the caller's non-blocking toast. */
export function forwardNotice(notice: ForwardedNotice): boolean {
    try { return sink?.(notice) !== false } catch { return true }
}
