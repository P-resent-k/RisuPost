import { get } from "svelte/store";
import { performanceFeatures } from '../performanceOptions'
import { getChatVarOf, setChatVarOf } from '../parser/chatVar.svelte';
import {selectedCharID} from '../stores.svelte'
import type { Message, loreBook } from "../storage/database.svelte";
import { DBState } from '../stores.svelte';
import { tokenize } from "../tokenizer";
import { risuChatParser } from "../parser/parser.svelte";
import { findCharacterbyId, pickHashRand } from "../util";
import { alertError, notifySuccess } from "../alert";
import { language } from "../../lang";
import { downloadFile } from "../globalApi.svelte";
import { getModuleLorebooks } from "./modules";
import { activeCharIndex, activeChatIndexOf, withCharacterScope } from "./generationPin";
import { CCardLib } from "@risuai/ccardlib";
import { v4 } from "uuid";
import { recordLorebookTrace, type LorebookTraceEntry } from "../debug/promptInspector.svelte";

export function addLorebook(type:number) {
    const selectedID = get(selectedCharID)
    // -1 = settings-page global lorebook; it must not touch characters[selectedID]
    // (selectedID can be -1 on the settings screen).
    if(type === -1){
        const globalData = DBState.db.loreBook[DBState.db.loreBookPage].data
        globalData.push({
            key: '',
            comment: `New Lore ${globalData.length + 1}`,
            content: '',
            mode: 'normal',
            insertorder: 100,
            alwaysActive: false,
            secondkey: "",
            selective: false
        })
        return
    }
    if(type === 0){
        DBState.db.characters[selectedID].globalLore.push({
            key: '',
            comment: `New Lore ${DBState.db.characters[selectedID].globalLore.length + 1}`,
            content: '',
            mode: 'normal',
            insertorder: 100,
            alwaysActive: false,
            secondkey: "",
            selective: false
        })
    }
    else{
        const page = DBState.db.characters[selectedID].chatPage
        DBState.db.characters[selectedID].chats[page].localLore.push({
            key: '',
            comment: `New Lore ${DBState.db.characters[selectedID].chats[page].localLore.length + 1}`,
            content: '',
            mode: 'normal',
            insertorder: 100,
            alwaysActive: false,
            secondkey: "",
            selective: false
        })
    }
}

export function addLorebookFolder(type:number) {
    const selectedID = get(selectedCharID)
    const id = v4()
    // -1 = settings-page global lorebook (see addLorebook).
    if(type === -1){
        DBState.db.loreBook[DBState.db.loreBookPage].data.push({
            key: '\uf000folder:' + id,
            comment: `New Folder`,
            content: '',
            mode: 'folder',
            insertorder: 100,
            alwaysActive: false,
            secondkey: "",
            selective: false,
        })
        return
    }
    if(type === 0){
        DBState.db.characters[selectedID].globalLore.push({
            key: '\uf000folder:' + id,
            comment: `New Folder`,
            content: '',
            mode: 'folder',
            insertorder: 100,
            alwaysActive: false,
            secondkey: "",
            selective: false,
        })
    }
    else{
        const page = DBState.db.characters[selectedID].chatPage
        DBState.db.characters[selectedID].chats[page].localLore.push({
            key: '\uf000folder:' + id,
            comment: `New Folder`,
            content: '',
            mode: 'folder',
            insertorder: 100,
            alwaysActive: false,
            secondkey: "",
            selective: false,
        })
    }
}

export interface LorebookScanStats {
    passes: number
    decoratorParses: number
    stringIncludesChecks: number
    fullWordChecks: number
    regexChecks: number
    incrementalSkippedEntries: number
    chatInvalidations: number
}

export interface LoadLoreBookOptions {
    /** Enable incremental scanning of newly appended recursive lore for simple positive rules (default: true). */
    incrementalScan?: boolean
    /** Optional mutable stats sink for tests and diagnostics; omitted in normal runtime calls. */
    stats?: LorebookScanStats
}

