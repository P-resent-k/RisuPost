// Notification center runtime: the list (this device only, localStorage),
// the device-local settings, the panel state and the notice toasts.
// All list changes go through the pure functions in model.ts.
import {
    addNotification, countBadge, defaultNotificationSettings, expireNotifications, notificationGroup, NOTIFICATION_GROUPS,
    removeAll, removeNotification, removeRead,
    sanitizeNotificationSettings, sanitizeNotifications, setRead, updateNotification,
    type AppNotification, type NotificationFilter, type NotificationInput, type NotificationGroup, type NotificationRule, type NotificationSettings,
} from './model'

const LIST_KEY = 'risupost-notifications-v1'
const SETTINGS_KEY = 'risupost-notification-settings-v1'

function readJson(key: string): unknown {
    try {
        const raw = localStorage.getItem(key)
        return raw ? JSON.parse(raw) : null
    } catch {
        return null
    }
}
function writeJson(key: string, value: unknown): boolean {
    try { localStorage.setItem(key, JSON.stringify(value)); return true } catch { return false }
}

export const notificationState = $state<{
    list: AppNotification[]
    settings: NotificationSettings
    panelOpen: boolean
    /** Rect of the bell that opened the panel, for placing it beside the bell. */
    anchor: { left: number, top: number, right: number, bottom: number } | null
    filter: NotificationFilter
}>({
    list: typeof window === 'undefined' ? [] : sanitizeNotifications(readJson(LIST_KEY)),
    settings: typeof window === 'undefined' ? defaultNotificationSettings() : sanitizeNotificationSettings(readJson(SETTINGS_KEY)),
    panelOpen: false,
    anchor: null,
    filter: 'all',
})

export function unreadCount(): number {
    return countBadge(notificationState.list, notificationState.settings)
}

let nextExpiry = Infinity
let timer: ReturnType<typeof setTimeout> | undefined
let localList = false
let localSettings = false

function commit(next: AppNotification[], restored = false): void {
    const now = Date.now()
    const { list, nextAt } = expireNotifications(next, notificationState.settings, now)
    const changed = list !== notificationState.list
    if (changed) notificationState.list = list
    // Written at once (not debounced): a sync can reload the page right after
    // its notice is added.
    if (list !== next || (changed && !restored)) localList = !writeJson(LIST_KEY, $state.snapshot(list))
    if (nextAt === nextExpiry && timer !== undefined) return
    clearTimeout(timer)
    nextExpiry = nextAt
    timer = undefined
    if (Number.isFinite(nextAt) && typeof window !== 'undefined') {
        timer = setTimeout(() => {
            timer = undefined
            refreshExpiry()
        }, Math.min(nextAt - now, 2_147_483_647))
    }
}

// A suspended tab may wake before it receives another tab's storage events.
// Never write back its stale snapshot over newer rows or a changed deadline.
function refreshExpiry(): void {
    if (!localSettings) notificationState.settings = sanitizeNotificationSettings(readJson(SETTINGS_KEY))
    if (localList) commit(notificationState.list)
    else commit(sanitizeNotifications(readJson(LIST_KEY)), true)
}

function catchUp(): void {
    if (nextExpiry <= Date.now()) refreshExpiry()
}

// Another tab of this app changed the list or the settings.
if (typeof window !== 'undefined') {
    commit(notificationState.list, true)
    window.addEventListener('storage', (e) => {
        if (e.key !== LIST_KEY && e.key !== SETTINGS_KEY && e.key !== null) return
        if (e.key !== SETTINGS_KEY) localList = false
        if (e.key !== LIST_KEY) localSettings = false
        refreshExpiry()
    })
    window.addEventListener('pageshow', catchUp)
    document.addEventListener('visibilitychange', () => { if (pageVisible()) catchUp() })
}

