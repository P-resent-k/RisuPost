// Rust/WASM CBS template engine (@panpka/rapidcbs) adapter for RisuPost.
// Loaded lazily only when `DBState.db.useRapidCbs` is enabled; falls back cleanly
// to the built-in JS parser while loading, when disabled, or on any runtime error.
import type { RCBSArgs, RCBSHost } from '@panpka/rapidcbs'
import { get } from 'svelte/store'
import { createSubscriber } from 'svelte/reactivity'
import { publicResource } from '../web/standalone'
import { appVer, type Chat, type Database, type character } from '../storage/database.svelte'
import { CurrentTriggerIdStore, DBState } from '../stores.svelte'
import { getCachedFullAssetManifest } from '../storage/assetManifestCache'
import { isMobile, isNodeServer } from '../platform'
import { getChatVar, getChatVarOf, getDefaultChatVar, setChatVar, setChatVarOf } from './chatVar.svelte'
import { registerMemoryTrimHook } from '../memoryTrim'
import { historyScan } from './cbsSyntax'
import { handleOptionalChunkError } from '../optionalChunk'
import { isLowSpecDevice } from '../gui/lowSpec.svelte'
import type { Read } from './rapid/compiled'
import { activeCharIndex, activeChatIndexOf, currentIsReleased, pinnedMainModel, pinnedToggleValue, withShownScope } from '../process/generationPin'
import { getPersonaPrompt, getUserName } from '../util'
import { getModuleLorebooks, getModules } from '../process/modules'
import type { RisuModule } from '../process/modules'
import { getModelInfo } from '../model/modellist'
import { LLMFlags, LLMFormat } from '../model/types'
import type { CbsConditions } from './parser.svelte'

type RapidCbsModule = typeof import('@panpka/rapidcbs')

export interface RapidCbsRenderArgs extends RCBSArgs {
    db: Database
    chara: character | string | null
    chatID: number
    role?: string
    consistantChar?: boolean
    cbsConditions?: CbsConditions
    // Per-render lazy caches so repeated list/context reads stay O(1).
    _selchar?: character | null
    _achara?: character | null
    _chat?: Chat | null
    _vars?: { scriptstate: Chat['scriptstate'], defaults?: string }
    _messagesJson?: (string | undefined)[]
    _assets?: readonly (readonly string[])[] | null
    _displays?: string[] | null
    _charLore?: string[]
    _chatLore?: string[]
    _modLore?: string[]
    _modules?: RisuModule[]
    _reads?: Read[]
    _writes?: Map<string, string | undefined>
}

type Version = 1 | 2
type Runtime = ReturnType<typeof import('./rapid/compiled').createRuntime>
let rcbsModule: RapidCbsModule | null = null
let initPromise: Promise<boolean> | null = null
let activeDownload: AbortController | undefined
let target: Version | undefined
let version: Version | undefined
let revision = 0
let runtime: Runtime | undefined
let ready = false
let warnedLoadFailure = false
let warnedRenderFailure = false
let consecutiveErrors = 0
let failureWindow = 0
let pausedUntilMs = 0
const RAPIDCBS_ERROR_THRESHOLD = 3
const RAPIDCBS_COOLDOWN_MS = 30_000

const RISU_TAG_RE = /\{\{\s*risu(?:\s*(?:::|:|\}\}))/i

function getSelChar(args: RapidCbsRenderArgs): character | undefined {
    if (args._selchar === undefined) {
        args._selchar = args.db?.characters?.[activeCharIndex()] ?? null
    }
    return args._selchar ?? undefined
}

function getAChara(args: RapidCbsRenderArgs): character | undefined {
    if (args._achara === undefined) {
        const argChara = args.chara
        args._achara = (argChara && typeof argChara !== 'string') ? argChara : (getSelChar(args) ?? null)
    }
    return args._achara ?? undefined
}

function getChat(args: RapidCbsRenderArgs): Chat | undefined {
    if (args._chat === undefined) {
        const selchar = getSelChar(args)
        args._chat = selchar?.chats?.[activeChatIndexOf(selchar)] ?? null
    }
    return args._chat ?? undefined
}

function getCharAssets(args: RapidCbsRenderArgs): readonly (readonly string[])[] | undefined {
    if (args._assets === undefined) {
        const selchar = getSelChar(args)
        args._assets = selchar
            ? ((selchar.additionalAssets ?? getCachedFullAssetManifest(selchar.additionalAssetManifest?.id)) ?? null)
            : null
    }
    return args._assets ?? undefined
}

