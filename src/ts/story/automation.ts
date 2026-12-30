import { hash64 } from '../storage/chatFingerprint'
import { readDevice, updateDevice } from './device'

export type Worker = 'wiki' | 'repair'
export type Permission = {
    worker: Worker
    model: string
    mode: 'suggest' | 'apply' | 'wiki'
    cap: number
    since: number
    rules: string
}
// The normal chat writer carries only the accounting period and opaque request
// ids to a connected device. Authorization, rules and the model stay local.
export interface UsageStamp {
    day: string
    zone: string
    seen: string[]
}
export type Counts = UsageStamp & { wiki: number; repair: number }

const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
function calendarDay(zone: string, time: number) {
    try {
        return new Intl.DateTimeFormat('sv-SE', {
            timeZone: zone,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
        }).format(time)
    } catch {
        return undefined
    }
}
export function newDay(day?: string, zone = localZone()): Counts {
    return { day: day ?? calendarDay(zone, Date.now()), zone, wiki: 0, repair: 0, seen: [] }
}

function tally(day: string, zone: string, seen: string[]): Counts {
    const wiki = seen.filter((key) => key.startsWith('wiki/')).length
    return { day, zone, seen, wiki, repair: seen.length - wiki }
}
export function mergeUsage(local?: UsageStamp, synced?: UsageStamp, now = Date.now()): Counts {
    const zone = [synced?.zone, local?.zone, localZone(), 'UTC'].find(
        (z) => typeof z === 'string' && z.length <= 80 && !!calendarDay(z, now)
    )
    const day = calendarDay(zone, now)
    const keys = new Set<string>()
    for (const row of [synced, local]) {
        if (row?.day !== day || !Array.isArray(row.seen)) continue
        for (const key of row.seen.slice(0, 20))
            if (typeof key === 'string' && /^(wiki|repair)\/[a-f\d]{16}$/.test(key)) keys.add(key)
    }
    return tally(day, zone, [...keys])
}
const id = (room: string, worker: Worker | 'total') => 'risupost.auto.2.' + worker + '.' + hash64(room)
export function combinedCap(room: string) {
    try {
        const cap = Number(localStorage.getItem(id(room, 'total')))
        if (Number.isInteger(cap) && cap > 0 && cap <= 10) return cap
    } catch {}
    return 10
}
export function permission(room: string, worker: Worker): Permission | undefined {
    try {
        const value = JSON.parse(localStorage.getItem(id(room, worker)) || 'null') as Permission
        if (
            value?.worker === worker &&
            value.model &&
            Number.isSafeInteger(value.cap) &&
            value.cap > 0 &&
            value.cap <= (worker === 'repair' ? 10 : 3) &&
            (worker === 'wiki' ? value.mode === 'wiki' : ['suggest', 'apply'].includes(value.mode))
        )
            return value
    } catch {}
}
export function authorize(room: string, worker: Worker, value?: Permission, total?: number) {
    if (value) {
        if (total !== undefined) {
            if (!Number.isInteger(total) || total < 1 || total > 10) throw new Error('limit')
            localStorage.setItem(id(room, 'total'), String(total))
        }
        localStorage.setItem(id(room, worker), JSON.stringify(value))
    } else localStorage.removeItem(id(room, worker))
    window.dispatchEvent(new CustomEvent('risupost:permit', { detail: room }))
}
export function allocation(
    p: Permission,
    prior: Counts | undefined,
    task: string,
    day = newDay().day,
    total = 10
): Counts {
    const old = prior?.day === day ? prior : newDay(day, prior?.zone)
    if (old.seen.includes(task)) throw new Error('duplicate')
    if (old.wiki + old.repair >= Math.min(10, total) || old[p.worker] >= p.cap) throw new Error('limit')
    return { ...old, [p.worker]: old[p.worker] + 1, seen: [...old.seen, task] }
}
export async function usage(room: string, synced?: UsageStamp) {
    return mergeUsage(await readDevice<Counts>('usage/' + room), synced)
}
export async function reserve(
    room: string,
    permit: Permission,
    task: string,
    synced: UsageStamp | undefined,
    check: () => void
) {
    const key = permit.worker + '/' + hash64(task)
    const next = await updateDevice<Counts>('usage/' + room, (prior) => {
        check()
        if (JSON.stringify(permission(room, permit.worker)) !== JSON.stringify(permit)) throw new Error('changed')
        const counts = mergeUsage(prior, synced)
        return allocation(permit, counts, key, counts.day, combinedCap(room))
    })
    try {
        check()
    } catch (error) {
        // Nothing has been dispatched. Keep reservations made by another tab.
        await updateDevice<Counts>('usage/' + room, (prior) => {
            if (!prior || prior.day !== next.day) return prior ?? null
            return tally(
                prior.day,
                prior.zone,
                prior.seen.filter((k) => k !== key)
            )
        })
        throw error
    }
    return { day: next.day, zone: next.zone, seen: next.seen }
}