/**
 * `target`: the chat to activate lore for (a script button on screen, the dev
 * tool). Default: "the current chat", the generating one while a reply runs
 * (process/generationPin.ts). The chat is resolved once here; its activation
 * variables are read from and written to that chat even across the awaits
 * below.
 */
export async function loadLoreBookV3Prompt(
    target?: { charIndex: number, chatIndex: number },
    options?: LoadLoreBookOptions
){
    const selectedID = target ? target.charIndex : activeCharIndex()
    const char = DBState.db.characters[selectedID]
    const page = target ? target.chatIndex : activeChatIndexOf(char)
    const loreChat = char.chats[page]
    const inChat = <T>(fn: () => T): T => target ? withCharacterScope(target.charIndex, fn, target.chatIndex) : fn()
    const getChatVar = (key:string) => getChatVarOf(loreChat, key, char.defaultVariables)
    const setChatVar = (key:string, value:string) => setChatVarOf(loreChat, key, value)
    const characterLore = char.globalLore ?? []
    const chatLore = loreChat.localLore ?? []
    const moduleLorebook = inChat(() => getModuleLorebooks())
    const charLoreLen = characterLore.length
    const chatLoreEnd = charLoreLen + chatLore.length
    const layerOf = (idx: number): 'character' | 'chat' | 'module' =>
        idx < charLoreLen ? 'character' : idx < chatLoreEnd ? 'chat' : 'module'
    const fullLore = safeStructuredClone(characterLore.concat(chatLore).concat(moduleLorebook))
    const currentChat = char.chats[page].message
    const loreDepth = char.loreSettings?.scanDepth ?? DBState.db.loreBookDepth
    const loreToken = char.loreSettings?.tokenBudget ?? DBState.db.loreBookToken
    const fullWordMatchingSetting = char.loreSettings?.fullWordMatching ?? false
    const chatLength = currentChat.length + 1 //includes first message
    const recursiveScanning = char.loreSettings?.recursiveScanning ?? true
    type Folded = { text: string, compact?: string, words?: Set<string> }
    let recursivePrompt:{
        prompt: string,
        source: string,
        data: string,
        folded?: Folded
    }[] = []
    let matchLog:{
        prompt: string,
        source: string
        activated: string
    }[] = []

    const useIncrementalScan = options?.incrementalScan ?? performanceFeatures.incrementalLore
    const stats = options?.stats
    if (stats) {
        stats.passes = 0
        stats.decoratorParses = 0
        stats.stringIncludesChecks = 0
        stats.fullWordChecks = 0
        stats.regexChecks = 0
        stats.incrementalSkippedEntries = 0
        stats.chatInvalidations = 0
    }

    type LoreInject = {
        operation: 'append' | 'prepend' | 'replace',
        location: string,
        param: string,
        lore: boolean
    }
    type IncrementalEntryState = {
        epoch: number
        scannedRecursiveCount: number
        content: string
        pos: string
        inject: LoreInject | null
        depth: number
        order: number
        priority: number
        role: 'system' | 'user' | 'assistant'
        fullWordMatching: boolean
        dontSearchWhenRecursive: boolean
        itemRecursive: 'global' | true | false
        keys: string[]
        needles: string[]
    }

    let incrementalStates: (IncrementalEntryState | null)[] | null = null
    let chatSnapshotEpoch = 0
    let trackedChatLength = currentChat.length
    // Stored from the end of currentChat: trackedChatData[d] === currentChat[currentChat.length - 1 - d]?.data
    const trackedChatData: (string | undefined)[] = []

    const activateIncrementalTracking = () => {
        if (!useIncrementalScan || incrementalStates) return
        incrementalStates = new Array<IncrementalEntryState | null>(fullLore.length).fill(null)
        trackedChatLength = currentChat.length
        trackedChatData.length = 0
    }

    const ensureChatSnapshot = (count: number) => {
        while (trackedChatData.length < count) {
            const idx = currentChat.length - 1 - trackedChatData.length
            trackedChatData.push(currentChat[idx]?.data)
        }
    }

    const syncChatSnapshot = () => {
        if (!incrementalStates) return
        if (currentChat.length !== trackedChatLength) {
            chatSnapshotEpoch++
            trackedChatLength = currentChat.length
            trackedChatData.length = 0
            if (stats) stats.chatInvalidations++
            return
        }
        for (let d = 0; d < trackedChatData.length; d++) {
            if (currentChat[currentChat.length - 1 - d]?.data !== trackedChatData[d]) {
                chatSnapshotEpoch++
                trackedChatData.length = 0
                if (stats) stats.chatInvalidations++
                return
            }
        }
    }

    // Scope these caches to one activation. Values can change between sends
    // (or across an await), and regexes must see the original, unstripped text.
    const folded = new Map<string, Folded>()
    function fold(raw: string): Folded {
        let value = folded.get(raw)
        if (!value) {
            value = { text: raw.toLocaleLowerCase().replace(/\{\{\/\/(.+?)\}\}/g,'').replace(/\{\{comment:(.+?)\}\}/g,'') }
            folded.set(raw, value)
        }
        return value
    }
    const patterns = new Map<string, RegExp>()

    const searchMatch = (messages:Message[],arg:{
        keys:string[],
        needles?:string[],
        /** Omit the chat and these already checked recursive entries. */
        recursiveFrom?:number,
        searchDepth:number,
        regex:boolean
        fullWordMatching:boolean
        all?:boolean
        dontSearchWhenRecursive: boolean
    }) => {
        const keys = arg.needles ? arg.keys : arg.keys.map(key => key.trim()).filter(Boolean)
        let regexes: RegExp[] | null = null
        if (arg.regex) {
            regexes = []
            for (const key of keys) {
                let pattern = patterns.get(key)
                if (!pattern) {
                    const parsed = key.match(/^\/([\s\S]*)\/([dgimsuvy]*)$/)
                    if (!parsed) return false
                    try {
                        pattern = new RegExp(parsed[1], parsed[2])
                    } catch {
                        return false
                    }
                    patterns.set(key, pattern)
                }
                regexes.push(pattern)
            }
        }
        const needles = arg.regex ? null : (arg.needles ?? keys.map(key => {
            const lower = key.toLocaleLowerCase()
            return arg.fullWordMatching ? lower : lower.replace(/ /g, '')
        }))
        // A negative slice offset wraps from the end for chats shorter than
        // the scan window. A depth of zero still allows recursive lore only.
        const start = Math.max(0, Math.trunc(messages.length - arg.searchDepth) || 0)
        const count = arg.recursiveFrom === undefined ? Math.max(0, messages.length - start) : 0
        const total = count + (arg.dontSearchWhenRecursive ? 0 : recursivePrompt.length)
        let allMatched = !!arg.all && !arg.regex
        for (let i = arg.recursiveFrom ?? 0; i < total; i++) {
            const msg = i < count ? messages[start + i] : undefined
            const lore = i >= count ? recursivePrompt[i - count] : undefined
            const data = msg ? msg.data : lore.data
            const normalized = arg.regex ? undefined : (lore ? (lore.folded ??= fold(data)) : fold(data))
            for (let k = 0; k < keys.length; k++) {
                let matches: boolean
                if (arg.regex) {
                    if (stats) stats.regexChecks++
                    regexes[k].lastIndex = 0
                    matches = regexes[k].test(data)
                } else if (arg.fullWordMatching) {
                    if (stats) stats.fullWordChecks++
                    normalized.words ??= new Set(normalized.text.split(' '))
                    matches = normalized.words.has(needles[k])
                } else {
                    if (stats) stats.stringIncludesChecks++
                    normalized.compact ??= normalized.text.replace(/ /g, '')
                    matches = normalized.compact.includes(needles[k])
                }
                if (!matches) {
                    allMatched = false
                    continue
                }
                // Rendering the diagnostic string (including character
                // lookup) is only needed for an actual hit.
                const user = msg?.role === 'user'
                const name = msg && (user ? DBState.db.username :
                    msg.name ?? (msg.saying ? findCharacterbyId(msg.saying)?.name : null) ?? char.name)
                const prompt = msg ? `\x01{{${name}}}:${data}\x01` : lore.prompt
                matchLog.push({
                    prompt: arg.regex ? prompt : (prompt === data ? normalized : fold(prompt)).text,
                    source: msg ? `message ${i} by ${user ? 'user' : 'char'}` : 'lorebook ' + lore.source,
                    activated: keys[k]
                })
                if (arg.regex || !arg.all) return true
            }
        }
        return allMatched
    }

    let matching = true
    let actives:{
        depth:number,
        pos:string,
        prompt:string
        role:'system'|'user'|'assistant'
        order:number
        tokens:number
        priority:number
        source:string
        layer:'character'|'chat'|'module'
        alwaysActive:boolean
        matchedKeys:string[]
        matchedFrom:string[]
        inject:{
            operation:'append'|'prepend'|'replace',
            location:string,
            param:string
            lore:boolean
        }|null
    }[] = []
    const activatedIndexes = new Set<number>()
    let disabledUIPrompts:string[] = []
    let matchTimes = 0
    while(matching){
        matching = false
        if (stats) stats.passes++
        for(let i=0;i<fullLore.length;i++){
            if(activatedIndexes.has(i)){
                continue
            }
            if(fullLore[i].disabled){
                continue
            }
            if(!fullLore[i].alwaysActive && !fullLore[i].key){
                continue
            }
            let activated = true
            let pos = ''
            let inject: LoreInject | null = null
            let depth = 0
            let scanDepth = loreDepth
            let order = fullLore[i].insertorder
            let priority = fullLore[i].insertorder
            let forceState:string = 'none'
            let role:'system'|'user'|'assistant' = 'system'
            let fullWordMatching = fullWordMatchingSetting
            let dontSearchWhenRecursive = false
            let keepActivateAfterMatch = false
            let dontActivateAfterMatch = false
            let itemRecursive:'global'|true|false = 'global'
            let content = ''
            let matchStartIdx = matchLog.length

            const cached = incrementalStates ? incrementalStates[i] : null
            if (cached && cached.epoch === chatSnapshotEpoch) {
                if (cached.dontSearchWhenRecursive || cached.scannedRecursiveCount >= recursivePrompt.length) {
                    if (stats) stats.incrementalSkippedEntries++
                    continue
                }
                activated = searchMatch(currentChat, {
                    keys: cached.keys,
                    needles: cached.needles,
                    searchDepth: 0,
                    regex: false,
                    fullWordMatching: cached.fullWordMatching,
                    dontSearchWhenRecursive: false,
                    recursiveFrom: cached.scannedRecursiveCount,
                })
                cached.scannedRecursiveCount = recursivePrompt.length
                if (!activated) {
                    continue
                }
                incrementalStates[i] = null
                content = cached.content
                pos = cached.pos
                inject = cached.inject
                depth = cached.depth
                order = cached.order
                priority = cached.priority
                role = cached.role
                itemRecursive = cached.itemRecursive
            }
            else {
                if (cached) {
                    incrementalStates[i] = null
                }
                let searchQueries:{
                    keys:string[],
                    negative:boolean,
                    all?:boolean
                }[] | null = null
                let incrementalEligible =
                    incrementalStates !== null &&
                    !fullLore[i].alwaysActive &&
                    !fullLore[i].useRegex &&
                    !fullLore[i].selective &&
                    fullLore[i].mode !== 'child'

                if(fullLore[i].mode === 'child'){
                    activated = false
                    for(let j=0;j<i;j++){
                        if(fullLore[j].id === fullLore[i].id){
                            if(!activatedIndexes.has(j)){
                                fullLore[i].comment = fullLore[j].comment
                                fullLore[i].content = fullLore[j].content
                                fullLore[i].alwaysActive = true
                                activated = true
                            }
                            break
                        }
                    }
                }
                if (stats) stats.decoratorParses++
                content = CCardLib.decorator.parse(fullLore[i].content, (name, arg) => {
                    switch(name){
                        case 'end':{
                            pos = 'depth'
                            depth = 0
                            return
                        }
                        case 'activate_only_after':{
                            incrementalEligible = false
                            const int = parseInt(arg[0])
                            if(Number.isNaN(int)){
                                return false
                            }
                            if(chatLength < int){
                                activated = false
                            }
                            return
                        }
                        case 'activate_only_every': {
                            incrementalEligible = false
                            const int = parseInt(arg[0])
                            if(Number.isNaN(int)){
                                return false
                            }
                            if(chatLength % int !== 0){
                                activated = false
                            }
                            return
                        }
                        case 'keep_activate_after_match':{
                            incrementalEligible = false
                            const vara = getChatVar('__internal_ka_' + (fullLore[i].id ?? pickHashRand(5555,fullLore[i].content).toString()))
                            if(vara === 'true'){
                                forceState = 'activate'
                            }
                            else{
                                keepActivateAfterMatch = true
                            }
                            return false
                        }
                        case 'dont_activate_after_match': {
                            incrementalEligible = false
                            const vara = getChatVar('__internal_da_' + (fullLore[i].id ?? pickHashRand(5555,fullLore[i].content).toString()))
                            if(vara === 'true'){
                                forceState = 'deactivate'
                            }
                            else{
                                dontActivateAfterMatch = true
                            }
                            return false
                        }
                        case 'depth':
                        case 'reverse_depth':{
                            const int = parseInt(arg[0])
                            if(Number.isNaN(int)){
                                incrementalEligible = false
                                return false
                            }
                            depth = int
                            pos = name === 'depth' ? 'depth' : 'reverse_depth'
                            return
                        }
                        case 'instruct_depth':
                        case 'reverse_instruct_depth':
                        case 'instruct_scan_depth':{
                            incrementalEligible = false
                            //the instruct mode does not exists in risu
                            return false
                        }
                        case 'role':{
                            if(arg[0] === 'user' || arg[0] === 'assistant' || arg[0] === 'system'){
                                role = arg[0]
                                return
                            }
                            incrementalEligible = false
                            return false
                        }
                        case 'scan_depth':{
                            scanDepth = parseInt(arg[0])
                            if(Number.isNaN(scanDepth)){
                                incrementalEligible = false
                            }
                            return
                        }
                        case 'is_greeting':{
                            incrementalEligible = false
                            const int = parseInt(arg[0])
                            if(Number.isNaN(int)){
                                return false
                            }
                            if(((char.chats[page].fmIndex ?? -1) + 1) !== int){
                                activated = false
                            }
                            return
                        }
                        case 'position':{
                            if(arg[0].startsWith('pt_') || ["after_desc", "before_desc", "personality", "scenario"].includes(arg[0])){
                                pos = arg[0]
                                return
                            }
                            incrementalEligible = false
                            return false
                        }
                        case 'inject_lore':{
                            inject ??= {
                                operation: 'append',
                                location: '',
                                param: '',
                                lore: true
                            }
                            inject.location = arg.join(' ')
                            inject.lore = true
                            return
                        }
                        case 'inject_at':{
                            inject??= {
                                operation: 'append',
                                location: '',
                                param: '',
                                lore: false
                            }
                            inject.location = arg.join(' ')
                            inject.lore = false
                            return
                        }
                        case 'inject_replace':{
                            inject??= {
                                operation: 'replace',
                                location: '',
                                param: '',
                                lore: false
                            }
                            inject.operation = 'replace'
                            inject.param = arg.join(' ')
                            return
                        }
                        case 'inject_prepend':{
                            inject??= {
                                operation: 'prepend',
                                location: '',
                                param: '',
                                lore: false
                            }
                            inject.operation = 'prepend'
                            inject.param = arg.join(' ')
                            return
                        }
                        case 'ignore_on_max_context':{
                            priority = -1000
                            return
                        }
                        case 'additional_keys':{
                            incrementalEligible = false
                            ;(searchQueries ??= []).push({
                                keys: arg,
                                negative: false
                            })
                            return
                        }
                        case 'exclude_keys':{
                            incrementalEligible = false
                            ;(searchQueries ??= []).push({
                                keys: arg,
                                negative: true
                            })
                            return
                        }
                        case 'exclude_keys_all':{
                            incrementalEligible = false
                            ;(searchQueries ??= []).push({
                                keys: arg,
                                negative: true,
                                all: true
                            })
                            return
                        }
                        case 'match_full_word':{
                            fullWordMatching = true
                            return
                        }
                        case 'match_partial_word':{
                            fullWordMatching = false
                            return
                        }
                        case 'is_user_icon':{
                            incrementalEligible = false
                            //TODO
                            return false
                        }
                        case 'activate':{
                            incrementalEligible = false
                            forceState = 'activate'
                            return
                        }
                        case 'dont_activate':{
                            incrementalEligible = false
                            forceState = 'deactivate'
                            return
                        }
                        case 'disable_ui_prompt':{
                            incrementalEligible = false
                            if(['post_history_instructions','system_prompt'].includes(arg[0])){
                                disabledUIPrompts.push(arg[0])
                                return
                            }
                            return false
                        }
                        case 'probability':{
                            incrementalEligible = false
                            if(Math.random() * 100 > parseInt(arg[0])){
                                activated = false
                            }
                            return
                        }
                        case 'priority':{
                            priority = parseInt(arg[0])
                            if(Number.isNaN(priority)){
                                incrementalEligible = false
                            }
                            return
                        }
                        //We can already do it with search depth, but its more readable and performant this way
                        case 'unrecursive':{
                            itemRecursive = false
                            return
                        }
                        case 'recursive':{
                            itemRecursive = true
                            return
                        }
                        case 'no_recursive_search':{
                            dontSearchWhenRecursive = true
                            return
                        }
                        default:{
                            incrementalEligible = false
                            return false
                        }
                    }
                })


                matchStartIdx = matchLog.length
                if(!activated || forceState !== 'none' || fullLore[i].alwaysActive){
                    //if the lore is not activated or force activated, skip the search
                }
                else if(incrementalEligible && !searchQueries){
                    const keys = fullLore[i].key.split(',').map(key => key.trim()).filter(Boolean)
                    const needles = keys.map(key => {
                        const lower = key.toLocaleLowerCase()
                        return fullWordMatching ? lower : lower.replace(/ /g, '')
                    })
                    const scannedRecursiveCount = dontSearchWhenRecursive ? 0 : recursivePrompt.length
                    const start = Math.max(0, Math.trunc(currentChat.length - scanDepth) || 0)
                    const count = Math.max(0, currentChat.length - start)
                    const result = searchMatch(currentChat, {
                        keys,
                        needles,
                        searchDepth: scanDepth,
                        regex: false,
                        fullWordMatching: fullWordMatching,
                        dontSearchWhenRecursive: dontSearchWhenRecursive
                    })
                    if(!result){
                        activated = false
                        ensureChatSnapshot(count)
                        incrementalStates[i] = {
                            epoch: chatSnapshotEpoch,
                            scannedRecursiveCount,
                            content,
                            pos,
                            inject,
                            depth,
                            order,
                            priority,
                            role,
                            fullWordMatching,
                            dontSearchWhenRecursive,
                            itemRecursive,
                            keys,
                            needles,
                        }
                    }
                }
                else{
                    const queries = searchQueries ?? []
                    queries.push({
                        keys: fullLore[i].key.split(','),
                        negative: false
                    })

                    if(fullLore[i].secondkey && fullLore[i].selective){
                        queries.push({
                            keys: fullLore[i].secondkey.split(','),
                            negative: false
                        })
                    }

                    for(const query of queries){
                        const result = searchMatch(currentChat, {
                            keys: query.keys,
                            searchDepth: scanDepth,
                            regex: fullLore[i].useRegex,
                            fullWordMatching: fullWordMatching,
                            all: query.all,
                            dontSearchWhenRecursive: dontSearchWhenRecursive
                        })
                        if(query.negative){
                            if(result){
                                activated = false
                                break
                            }
                        }
                        else{
                            if(!result){
                                activated = false
                                break
                            }
                        }
                    }
                }

                if(forceState === 'activate'){
                    activated = true
                }
                else if(forceState === 'deactivate'){
                    activated = false
                }
            }

            if(activated){
                const entryMatches = matchLog.slice(matchStartIdx)
                const matchedKeys = [...new Set(entryMatches.map(m => m.activated).filter(Boolean))]
                const matchedFrom = [...new Set(entryMatches.map(m => m.source).filter(Boolean))]
                actives.push({
                    depth: depth,
                    pos: pos,
                    prompt: content,
                    role: role,
                    order: order,
                    // Count tokens against the CBS-evaluated text (e.g. {{#if}}, {{getglobalvar}})
                    // so cutoff reflects what actually reaches the context, not the unevaluated source.
                    // runVar is left false (matching the output path in index.svelte.ts), so this
                    // evaluation has no side effects like setvar.
                    tokens: await tokenize(inChat(() => risuChatParser(content, {chara: char}))),
                    priority: priority,
                    source: fullLore[i].comment || `lorebook ${i}`,
                    layer: layerOf(i),
                    alwaysActive: !!fullLore[i].alwaysActive || forceState === 'activate',
                    matchedKeys,
                    matchedFrom,
                    inject: inject ?? null
                })
                activatedIndexes.add(i)

                if(keepActivateAfterMatch){
                    setChatVar('__internal_ka_' + (fullLore[i].id ?? pickHashRand(5555,fullLore[i].content).toString()), 'true')
                }
                if(dontActivateAfterMatch){
                    setChatVar('__internal_da_' + (fullLore[i].id ?? pickHashRand(5555,fullLore[i].content).toString()), 'true')
                }


                let recursive = recursiveScanning
                if(itemRecursive !== 'global'){
                    recursive = itemRecursive
                }

                if(recursive){
                    matching = true
                    recursivePrompt.push({
                        prompt: content,
                        data: content,
                        source: fullLore[i].comment || `lorebook ${i}`,
                    })
                    activateIncrementalTracking()
                }
                syncChatSnapshot()
            }
        }
    }

    const activesSorted = actives.sort((a,b) => {
        return b.priority - a.priority
    })

    let usedTokens = 0
    const includedSet = new Set<typeof activesSorted[number]>()

    const activesFiltered = activesSorted.filter((act) => {
        if(usedTokens + act.tokens <= loreToken){
            usedTokens += act.tokens
            includedSet.add(act)
            return true
        }
        return false
    })

    const traceEntries: LorebookTraceEntry[] = activesSorted.map((act) => ({
        source: act.source,
        layer: act.layer,
        tokens: act.tokens,
        priority: act.priority,
        order: act.order,
        pos: act.pos || 'default',
        alwaysActive: act.alwaysActive,
        matchedKeys: act.matchedKeys,
        matchedFrom: act.matchedFrom,
        status: includedSet.has(act) ? 'included' : 'evicted',
        contentPreview: act.prompt.length > 500 ? act.prompt.slice(0, 500) + '…' : act.prompt,
    }))
    recordLorebookTrace(traceEntries, {
        used: usedTokens,
        limit: loreToken,
        totalMatched: activesSorted.length,
        includedCount: activesFiltered.length,
        evictedCount: activesSorted.length - activesFiltered.length,
    })

    let activesResorted = activesFiltered.sort((a,b) => {
        return b.order - a.order
    })


    const loreinjectionLores = activesResorted.filter((act) => {
        return act?.inject?.lore
    })

    activesResorted = activesResorted.filter((act) => {
        return !act?.inject?.lore
    })

    //I know this will make token count wrong, but performance is more important here

    for(const lore of loreinjectionLores){
        const foundLoreIndex = activesResorted.findIndex((l) => {
            return l.source === lore.inject.location
        })
        if(foundLoreIndex !== -1){
            const foundLore = activesResorted[foundLoreIndex]
            switch(lore.inject.operation){
                case 'append':{
                    foundLore.prompt += ' ' + lore.prompt
                    break
                }
                case 'prepend':{
                    foundLore.prompt = lore.prompt + ' ' + foundLore.prompt
                    break
                }
                case 'replace':{
                    foundLore.prompt = foundLore.prompt.replace(lore.inject.param, lore.prompt)
                    break
                }
            }
        }
    }

    return {
        actives: activesResorted.reverse(),
        matchLog: matchLog,
    }

}