function getCharDisplays(args: RapidCbsRenderArgs): string[] | undefined {
    if (args._displays === undefined) {
        const selchar = getSelChar(args)
        if (!selchar) {
            args._displays = null
        } else if (!selchar.prebuiltAssetCommand) {
            args._displays = []
        } else {
            const excludes = selchar.prebuiltAssetExclude ?? []
            const assets = getCharAssets(args) ?? []
            args._displays = assets.filter((f) => !excludes.includes(f[1])).map((f) => f[0])
        }
    }
    return args._displays ?? undefined
}

function getCachedModules(args: RapidCbsRenderArgs): RisuModule[] {
    if (args._modules === undefined) {
        args._modules = getModules() ?? []
    }
    return args._modules
}

function getLoreStrings(args: RapidCbsRenderArgs, kind: 'charLorebooks' | 'chatLorebooks' | 'moduleLorebooks'): string[] {
    if (kind === 'charLorebooks') {
        args._charLore ??= (getAChara(args)?.globalLore ?? []).map((v) => JSON.stringify(v))
        return args._charLore
    }
    if (kind === 'chatLorebooks') {
        args._chatLore ??= (getChat(args)?.localLore ?? []).map((v) => JSON.stringify(v))
        return args._chatLore
    }
    args._modLore ??= (getModuleLorebooks() ?? []).map((v) => JSON.stringify(v))
    return args._modLore
}

function resolveModelInfo(args: RapidCbsRenderArgs) {
    return getModelInfo(pinnedMainModel() ?? args.db.aiModel)
}

