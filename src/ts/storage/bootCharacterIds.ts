import { v4 as uuidv4 } from 'uuid'
import type { Database } from './databaseTypes'

// The V2 proxy exposes live character arrays. A plugin can mutate a nested
// chat without a top-level setter, while V2/V3 can also replace a character
// or the whole list without changing its length.
let pluginAccess = 0

export function notePluginCharacterAccess() {
    pluginAccess++
}

type CheckedCharacters = { length: number; pluginAccess: number }

/** Run on the plain database, and again after plugins only when needed.
 * Retain no database references or Svelte proxies between these checks. */
export function assignBootCharacterIds(characters: Database['characters'], checked?: CheckedCharacters): CheckedCharacters {
    if (checked?.length === characters.length && checked.pluginAccess === pluginAccess) return checked
    const assignedIds = new Set<string>()
    for (let i = 0; i < characters.length; i++) {
        const cha = characters[i]
        if (!cha.chaId) {
            cha.chaId = uuidv4()
        }
        if (assignedIds.has(cha.chaId)) {
            console.warn(`Duplicate chaId found: ${cha.chaId}. Assigning new ID.`);
            cha.chaId = uuidv4();
        }
        assignedIds.add(cha.chaId)
        for (let i2 = 0; i2 < cha.chats.length; i2++) {
            const chat = cha.chats[i2]
            if (!chat) continue
            if (!chat.id) {
                chat.id = uuidv4()
            }
            if (assignedIds.has(chat.id)) {
                console.warn(`Duplicate chat ID found: ${chat.id}. Assigning new ID.`);
                chat.id = uuidv4();
            }
            assignedIds.add(chat.id)
            chat.fmIndex ??= cha.firstMsgIndex ?? -1
            if (!chat.localLore) {
                chat.localLore = []
            }
        }
    }
    return { length: characters.length, pluginAccess }
}
