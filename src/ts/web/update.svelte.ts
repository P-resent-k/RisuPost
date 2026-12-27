import { language } from '../../lang'
import { isNewerVersion, parseSemver } from '../native/appUpdateModel'
import { deleteNotification, notificationState, notify } from '../notifications/center.svelte'
import { webSession } from './personal.svelte'

const AUTO = 'risupost-web-auto-update-check'
const CACHE = 'risupost-web-update-check-v1'
const ANNOUNCED = 'risupost-web-update-notified'
const ROW_ID = 'risupost-web-update'
const INTERVAL = 6 * 3600_000
const RETRY = 15 * 60_000

function read(key: string): string | null {
    try { return localStorage.getItem(key) } catch { return null }
}
function write(key: string, value: string) {
    try { localStorage.setItem(key, value) } catch { /* session only */ }
}

function stable(value: unknown): string {
    return typeof value === 'string' && value.length <= 64 && /^\d+\.\d+\.\d+$/.test(value) && parseSemver(value) ? value : ''
}

type Result = { version: string, checkedAt: number, failedAt: number, rateLimited: boolean }
function cached(): Result {
    const validTime = (t: unknown) => typeof t === 'number' && t > 0 && t <= Date.now() ? t : 0
    let data: Partial<Result> | null = null
    try { data = JSON.parse(read(CACHE) ?? 'null') } catch { /* retry */ }
    const version = stable(data?.version)
    const checkedAt = version ? validTime(data?.checkedAt) : 0
    return {
        version: checkedAt ? version : '', checkedAt,
        failedAt: validTime(data?.failedAt), rateLimited: data?.rateLimited === true,
    }
}

export const webUpdate = $state({ auto: read(AUTO) !== 'off', checking: false, result: cached() })

export function availableWebVersion(): string {
    const latest = webUpdate.result.version
    return webSession.personal && isNewerVersion(webSession.version, latest) ? latest : ''
}

let announced = read(ANNOUNCED)
function announce() {
    const version = availableWebVersion()
    if (!version || version === announced || version === read(ANNOUNCED)) return
    announced = version
    write(ANNOUNCED, version)
    // Replace an older release without re-opening a read/dismissed notice.
    const t = language.appUpdate
    notify({
        id: ROW_ID, kind: 'system', event: 'system.webUpdate', level: 'info',
        title: t.notifyTitle(version), body: t.webNotice(webSession.version),
        target: { type: 'settings', page: 30 }, meta: { version },
    })
}

let schedule: (() => void) | undefined
let pending: { controller: AbortController, manual: boolean } | undefined

function cancelCheck() {
    pending?.controller.abort()
    pending = undefined
    webUpdate.checking = false
}

function applyAuto(enabled: boolean) {
    webUpdate.auto = enabled
    if (!enabled && pending && !pending.manual) cancelCheck()
}

export function setAutoWebUpdate(enabled: boolean) {
    applyAuto(enabled)
    write(AUTO, enabled ? 'on' : 'off')
    schedule?.()
}

/** Version information only. The private server owns the upstream URL. */
export async function checkWebUpdate(manual = true) {
    const current = webSession.version
    if (!webSession.personal || !current || pending || (!manual && !webUpdate.auto)) return
    const controller = new AbortController()
    pending = { controller, manual }
    webUpdate.checking = true
    const timeout = setTimeout(() => controller.abort(), 15_000)
    const relevant = () => pending?.controller === controller && webSession.personal && webSession.version === current && (manual || webUpdate.auto)
    let rateLimited = false
    try {
        const response = await fetch('/web/check-update', {
            method: 'POST', cache: 'no-store', redirect: 'error', signal: controller.signal,
        })
        rateLimited = response.status === 429
        const version = response.ok && stable((await response.json())?.version)
        if (!version || controller.signal.aborted) throw Error('No stable release')
        if (!relevant()) return
        webUpdate.result = { version, checkedAt: Date.now(), failedAt: 0, rateLimited: false }
        write(CACHE, JSON.stringify(webUpdate.result))
        announce()
    } catch {
        if (!relevant()) return
        webUpdate.result = { ...webUpdate.result, failedAt: Date.now(), rateLimited }
        write(CACHE, JSON.stringify(webUpdate.result))
    } finally {
        clearTimeout(timeout)
        if (pending?.controller === controller) {
            pending = undefined
            webUpdate.checking = false
            schedule?.()
        }
    }
}

/** Mounted only after login. Sleep while hidden and reuse a recent check
 * across tabs, reloads and the transition to a newly installed server. */
export function watchWebUpdates() {
    let timer: ReturnType<typeof setTimeout> | undefined
    const previous = notificationState.list.find(n => n.id === ROW_ID)
    if (previous && !isNewerVersion(webSession.version, String(previous.meta?.version))) deleteNotification(ROW_ID)

    const plan = () => {
        clearTimeout(timer)
        if (!webUpdate.auto || pending || document.visibilityState !== 'visible') return
        const { checkedAt, failedAt } = webUpdate.result
        const now = Date.now()
        const due = failedAt ? failedAt + RETRY : checkedAt ? checkedAt + INTERVAL : now
        timer = setTimeout(() => {
            if (document.visibilityState === 'visible') void checkWebUpdate(false)
        }, Math.max(3000, Math.min(INTERVAL, due - now)))
    }
    const storage = (e: StorageEvent) => {
        if (e.key === AUTO || e.key === null) applyAuto(read(AUTO) !== 'off')
        if (e.key === CACHE || e.key === null) webUpdate.result = cached()
        if (e.key === AUTO || e.key === CACHE || e.key === null) plan()
    }
    schedule = plan
    window.addEventListener('storage', storage)
    document.addEventListener('visibilitychange', plan)
    window.addEventListener('online', plan)
    plan()
    return () => {
        clearTimeout(timer)
        schedule = undefined
        cancelCheck()
        window.removeEventListener('storage', storage)
        document.removeEventListener('visibilitychange', plan)
        window.removeEventListener('online', plan)
    }
}
