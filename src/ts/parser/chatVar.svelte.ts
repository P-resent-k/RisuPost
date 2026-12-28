import { DBState } from '../stores.svelte'
import { activeCharIndex, activeChatIndexOf, currentIsReleased, pinnedToggleValue } from '../process/generationPin'
import type { Chat } from '../storage/database.svelte'
import { parseKeyValue } from '../util'

// "The current chat" here is the generating chat while a reply runs
// (process/generationPin.ts), so a send's variables never land in the chat
// the user opened meanwhile.
export function getChatVar(key:string): string {
    const char = DBState.db.characters[activeCharIndex()]
    if(!char){
        return 'null'
    }
    const chat = char.chats[activeChatIndexOf(char)]
    if(!chat){
        return 'null'
    }
    return getChatVarOf(chat, key, char.defaultVariables)
}

const defaultVarMapCache = new Map<string, Map<string, string>>()
const DEFAULT_VAR_MAP_CACHE_MAX = 32

function getDefaultVarMap(raw?: string): Map<string, string> | null {
    if (!raw) return null
    let map = defaultVarMapCache.get(raw)
    if (map) {
        defaultVarMapCache.delete(raw)
        defaultVarMapCache.set(raw, map)
        return map
    }
    map = new Map<string, string>()
    for (const [k, v] of parseKeyValue(raw)) {
        if (!map.has(k)) map.set(k, v)
    }
    if (defaultVarMapCache.size >= DEFAULT_VAR_MAP_CACHE_MAX) {
        const oldest = defaultVarMapCache.keys().next().value
        if (oldest !== undefined) defaultVarMapCache.delete(oldest)
    }
    defaultVarMapCache.set(raw, map)
    return map
}

/** getChatVar for a given chat instead of the open one. */
export function getChatVarOf(chat: Pick<Chat, 'scriptstate'>, key:string, defaultVariables?:string): string {
    // Rendering a greeting or a message may evaluate this inside $derived.
    // Create the dictionary only on an actual variable write.
    const state = chat.scriptstate?.['$' + key]
    if(state === undefined || state === null){
        return getDefaultChatVar(key, defaultVariables)
    }
    return state.toString()
}

/** A buffered unset must reveal defaults without changing the live chat. */
export function getDefaultChatVar(key: string, defaultVariables?: string): string {
    return getDefaultVarMap(defaultVariables)?.get(key)
        ?? getDefaultVarMap(DBState.db.templateDefaultVariables)?.get(key)
        ?? 'null'
}

export function setChatVar(key:string, value:string): boolean {
    // "Current" is a send Stop force-released (its late code): no write.
    if(currentIsReleased()){
        return false
    }
    const char = DBState.db.characters[activeCharIndex()]
    const chat = char?.chats?.[activeChatIndexOf(char)]
    if(!chat){
        return false
    }
    return setChatVarOf(chat, key, value)
}

/** setChatVar for a given chat instead of the open one. */
export function setChatVarOf(chat:Chat, key:string, value:string): boolean {
    chat.scriptstate ??= {}

    const stateKey = '$' + key
    if(chat.scriptstate[stateKey] === value){
        return false
    }

    chat.scriptstate[stateKey] = value
    return true
}

export function getGlobalChatVar(key:string): string {
    const pinned = pinnedToggleValue(key)
    if(pinned !== undefined){
        return pinned ?? 'null'
    }
    return DBState.db.globalChatVariables[key] ?? 'null'
}