export function saveNotificationSettings(patch: Partial<NotificationSettings>): void {
    const previous = notificationState.settings
    notificationState.settings = sanitizeNotificationSettings({ ...$state.snapshot(previous), ...patch })
    localSettings = !writeJson(SETTINGS_KEY, $state.snapshot(notificationState.settings))
    if (patch.kinds && NOTIFICATION_GROUPS.some(key =>
        previous.kinds[key].retentionMinutes !== notificationState.settings.kinds[key].retentionMinutes
    )) refreshExpiry()
}
export function setKindSetting<K extends keyof NotificationRule>(kind: NotificationGroup, field: K, value: NotificationRule[K]): void {
    const kinds = $state.snapshot(notificationState.settings.kinds)
    kinds[kind][field] = value
    saveNotificationSettings({ kinds })
}

// ─── Toasts ─────────────────────────────────────────────────────────────────

export type NoticeToast = {
    id: string
    notification: AppNotification
    createdAt: number
    durationMs: number
}

export const MAX_TOASTS = 3

export const toastState = $state<{ notices: NoticeToast[] }>({ notices: [] })

let toastSeq = 0
function pageVisible(): boolean {
    try { return document.visibilityState === 'visible' } catch { return false }
}

export function showNoticeToast(notification: AppNotification, durationMs?: number): void {
    if (!pageVisible()) return
    const ms = durationMs ?? notificationState.settings.toastSeconds * 1000
    // A merged row replaces its earlier toast instead of stacking another.
    const rest = toastState.notices.filter(t => t.notification.id !== notification.id)
    toastState.notices = [...rest, { id: `nt-${++toastSeq}`, notification, createdAt: Date.now(), durationMs: ms }].slice(-MAX_TOASTS)
}

export function dismissNoticeToast(id: string): void {
    toastState.notices = toastState.notices.filter(t => t.id !== id)
}

// ─── Adding and changing rows ───────────────────────────────────────────────

function makeId(): string {
    try { return crypto.randomUUID() } catch { return `n-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}` }
}

export interface NotifyOptions {
    /** false: record only (the caller shows its own feedback). */
    toast?: boolean
    toastMs?: number
}

/** Adds (or merges) a notification per the settings. Never throws. */
export function notify(input: NotificationInput, opts: NotifyOptions = {}): AppNotification | null {
    try {
        catchUp()
        const kindSettings = notificationState.settings.kinds[notificationGroup(input)]
        const now = Date.now()
        let row: AppNotification
        if (kindSettings.record) {
            const result = addNotification(notificationState.list, input, now, makeId)
            commit(result.list)
            row = result.notification
        } else {
            row = addNotification([], input, now, makeId).notification
        }
        if (opts.toast !== false && kindSettings.toast) showNoticeToast(row, opts.toastMs)
        return row
    } catch (error) {
        console.warn('[notifications] notify failed', error)
        return null
    }
}

export function patchNotification(id: string, patch: Partial<Omit<AppNotification, 'id'>>): void {
    try { commit(updateNotification(notificationState.list, id, patch)) } catch { /* best effort */ }
}

export function markRead(id: string, read = true): void {
    commit(setRead(notificationState.list, [id], read))
}
export function markAllRead(filter: NotificationFilter = notificationState.filter): void {
    commit(setRead(notificationState.list, 'all', true, filter))
}
export function clearReadNotifications(filter: NotificationFilter = notificationState.filter): void {
    commit(removeRead(notificationState.list, filter))
}
export function clearAllNotifications(filter: NotificationFilter = notificationState.filter): void {
    commit(removeAll(notificationState.list, filter))
}
export function deleteNotification(id: string): void {
    commit(removeNotification(notificationState.list, id))
}

export function openNotificationPanel(anchor?: Element | null): void {
    catchUp()
    try {
        const r = anchor?.getBoundingClientRect()
        notificationState.anchor = r ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom } : null
    } catch {
        notificationState.anchor = null
    }
    notificationState.panelOpen = true
}
export function closeNotificationPanel(): void {
    notificationState.panelOpen = false
}
