import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
    clearAllNotifications, markRead, notificationState, notify, saveNotificationSettings,
    setKindSetting, toastState, unreadCount,
} from './center.svelte'
import { defaultNotificationSettings, type NotificationInput } from './model'
import { forwardNotice, setNotificationSink } from './bridge'
import { startSystemWatch } from './systemWatch'

const LIST = 'risupost-notifications-v1'
const SETTINGS = 'risupost-notification-settings-v1'
const finished: NotificationInput = { kind: 'generation', event: 'generation.done', title: 'Done', level: 'success' }
const failed: NotificationInput = { kind: 'generation', event: 'generation.failed', title: 'Failed', level: 'error' }
const stored = () => JSON.parse(localStorage.getItem(LIST) ?? '[]')

beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-01T10:00:00Z'))
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    localStorage.clear()
    window.dispatchEvent(new StorageEvent('storage', { key: null }))
    toastState.notices = []
})
afterEach(() => {
    clearAllNotifications('all')
    setNotificationSink(null)
    vi.restoreAllMocks()
    vi.useRealTimers()
})

describe('notification center', () => {
    it('records, counts and pops up the requested events independently', () => {
        setKindSetting('generation', 'record', false)
        setKindSetting('generationError', 'toast', false)
        notify(finished)
        notify(failed)
        expect(stored().map((n: NotificationInput) => n.title)).toEqual(['Failed'])
        expect(toastState.notices.map(t => t.notification.title)).toEqual(['Done'])
        expect(unreadCount()).toBe(1)
        setKindSetting('generationError', 'badge', false)
        expect(unreadCount()).toBe(0)
        expect(notificationState.list[0].read).toBe(false)
        setKindSetting('generationError', 'badge', true)
        markRead(notificationState.list[0].id)
        expect(unreadCount()).toBe(0)
    })

    it('sets one timer for the closest deadline and removes expired storage and badge entries', () => {
        expect(vi.getTimerCount()).toBe(0)
        setKindSetting('generation', 'retentionMinutes', 1)
        notify(finished)
        notify(failed)
        vi.advanceTimersByTime(5000)
        notify(finished)
        expect(vi.getTimerCount()).toBe(1)
        vi.advanceTimersByTime(54_999)
        expect(unreadCount()).toBe(3)
        vi.advanceTimersByTime(1)
        expect(unreadCount()).toBe(2)
        expect(stored()).toHaveLength(2)
        vi.advanceTimersByTime(5000)
        expect(unreadCount()).toBe(1)
        expect(vi.getTimerCount()).toBe(0)
        expect(stored()[0].event).toBe('generation.failed')
        setKindSetting('generationError', 'retentionMinutes', 1)
        expect(stored()).toEqual([])
    })

    it('keeps a newer tab’s row when resuming after an overdue deadline', () => {
        setKindSetting('generation', 'retentionMinutes', 1)
        notify(finished)
        vi.setSystemTime(Date.now() + 120_000)
        localStorage.setItem(LIST, JSON.stringify([{ ...failed, at: Date.now(), id: 'other-tab' }, ...stored()]))
        document.dispatchEvent(new Event('visibilitychange'))
        expect(stored()).toHaveLength(1)
        expect(notificationState.list.map(n => n.id)).toEqual(['other-tab'])
        expect(vi.getTimerCount()).toBe(0)
    })

    it('cancels expiry after settings change in another tab and handles an empty list', () => {
        setKindSetting('generation', 'retentionMinutes', 1)
        notify(finished)
        localStorage.setItem(SETTINGS, JSON.stringify(defaultNotificationSettings()))
        window.dispatchEvent(new StorageEvent('storage', { key: SETTINGS }))
        expect(vi.getTimerCount()).toBe(0)
        vi.advanceTimersByTime(120_000)
        expect(unreadCount()).toBe(1)
        localStorage.removeItem(LIST)
        window.dispatchEvent(new StorageEvent('storage', { key: LIST }))
        expect(unreadCount()).toBe(0)
    })

    it('keeps working with blocked storage', () => {
        vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw Error('full') })
        saveNotificationSettings({ toastSeconds: 4 })
        notify(finished)
        notify(failed)
        setKindSetting('generation', 'retentionMinutes', 1)
        expect(unreadCount()).toBe(2)
        vi.advanceTimersByTime(60_000)
        expect(notificationState.list.map(n => n.title)).toEqual(['Failed'])
    })

    it('respects forwarded popup preferences while keeping data protection warnings visible', () => {
        const event = { level: 'error' as const, message: 'probe' }
        expect(forwardNotice(event)).toBe(true)
        startSystemWatch()
        setKindSetting('systemAlert', 'toast', false)
        expect(forwardNotice({ ...event, source: 'plugin' })).toBe(false)
        expect(notificationState.list[0].event).toBe('notice.plugin')
        expect(forwardNotice({ ...event, source: 'model-job' })).toBe(true)
        expect(forwardNotice({ ...event, source: 'persist-failure' })).toBe(true)
        expect(forwardNotice({ ...event, source: 'chat-guard' })).toBe(true)
        expect(forwardNotice(event)).toBe(true)
        setNotificationSink(() => { throw Error('failed') })
        expect(forwardNotice(event)).toBe(true)
    })
})