const host: RCBSHost<RapidCbsRenderArgs> = {
    getText(key, args) {
        switch (key) {
            case 'userName':
                return args.consistantChar ? 'username' : getUserName()
            case 'persona':
                return getPersonaPrompt()
            case 'charName': {
                if (args.consistantChar) return 'botname'
                const currentChar = getSelChar(args)
                if (currentChar) return currentChar.nickname || currentChar.name
                if (args.chara) return typeof args.chara === 'string' ? args.chara : args.chara.name
                return undefined
            }
            case 'charId':
                // The seed belongs to the chat owner, including group chats.
                return (version === 2 ? getSelChar(args) : getAChara(args))?.chaId
            case 'personality':
                return getAChara(args)?.personality
            case 'description':
                return getAChara(args)?.desc
            case 'scenario':
                return getAChara(args)?.scenario
            case 'exampleMsg':
                return getAChara(args)?.exampleMessage
            case 'chatId':
                return getChat(args)?.id
            case 'authorNote': {
                const chat = getChat(args)
                if (chat?.note) return chat.note
                const template = args.db?.promptTemplate
                if (template) {
                    for (const v of template) {
                        if (v.type === 'authornote' && v.defaultText) return v.defaultText
                    }
                }
                return ''
            }
            case 'currentRole':
                return args.cbsConditions?.chatRole || undefined
            case 'defaultRole':
                return args.role
            case 'greeting': {
                const selchar = getSelChar(args)
                const chat = getChat(args)
                if (!selchar || !chat) return undefined
                return chat.fmIndex === -1 ? selchar.firstMessage : selchar.alternateGreetings?.[chat.fmIndex]
            }
            case 'greetingIndex': {
                const chat = getChat(args)
                return chat?.fmIndex !== undefined ? String(chat.fmIndex) : undefined
            }
            case 'mainPrompt':
                return args.db?.mainPrompt
            case 'jailbreak':
                return args.db?.jailbreak
            case 'globalNote':
                return args.db?.globalNote
            case 'triggerId':
                return get(CurrentTriggerIdStore) ?? undefined
            case 'version':
                return appVer
            case 'platform': {
                const platform = isNodeServer ? 'node' : 'web'
                // The original SDK has no separate mobile and logo fields.
                // Only the patched binary understands the two extra lines.
                return version === 2 ? [platform, Number(isMobile), publicResource('legacy-logo.png')].join('\n') : platform
            }
            case 'hostLanguage':
                return args.db?.language
            case 'browserLanguage':
                return typeof navigator !== 'undefined' ? navigator.language : ''
            case 'screenWidth':
                return typeof window !== 'undefined' ? window.innerWidth.toString() : undefined
            case 'screenHeight':
                return typeof window !== 'undefined' ? window.innerHeight.toString() : undefined
            case 'maxContext':
                return args.db?.maxContext !== undefined ? args.db.maxContext.toString() : undefined
            case 'mainModel':
                return pinnedMainModel() ?? args.db?.aiModel
            case 'auxModel':
                return args.db?.subModel
            case 'modelFullName': {
                const m = resolveModelInfo(args)
                return m.name ?? m.id
            }
            case 'modelShortName': {
                const m = resolveModelInfo(args)
                return m.shortName ?? m.name ?? m.id
            }
            case 'modelInternalId': {
                const m = resolveModelInfo(args)
                return m.internalID ?? m.id
            }
            case 'modelFormat': {
                const m = resolveModelInfo(args)
                return m.format !== undefined ? m.format.toString() : undefined
            }
            case 'modelProvider': {
                const m = resolveModelInfo(args)
                return m.provider !== undefined ? m.provider.toString() : undefined
            }
            case 'modelTokenizer': {
                const m = resolveModelInfo(args)
                return m.tokenizer !== undefined ? m.tokenizer.toString() : undefined
            }
            default:
                return undefined
        }
    },

    getBool(key, args) {
        switch (key) {
            case 'isGroup':
                return (getSelChar(args) as { type?: string } | undefined)?.type === 'group'
            case 'isCharGroup':
                return (getAChara(args) as { type?: string } | undefined)?.type === 'group'
            case 'isGreeting':
                return !!args.cbsConditions?.firstmsg
            case 'jailbreakOn':
                return !!args.db?.jailbreakToggle
            case 'canPrefill': {
                const mainModel = pinnedMainModel() ?? args.db?.aiModel ?? ''
                const modelInfo = getModelInfo(mainModel)
                if (modelInfo.format === LLMFormat.Anthropic || modelInfo.format === LLMFormat.AnthropicLegacy) {
                    return modelInfo.flags.includes(LLMFlags.hasPrefill)
                }
                return mainModel.startsWith('claude')
            }
            default:
                return false
        }
    },

    getListLen(key, args) {
        switch (key) {
            case 'messages':
            case 'messageTexts':
            case 'messageRoles':
                return getChat(args)?.message?.length
            case 'emotions':
                return getSelChar(args)?.emotionImages?.length
            case 'assets':
                return getCharAssets(args)?.length
            case 'displays':
                return getCharDisplays(args)?.length
            case 'charLorebooks':
            case 'chatLorebooks':
            case 'moduleLorebooks':
                return getLoreStrings(args, key).length
            default:
                return undefined
        }
    },

    getListItem(key, at, args) {
        switch (key) {
            case 'messages': {
                const msgs = getChat(args)?.message
                if (!msgs || at < 0 || at >= msgs.length) return undefined
                args._messagesJson ??= new Array(msgs.length)
                let cached = args._messagesJson[at]
                if (cached === undefined) {
                    cached = JSON.stringify(msgs[at])
                    args._messagesJson[at] = cached
                }
                return cached
            }
            case 'messageTexts':
                return getChat(args)?.message?.[at]?.data
            case 'messageRoles':
                return getChat(args)?.message?.[at]?.role
            case 'emotions':
                return getSelChar(args)?.emotionImages?.[at]?.[0]
            case 'assets':
                return getCharAssets(args)?.[at]?.[0]
            case 'displays':
                return getCharDisplays(args)?.[at]
            case 'charLorebooks':
            case 'chatLorebooks':
            case 'moduleLorebooks':
                return getLoreStrings(args, key)[at]
            default:
                return undefined
        }
    },

    setChatVar(key, value, args) {
        if (currentIsReleased()) return
        // The SDK may flush while evaluating, even on an error. Expose the
        // writes to this render only until the whole execution succeeds.
        args._writes ??= new Map()
        args._writes.set(key, value)
    },

    getChatVar(key, args) {
        const selchar = getSelChar(args)
        if (args._writes?.has(key)) {
            return args._writes.get(key) ?? getDefaultChatVar(key, selchar?.defaultVariables)
        }
        const chat = getChat(args)
        if (selchar && chat) {
            // Resolve the two reactive containers once per synchronous render.
            // Keep reading each live field, including undefined values. Worker
            // validation and subsequent renders receive fresh args.
            if (version === 2) {
                const vars = args._vars ??= { scriptstate: chat.scriptstate, defaults: selchar.defaultVariables }
                return getChatVarOf(vars, key, vars.defaults)
            }
            return getChatVarOf(chat, key, selchar.defaultVariables)
        }
        return getChatVar(key)
    },

    getGlobalVar(key, args) {
        const pinned = pinnedToggleValue(key)
        if (pinned !== undefined) {
            return pinned ?? undefined
        }
        const globals = args.db?.globalChatVariables
        if (globals && Object.hasOwn(globals, key)) {
            return globals[key]
        }
        return undefined
    },

    getCurrIndex(args) {
        return args.chatID !== -1 ? args.chatID : undefined
    },

    getLastMsg(role, end, args) {
        const msgs = getChat(args)?.message
        if (!msgs) return undefined
        const limit = Math.min(end, msgs.length)
        for (let i = limit - 1; i >= 0; i--) {
            if (msgs[i]?.role === role) return i
        }
        return undefined
    },

    getMsgTime(at, args) {
        const msgs = getChat(args)?.message
        if (!msgs || at < 0 || at >= msgs.length) return undefined
        const time = msgs[at]?.time
        return time ? Number(time) : null
    },

    isModuleEnabled(name, args) {
        return getCachedModules(args).some((m) => m.namespace === name)
    },

    getModuleAssetLen(name, args) {
        const mod = getCachedModules(args).find((m) => m.namespace === name)
        if (!mod) return undefined
        const assets = mod.assets ?? getCachedFullAssetManifest(mod.assetManifest?.id)
        return assets?.length
    },

    getModuleAsset(name, at, args) {
        const mod = getCachedModules(args).find((m) => m.namespace === name)
        if (!mod) return undefined
        const assets = mod.assets ?? getCachedFullAssetManifest(mod.assetManifest?.id)
        return assets?.[at]?.[0]
    },

    toLocaleTime(time) {
        return new Date(time).toLocaleTimeString()
    },

    toLocaleDate(time) {
        return new Date(time).toLocaleDateString()
    },

    utcOffset(time) {
        return -new Date(time).getTimezoneOffset() * 60_000
    },

    now() {
        return Date.now()
    },

    random() {
        return Math.random()
    },
}