export async function importLoreBook(mode:'global'|'local'|'sglobal'){
    const selectedID = get(selectedCharID)
    // Capture the import target as object references before the file dialog
    // opens. The dialog can stay open indefinitely while the user switches
    // character/chat/page, so the target is re-validated by identity after the
    // await instead of trusting indexes captured beforehand. ($state proxies
    // are cached per object, so identity comparisons against re-reads hold.)
    const character = mode === 'sglobal' ? null : DBState.db.characters[selectedID]
    const chat = mode === 'local' ? character?.chats[character.chatPage] : null
    const globalPage = mode === 'sglobal' ? DBState.db.loreBook[DBState.db.loreBookPage] : null

    if(mode === 'sglobal' ? !globalPage : !character){
        return
    }
    if(mode === 'local' && !chat){
        return
    }

    const { pickImports } = await import('../importFiles')
    await pickImports(['json','lorebook'], async ({ data: lorebook }) => {
        const targetStillExists =
            mode === 'sglobal' ? DBState.db.loreBook.includes(globalPage) :
            mode === 'global' ? DBState.db.characters.includes(character) :
            DBState.db.characters.includes(character) && character.chats.includes(chat)
        if(!targetStillExists){
            throw Error('The import target was removed while the file dialog was open. Please try again.')
        }
        const lore =
            mode === 'sglobal' ? globalPage.data :
            mode === 'global' ? character.globalLore :
            (chat.localLore ??= [])

        const importedlore = JSON.parse(Buffer.from(lorebook).toString('utf-8'))
        if(importedlore.type === 'risu' && Array.isArray(importedlore.data)){
            const datas:loreBook[] = importedlore.data
            for(const data of datas){
                lore.push(data)
            }
        }
        else if(importedlore.entries){
            const entries:{[key:string]:CCLorebook} = importedlore.entries
            lore.push(...convertExternalLorebook(entries))
        } else throw Error(language.errors.noData)
        return true
    })
}

