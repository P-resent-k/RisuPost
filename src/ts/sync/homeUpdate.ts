import { sameJson } from '../storage/bootSaveCheck'
import { isChatStub, chatToStub, type ChatStub } from '../storage/chatStub'
import { isHydrating, stubToPlaceholder } from '../storage/chatStorage'
import type { Database } from '../storage/database.svelte'
import type { RisuSavePatcher } from '../storage/risuSave'
import { forageStorage } from '../storage/forageStorage'
import { dataEpoch } from './dataEpoch'
import { syncApi } from './deviceSyncStatus.svelte'

type RoomUpdate = { chaId: string, stub: ChatStub, lastInteraction?: number }
const fields = new Set(['id', 'name', 'lastDate', 'modules', 'folderId', '_stub'])

function uniqueIndex<T>(list: T[], matches: (item: T) => boolean) {
    if (!Array.isArray(list)) return -1
    const first = list.findIndex(matches)
    return first >= 0 && list.findLastIndex(matches) === first ? first : -1
}

// Validate the entire batch before touching either the baseline or live state.
// A hydrated room, missing ID, duplicate or local edit takes the normal
// guarded reload path. Replies may also carry the two usage counters.
export function installRoomUpdates(db: Database, patcher: RisuSavePatcher, rooms: RoomUpdate[], counters?: Database['statics']) {
    const base = patcher.baselineDb()
    if (!Array.isArray(rooms) || !rooms.length || rooms.length > 16 || !Array.isArray(base?.characters)) return false
    if (counters !== undefined && (!counters || Object.keys(counters).length !== 2
        || ![counters.messages, counters.imports].every(value => Number.isSafeInteger(value) && value >= 0)
        || counters.imports !== base.statics?.imports || !sameJson(db.statics, base.statics))) return false
    const changed = new Map<number, any>()
    const touched = new Set<unknown>()
    const apply: (() => void)[] = []
    for (const room of rooms) {
        if (!room || typeof room.chaId !== 'string' || !room.chaId) return false
        const { chaId, stub, lastInteraction } = room
        if (!isChatStub(stub) || typeof stub.id !== 'string' || !stub.id || typeof stub.name !== 'string'
            || Object.keys(stub).some(key => !fields.has(key)) || isHydrating(chaId, stub.id)
            || (lastInteraction !== undefined && !Number.isFinite(lastInteraction))) return false
        const ownerIndex = uniqueIndex(db.characters, c => c?.chaId === chaId)
        const owner = db.characters[ownerIndex]
        if (!owner || uniqueIndex(base.characters, (c: any) => c?.chaId === chaId) !== ownerIndex) return false
        const prior = base.characters[ownerIndex]
        const index = uniqueIndex(owner.chats, c => c?.id === stub.id)
        if (index < 0 || uniqueIndex(prior.chats, (c: any) => c?.id === stub.id) !== index) return false
        const live = owner.chats[index]
        if (touched.has(live) || !live._placeholder || live.message?.length || live.note || live.localLore?.length
            || !sameJson(chatToStub(live), prior.chats[index])
            || (lastInteraction !== undefined && owner.lastInteraction !== prior.lastInteraction)) return false
        touched.add(live)
        const next = changed.get(ownerIndex) ?? { ...prior, chats: prior.chats.slice() }
        next.chats[index] = stub
        if (lastInteraction !== undefined) next.lastInteraction = lastInteraction
        changed.set(ownerIndex, next)
        // Keep module arrays in the mutable UI separate from patch baselines.
        const placeholder = stubToPlaceholder(structuredClone(stub))
        apply.push(() => {
            owner.chats[index] = placeholder
            if (lastInteraction !== undefined) owner.lastInteraction = lastInteraction
        })
    }
    if (!patcher.acceptRoomOutlines(base, changed, counters)) return false
    if (counters) db.statics = { ...counters }
    for (const update of apply) update()
    return true
}

export async function updateHome(db: Database, patcher: RisuSavePatcher, epoch: number, safe: () => boolean) {
    const from = forageStorage.getDbEtag()
    if (!from || !dataEpoch.canAdvance(epoch) || !safe()) return false
    const request = async (accepted?: string) => {
        const ctrl = new AbortController()
        const timeout = setTimeout(() => ctrl.abort(), 1500)
        try {
            const result = await syncApi('/api/sync/home-update', { from, epoch, accepted }, 'POST', ctrl.signal)
            return result.ok && result.data.ok === true ? result.data : null
        } finally { clearTimeout(timeout) }
    }
    const offered = await request()
    if (!offered || offered.epoch !== epoch || typeof offered.tag !== 'string' || !offered.tag.startsWith('rev-')
        || forageStorage.getDbEtag() !== from || !dataEpoch.canAdvance(epoch) || !safe()) return false
    if (!installRoomUpdates(db, patcher, offered.rooms, offered.counters)) return false
    forageStorage.setDbEtag(offered.tag)
    // The old session stays stale until the new outlines and baseline are
    // installed. Lost acknowledgement falls back to the normal reload.
    return !!await request(offered.tag) && dataEpoch.acceptUpdate(epoch)
}