// 'rapid2' identifies PostCBS in existing settings, plugins and test hooks.
export type RapidCbsMode = 'js' | 'rapid' | 'rapid2'

export function rapidCbsMode(db: Database): RapidCbsMode {
    return !db?.useRapidCbs ? 'js' : db.rapidCbsVersion === 1 ? 'rapid' : 'rapid2'
}

export function isRapidCbsEnabled(db?: Database): boolean {
    return !!(db ?? DBState.db)?.useRapidCbs
}

export function isRapidCbsReady(): boolean {
    return ready && rcbsModule !== null
}

// Keep an unavailable engine selected across reloads. A temporary outage
// must not overwrite the user's preference with an explicit JS selection.
let loadFailed = false
let invalidateLoadStatus: (() => void) | undefined
const trackLoadStatus = createSubscriber(update => {
    invalidateLoadStatus = update
    return () => { invalidateLoadStatus = undefined }
})

export function rapidCbsLoadFailed() {
    trackLoadStatus()
    return loadFailed
}

export function retryRapidCbs() {
    const db = DBState.db
    if (loadFailed && db?.useRapidCbs) void syncRapidCbsState(true, db.rapidCbsVersion)
}

function setLoadFailed(failed: boolean) {
    if (loadFailed === failed) return
    loadFailed = failed
    if (typeof window !== 'undefined') {
        if (failed) window.addEventListener('online', retryRapidCbs)
        else window.removeEventListener('online', retryRapidCbs)
    }
    invalidateLoadStatus?.()
}

export function rapidCbsStats() {
    return runtime && { ...runtime.stats }
}

function clearRapidCaches() {
    historyScan.clear()
    runtime?.clear()
}

registerMemoryTrimHook(clearRapidCaches)

// The SDK also accepts a compiled module. Compile the bundled asset once and
// share it with the worker using structured clone, without a second fetch.
async function downloadEngine(src: string | URL) {
    const download = new AbortController()
    activeDownload = download
    const timeout = setTimeout(() => download.abort(), 20_000)
    try {
        const response = await fetch(src, { signal: download.signal })
        if (!response.ok) throw new Error('CBS engine download failed (HTTP ' + response.status + ')')
        if (WebAssembly.compileStreaming && response.headers.get('content-type')?.includes('application/wasm')) {
            return await WebAssembly.compileStreaming(response)
        }
        return await WebAssembly.compile(await response.arrayBuffer())
    } finally {
        clearTimeout(timeout)
        if (activeDownload === download) activeDownload = undefined
    }
}