export interface CCLorebook{
    key:string[]
    comment:string
    content:string
    order:number
    constant:boolean,
    name:string,
    keywords:string[],
    priority:number
    entry:string
    secondary_keys:string[]
    selective:boolean
    forceActivation:boolean
    keys:string[]
    displayName:string
    text:string
    contextConfig?: {
        budgetPriority:number
        prefix:string
        suffix:string
    }
}

export function convertExternalLorebook(entries:{[key:string]:CCLorebook}){
    let lore:loreBook[] = []
    for(const key in entries){
        const currentLore = entries[key]
        lore.push({
            key: currentLore.key ? currentLore.key.join(', ') :
                currentLore.keys ? currentLore.keys.join(', ') :
                currentLore.keywords ? currentLore.keywords.join(', ') : '',
            insertorder: currentLore.order ?? currentLore.priority ?? currentLore?.contextConfig?.budgetPriority ?? 0,
            comment: currentLore.comment || currentLore.name || currentLore.displayName || '',
            content: currentLore.content || currentLore.entry || currentLore.text || '',
            mode: "normal",
            alwaysActive: currentLore.constant ?? currentLore.forceActivation ?? false,
            secondkey: currentLore.secondary_keys ? currentLore.secondary_keys.join(', ') : "",
            selective: currentLore.selective ?? false
        })
    }
    return lore
}

export async function exportLoreBook(mode:'global'|'local'|'sglobal'){
    try {
        const selectedID = get(selectedCharID)
        // sglobal reads the global lorebook page — it must not touch
        // characters[selectedID] (selectedID can be -1, and chats[-1] crashes).
        const lore =
            mode === 'sglobal' ? DBState.db.loreBook[DBState.db.loreBookPage].data :
            mode === 'global' ? DBState.db.characters[selectedID].globalLore :
            DBState.db.characters[selectedID].chats[DBState.db.characters[selectedID].chatPage].localLore
        const stringl = Buffer.from(JSON.stringify({
            type: 'risu',
            ver: 1,
            data: lore
        }), 'utf-8')

        await downloadFile(`lorebook_export.json`, stringl)

        notifySuccess(language.successExport)
    } catch (error) {
        alertError(error)
    }
}