let engine: typeof import('./rapid/rapidEngine') | undefined
let importFailures = 0

// Browsers remember a failed import for the lifetime of a module URL. Retry
// only this build's own entry with a new fragment, keeping the HTTP cache key.
// Use one import so Vite cannot emit sibling failures outside our catch.
async function loadEngine() {
    if (engine) return engine
    try {
        if (importFailures && typeof document !== 'undefined') {
            const asset = document.head.querySelector<HTMLMetaElement>('meta[name="risupost-rapid-engine"]')?.content
            if (asset && /^assets\/rapidEngine-[\w-]+\.js$/.test(asset)) {
                const url = new URL(import.meta.env.BASE_URL + asset, location.href)
                url.hash = 'retry-' + importFailures
                engine = await import(/* @vite-ignore */ url.href)
                return engine
            }
        }
        engine = await import('./rapid/rapidEngine')
        return engine
    } catch (error) {
        importFailures++
        handleOptionalChunkError(error)
        throw error
    }
}

// The SDK owns one instance per JS realm. Never initialize a replacement
// while a previous fetch is still in flight. The last selection wins.
export function ensureRapidCbsReady(
    wasmOverride?: string | URL | BufferSource | WebAssembly.Module,
    requested: Version = DBState.db?.rapidCbsVersion === 1 ? 1 : 2,
): Promise<boolean> {
    if (ready && version === requested) return Promise.resolve(true)
    if (initPromise && target === requested) return initPromise
    const previous = initPromise
    const id = ++revision
    setLoadFailed(false)
    activeDownload?.abort()
    target = requested
    ready = false
    initPromise = (async () => {
        if (previous) await previous
        if (revision !== id) return false
        try {
            clearRapidCaches()
            runtime = undefined
            version = undefined
            if (rcbsModule && !rcbsModule.dropPanpkaRcbs()) return false
            const loader = await loadEngine()
            if (revision !== id) return false
            const mod = loader.sdk
            const compiled = requested === 2 ? loader : undefined
            const src = wasmOverride ?? (requested === 2 ? loader.v2 : loader.v1)
            const wasm = typeof src === 'string' || src instanceof URL ? await downloadEngine(src) : src
            if (revision !== id) return false
            await mod.initPanpkaRcbs(wasm, compiled ? compiled.observingHost(host) : host)
            if (revision !== id) {
                mod.dropPanpkaRcbs()
                return false
            }
            rcbsModule = mod
            runtime = compiled?.createRuntime(host, isMobile || isLowSpecDevice(), wasm)
            version = requested
            ready = true
            warnedLoadFailure = false
            return true
        } catch (err) {
            if (id === revision && !warnedLoadFailure) {
                warnedLoadFailure = true
                console.warn(requested === 2 ? '[PostCBS]' : '[RapidCBS]', 'Initialization failed, using built-in parser:', err)
            }
            return false
        }
    })().finally(() => {
        if (id === revision) {
            initPromise = null
            setLoadFailed(!ready)
        }
    })
    return initPromise
}

export async function syncRapidCbsState(enabled: boolean, requested?: Version): Promise<boolean> {
    consecutiveErrors = pausedUntilMs = failureWindow = 0
    if (enabled) return ensureRapidCbsReady(undefined, requested)
    const id = ++revision
    setLoadFailed(false)
    activeDownload?.abort()
    target = version = undefined
    ready = false
    clearRapidCaches()
    runtime = undefined
    if (initPromise) await initPromise
    if (id === revision) {
        initPromise = null
        rcbsModule?.dropPanpkaRcbs()
    }
    return false
}

export function selectRapidCbs(db: Database, mode: RapidCbsMode) {
    db.useRapidCbs = mode !== 'js'
    db.rapidCbsVersion = mode === 'rapid' ? 1 : 2
    return syncRapidCbsState(db.useRapidCbs, db.rapidCbsVersion)
}

/** Follow external changes without restarting the selected engine or
 * resetting its error cooldown when a settings control made the change. */
export function reconcileRapidCbs(mode: RapidCbsMode) {
    if (mode === 'js') {
        if (ready || target !== undefined) void syncRapidCbsState(false)
        return
    }
    const requested = mode === 'rapid2' ? 2 : 1
    if (target === requested && (ready || initPromise || loadFailed)) return
    void syncRapidCbsState(true, requested)
}

function evaluate(text: string, args: RapidCbsRenderArgs) {
    return rcbsModule!.rcbsChatParser(text, args)
}

// Called only by editdisplay after scripts and plugins have produced text.
// Re-enter the shown scope after the await and re-check the live values.
export function tryRapidDisplay(text: string, input: RapidCbsRenderArgs, signal?: AbortSignal) {
    const active = runtime
    if (!active || !ready || !input.db.useRapidCbs || input.db.rapidCbsVersion !== 2 ||
        input.runVar || input.rmVar || input.visualize || input.tokenizeAccurate || input.budget ||
        (pausedUntilMs && Date.now() < pausedUntilMs)) return
    const args = { ...input }
    const chat = getChat(args)
    if (!chat) return
    const work = active.renderDisplay(text, args, chat, signal)
    return work?.then(result => {
        if (!result || runtime !== active || signal?.aborted) return null
        return withShownScope(() => {
            const fresh = { ...input }
            if (input.db !== DBState.db || getChat(fresh) !== chat) return null
            for (const { kind, key, value } of result.reads) {
                const current = kind === 'chat' ? host.getChatVar(key, fresh)
                    : kind === 'global' ? host.getGlobalVar(key, fresh) : host.getText(kind, fresh)
                if (current !== value) return null
            }
            active.remember(text, 0, result)
            return result.output
        })
    })
}

/** Only raw history is an array of precisely one escaped string per message.
 * The argumentless tag instead renders the greeting and each message and may
 * change variables. Preserve all budget checks on unknown or oversized input. */
function rawHistoryLength(text: string, args: RapidCbsRenderArgs): string | undefined {
    if (text !== '{{arraylength::{{history::role}}}}' && text !== '{{arraylength::{{history::raw}}}}') return
    const messages = getChat(args)?.message
    if (!messages || args.budget) return
    const roles = text.includes('::role')
    // ItemsWriter escapes double colons and then quotes each string. Even
    // escaped control characters fit in 7 bytes per UTF-16 code unit.
    let bytes = 32
    for (const msg of messages) {
        if (typeof msg?.data !== 'string' || (roles && typeof msg.role !== 'string')) return
        bytes += 3 + 7 * (msg.data.length + (roles ? msg.role.length + 2 : 0))
        if (bytes > 64 * 1024 * 1024) return
    }
    return String(messages.length)
}

/** null delegates to JS. Budget failures stop here and cannot leak writes. */
export function tryRenderRapidCbs(text: string, input: RapidCbsRenderArgs): string | null {
    if (!ready || !rcbsModule || version !== (input.db.rapidCbsVersion === 1 ? 1 : 2)) return null
    if (pausedUntilMs && Date.now() < pausedUntilMs) return null
    const args: RapidCbsRenderArgs = { ...input, compat: 'compat' }
    let out: string
    try {
        if (runtime && text.startsWith('{{arraylength::{{history::')) {
            const length = rawHistoryLength(text, args)
            if (length !== undefined) {
                runtime.stats.historyLengths++
                return length
            }
        }
        out = runtime ? runtime.render(text, args, getChat(args), evaluate) : evaluate(text, args)
        if (version === 1 && RISU_TAG_RE.test(text) && !text.includes('<img src="/logo2.png"')) {
            out = out.replaceAll('<img src="/logo2.png"', '<img src="' + publicResource('legacy-logo.png') + '"')
        }
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (msg.includes('depth budget')) return 'ERROR: Call stack limit reached'
        if (msg.includes('alloc budget')) return 'ERROR: Allocation limit reached'
        // Successful names between repeated expensive failures must not
        // reset the cooldown. Do not keep the template or a variable dump.
        const now = Date.now()
        if (now - failureWindow >= 10_000 || now < failureWindow) {
            failureWindow = now
            consecutiveErrors = 0
        }
        if (++consecutiveErrors >= RAPIDCBS_ERROR_THRESHOLD) pausedUntilMs = now + RAPIDCBS_COOLDOWN_MS
        if (!warnedRenderFailure) {
            warnedRenderFailure = true
            console.warn(version === 2 ? '[PostCBS]' : '[RapidCBS]', 'Render failed, using built-in parser:', err)
        }
        return null
    }
    // Outside the fallback guard: never retry a partially committed write.
    if (args._writes && !currentIsReleased()) {
        const chat = getChat(args)
        for (const [key, value] of args._writes) {
            if (chat) setChatVarOf(chat, key, value as string)
            else setChatVar(key, value as string)
        }
    }
    return out
}
