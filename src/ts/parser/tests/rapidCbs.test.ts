import { readFileSync } from 'node:fs'
import path from 'node:path'
import { writable } from 'svelte/store'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

const h = vi.hoisted(() => {
    process.env.TZ = 'UTC'
    return { db: { characters: [] } as any }
})

vi.mock('../../storage/database.svelte', async () => {
    const pin = await import('../../process/generationPin')
    return {
        appVer: '1.4.1-test',
        getDatabase: () => h.db,
        setDatabase: (v: any) => { h.db = v },
        getCurrentCharacter: () => pin.activeCharacter(),
        getCurrentChat: () => pin.activeChat(),
    }
})
vi.mock('../../stores.svelte', () => ({
    DBState: { get db() { return h.db } },
    selectedCharID: writable(0),
    selIdState: { selId: 0 },
    ReloadGUIPointer: writable(0),
    CurrentTriggerIdStore: writable('trig-42'),
    CharEmotion: writable({}),
}))
vi.mock('../../globalApi.svelte', () => ({
    aiWatermarkingLawApplies: () => false,
    getFileSrc: (p: string) => Promise.resolve(`/assets/${p}`),
    prefetchAssetManifests: () => {},
    resolvePrioritizedAssetManifestNames: () => [],
    loadAssetManifestItems: async () => [],
}))
vi.mock('src/lang', () => ({ language: new Proxy({}, { get: (_t, k) => String(k) }) }))
vi.mock('../../../lang', () => ({ language: new Proxy({}, { get: (_t, k) => String(k) }) }))
vi.mock('../../process/scripts', () => ({ processScriptFull: async (_c: any, s: string) => ({ data: s, emojione: false }) }))
vi.mock('../../process/files/inlays', () => ({ getInlayInfosBatch: async () => new Map() }))
vi.mock('../../process/modules', () => ({
    getModules: () => h.db.modules ?? [],
    getModuleAssets: () => [],
    getModuleLorebooks: () => [
        { key: 'mod', comment: 'Mod', content: 'Module lore.', mode: 'normal', insertorder: 50, alwaysActive: false, secondkey: '', selective: false },
    ],
    getModuleRegexScripts: () => [],
    getModuleTriggers: () => [],
}))

const { hasPotentialCbs, risuChatParser } = await import('../parser.svelte')
const { ensureRapidCbsReady, isRapidCbsReady, syncRapidCbsState } = await import('../rapidCbs')
const pin = await import('../../process/generationPin')

const NOW = Date.UTC(2026, 0, 2, 3, 4, 5)
const wasmBytes = readFileSync(path.join(process.cwd(), 'node_modules/@panpka/rapidcbs/dist/rcbs.wasm'))

function makeDb(useRapidCbs = false) {
    const charA = {
        type: 'character',
        chaId: 'char-a',
        name: 'Alice',
        nickname: '',
        desc: 'Alice is a {{user}}-friendly knight.',
        personality: 'brave',
        scenario: 'a castle',
        exampleMessage: '<START>\n{{char}}: hello',
        firstMessage: 'Greetings.',
        alternateGreetings: ['Alt hi.'],
        systemPrompt: 'char main prompt',
        postHistoryInstructions: 'char jb',
        replaceGlobalNote: '',
        defaultVariables: 'hp=10',
        chatPage: 0,
        prebuiltAssetCommand: true,
        prebuiltAssetExclude: ['asset-secret.png'],
        emotionImages: [['happy', 'emo-happy.png'], ['sad', 'emo-sad.png']],
        additionalAssets: [
            ['map', 'asset-map.png', 'png'],
            ['secret', 'asset-secret.png', 'png'],
            ['theme', 'asset-theme.mp3', 'mp3'],
        ],
        globalLore: [
            { key: 'castle', comment: 'Castle', content: 'A big castle.', mode: 'normal', insertorder: 100, alwaysActive: false, secondkey: '', selective: false },
        ],
        chats: [{
            id: 'chat-a',
            name: 'Chat A',
            fmIndex: -1,
            note: 'the author note',
            localLore: [
                { key: 'chatlore', comment: 'Local', content: 'Chat lore.', mode: 'normal', insertorder: 10, alwaysActive: false, secondkey: '', selective: false },
            ],
            scriptstate: { $gold: '5', $list: '["a","b","c"]', $dict: '{"k":"v"}' },
            message: [
                { role: 'char', data: 'Hi there.', time: NOW - 3_600_000 },
                { role: 'user', data: 'Hello Alice', time: NOW - 600_000 },
                { role: 'char', data: 'How can I help?', time: NOW - 120_000 },
                { role: 'user', data: 'Tell me a story', time: NOW - 60_000 },
            ],
        }],
    }
    const charB = {
        ...structuredClone(charA),
        chaId: 'char-b',
        name: 'Bella',
        chats: [{
            id: 'chat-b',
            name: 'Chat B',
            fmIndex: -1,
            note: 'bella note',
            localLore: [],
            scriptstate: { $gold: '99' },
            message: [{ role: 'user', data: 'Hey Bella', time: NOW - 10_000 }],
        }],
    }
    return {
        useRapidCbs,
        language: 'ko',
        characters: [charA, charB],
        username: 'Bob',
        personaPrompt: 'Bob is a traveller.',
        selectedPersona: 0,
        personas: [{ name: 'Bob', personaPrompt: 'Bob is a traveller.', icon: '' }],
        mainPrompt: 'global main prompt',
        jailbreak: 'global jailbreak',
        jailbreakToggle: true,
        globalNote: 'global note',
        maxContext: 8000,
        aiModel: 'gpt4o',
        subModel: 'gpt4o-mini',
        templateDefaultVariables: 'tmpl=1',
        globalChatVariables: { gv: 'global value' },
        modules: [{ id: 'm1', name: 'Mod One', namespace: 'modone', assets: [['sword', 'sword.png', 'png']] }],
        enabledModules: ['m1'],
        characterOrder: [],
        promptTemplate: undefined,
    }
}

beforeAll(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    for (const m of ['toLocaleTimeString', 'toLocaleDateString', 'toLocaleString'] as const) {
        const orig = Date.prototype[m]
        vi.spyOn(Date.prototype, m).mockImplementation(function (this: Date, loc?: any, opt?: any) {
            return orig.call(this, loc ?? 'en-US', opt)
        })
    }
})

afterAll(async () => {
    await syncRapidCbsState(false)
    vi.useRealTimers()
    vi.restoreAllMocks()
})

beforeEach(() => {
    pin.resetGenerationPins()
})

describe('RapidCBS engines & #each optimization', () => {
    test('uses the built-in parser without loading WASM when disabled', async () => {
        await syncRapidCbsState(false)
        expect(isRapidCbsReady()).toBe(false)
        h.db = makeDb(false)
        expect(risuChatParser('Hello {{user}} & {{char}}!', { chara: h.db.characters[0] })).toBe('Hello Bob & Alice!')
        expect(isRapidCbsReady()).toBe(false)
    })

    test('built-in #each optimization handles nested loops accurately and quickly', async () => {
        await syncRapidCbsState(false)
        h.db = makeDb(false)
        const rows = JSON.stringify(Array.from({ length: 40 }, (_, i) => i))
        const cols = JSON.stringify(Array.from({ length: 40 }, (_, j) => j))
        const tpl = `{{#each::keep ${rows} as r}}{{#each::keep ${cols} as c}}x{{/each}}{{/each}}`
        const out = risuChatParser(tpl, { chara: h.db.characters[0] })
        expect(out.length).toBe(1600)
        expect(out).toBe('x'.repeat(1600))
    })

    test.each([1, 2] as const)('v%i matches built-in JS macros and variable mutations', async version => {
        expect(await ensureRapidCbsReady(version === 1 ? wasmBytes : nextBytes, version)).toBe(true)
        expect(isRapidCbsReady()).toBe(true)

        const cases: { expr: string; opts?: Record<string, unknown> }[] = [
            { expr: 'Hello <user> & <char> / {{bot}}!' },
            { expr: '{{personality}}|{{description}}|{{scenario}}|{{persona}}|{{mainprompt}}|{{jb}}|{{globalnote}}|{{authornote}}' },
            { expr: '{{trigger_id}}|{{maxcontext}}|{{jbtoggled}}|{{model}}|{{axmodel}}|{{prefillsupported}}' },
            { expr: '{{metadata::version}}|{{metadata::language}}|{{metadata::maxcontext}}|{{metadata::imateapot}}|{{metadata::unknownkey}}' },
            { expr: '{{previouscharchat}}|{{previoususerchat}}|{{lastmessage}}|{{lastmessageid}}|{{chatindex}}|{{firstmsgindex}}' },
            { expr: '{{previouscharchat}}|{{previoususerchat}}|{{chatindex}}|{{role}}|{{isfirstmsg}}', opts: { chatID: 2 } },
            { expr: '{{history}}|{{history::role}}|{{userhistory}}|{{charhistory}}' },
            { expr: '{{messagetime}}|{{messagedate}}|{{messageidleduration}}|{{idleduration}}|{{messageunixtimearray}}', opts: { chatID: 2 } },
            { expr: '{{getvar::gold}}|{{getvar::hp}}|{{getvar::tmpl}}|{{getvar::missing}}|{{getglobalvar::gv}}|{{getglobalvar::missing}}' },
            { expr: '{{setvar::gold::42}}{{addvar::gold::8}}{{setdefaultvar::gold::99}}{{setdefaultvar::fresh::7}}{{getvar::gold}}|{{getvar::fresh}}', opts: { runVar: true } },
            { expr: '{{setvar::gold::999}}kept', opts: { rmVar: true } },
            { expr: '{{#when::{{equal::{{getvar::gold}}::5}}}}yes{{:else}}no{{/when}}' },
            { expr: '{{#each [1,2,3] as n}}[{{slot::n}}]{{/each}}' },
            { expr: '{{#func add}}{{calc::{{arg::1}}+{{arg::2}}}}{{/func}}{{call::add::19::23}}' },
            { expr: '{{emotionlist}}|{{assetlist}}|{{chardisplayasset}}|{{moduleenabled::modone}}|{{moduleenabled::nope}}|{{moduleassetlist::modone}}|{{lorebook}}' },
            { expr: '{{risu}}|{{risu::60}}|{{button::Go::cmd}}|{{comment::hi}}', opts: { visualize: true } },
            { expr: '{{char}}|{{user}}', opts: { consistantChar: true } },
        ]

        for (const { expr, opts = {} } of cases) {
            h.db = makeDb(false)
            const jsOut = risuChatParser(expr, { chara: h.db.characters[0], ...opts })
            const jsState = JSON.stringify(h.db.characters[0].chats[0].scriptstate)

            h.db = { ...makeDb(true), rapidCbsVersion: version }
            const rapidOut = risuChatParser(expr, { chara: h.db.characters[0], ...opts })
            const rapidState = JSON.stringify(h.db.characters[0].chats[0].scriptstate)

            expect(rapidOut, `output mismatch for: ${expr}`).toBe(jsOut)
            expect(rapidState, `scriptstate mismatch for: ${expr}`).toBe(jsState)
        }
    })

    test('honors generationPin character scoping and arg.var declarations cleanly', async () => {
        expect(await ensureRapidCbsReady(wasmBytes, 1)).toBe(true)
        h.db = { ...makeDb(true), rapidCbsVersion: 1 }

        // Pin generation on char-a: rendering char-a sees pinned toggles, while
        // rendering char-b scopes to char-b's own name/vars and ignores char-a's pin.
        const token = pin.pinGenerationTarget({ chaId: 'char-a', chatId: 'chat-a' }, { charIndex: 0, chatIndex: 0 }, { toggle_t: 'pinned-on' })
        try {
            const pinnedOut = risuChatParser('{{char}}|{{getvar::gold}}|{{getglobalvar::toggle_t}}', { chara: h.db.characters[0] })
            expect(pinnedOut).toBe('Alice|5|pinned-on')
            const scopedOut = risuChatParser('{{char}}|{{getvar::gold}}|{{getglobalvar::toggle_t}}', { chara: h.db.characters[1] })
            expect(scopedOut).toBe('Bella|99|null')
        } finally {
            pin.releaseGenerationPin(token)
        }

        // Caller passing `var` expects `{{declare::...}}` mutation via built-in parser.
        const declVars: Record<string, string> = {}
        expect(risuChatParser('{{declare::flag}}ok', { chara: h.db.characters[0], var: declVars })).toBe('ok')
        expect(declVars['__declared_flag__']).toBe('1')
    })

    test('does not mangle minified CSS {#id selectors under RapidCBS and caches defaultVariables accurately', async () => {
        expect(await ensureRapidCbsReady(wasmBytes, 1)).toBe(true)
        h.db = { ...makeDb(true), rapidCbsVersion: 1 }

        const minifiedCss = '<style>@media(max-width:600px){#panel{color:red}}.card{#title{font-weight:bold}}</style>'
        expect(hasPotentialCbs(minifiedCss)).toBe(false)
        expect(risuChatParser(minifiedCss, { chara: h.db.characters[0] })).toBe(minifiedCss)

        // Legacy {#...#} block still triggers CBS when paired with #}
        expect(hasPotentialCbs('{#if 1}ok#}')).toBe(true)

        // Default variable cache stays accurate when defaultVariables string changes
        expect(risuChatParser('{{getvar::hp}}', { chara: h.db.characters[0] })).toBe('10')
        h.db.characters[0].defaultVariables = 'hp=99\nmp=50'
        expect(risuChatParser('{{getvar::hp}}|{{getvar::mp}}', { chara: h.db.characters[0] })).toBe('99|50')
    })

    test('unloads WASM cleanly when toggled off', async () => {
        expect(await ensureRapidCbsReady(wasmBytes, 1)).toBe(true)
        expect(isRapidCbsReady()).toBe(true)
        await syncRapidCbsState(false)
        expect(isRapidCbsReady()).toBe(false)
    })
})

const nextBytes = readFileSync(path.join(process.cwd(), 'src/ts/parser/rapid/rcbs2.wasm'))
const { tryRenderRapidCbs, rapidCbsStats, rapidCbsMode, rapidCbsLoadFailed,
    selectRapidCbs, reconcileRapidCbs, retryRapidCbs } = await import('../rapidCbs')
const { runMemoryTrim } = await import('../../memoryTrim')

async function useNext() {
    h.db = { ...makeDb(true), rapidCbsVersion: 2 }
    expect(await ensureRapidCbsReady(nextBytes, 2)).toBe(true)
    const chat = h.db.characters[0].chats[0]
    const parse = (text: string, extra = {}) => risuChatParser(text, { chara: h.db.characters[0], ...extra })
    return { chat, parse }
}

describe('RapidCBS 2.0', () => {
    test('disabling an engine cancels a pending network request and allows a later clean switch', async () => {
        await syncRapidCbsState(false)
        let started!: () => void
        const begin = new Promise<void>(resolve => { started = resolve })
        let signal: AbortSignal
        vi.stubGlobal('fetch', vi.fn((_url: string, options: RequestInit) => new Promise((_resolve, reject) => {
            signal = options.signal!
            signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true })
            started()
        })))
        try {
            const before = ensureRapidCbsReady('/test-await.wasm', 2)
            await begin
            const newest = ensureRapidCbsReady(wasmBytes, 1)
            expect(signal!.aborted).toBe(true)
            expect(await before).toBe(false)
            expect(await newest).toBe(true)
            expect(rapidCbsStats()).toBeUndefined()
        } finally {
            vi.unstubAllGlobals()
            await syncRapidCbsState(false)
        }
    })

    test('precompiles independent condition, loop and math segments and only re-evaluates changed ones', async () => {
        const { parse, chat } = await useNext()
        const source = [
            '{{#when::{{equal::{{getvar::gold}}::5}}}}ready{{:else}}wait{{/when}}',
            '{{#if {{equal::{{getvar::hp}}::10}}}}alive{{/if}}',
            '{{#each::keep {{getvar::list}} as x}}[{{slot::x}}]{{/each}}',
            '{{calc::42+12}}', '{{char}}',
        ].join('|')
        expect(parse(source)).toBe('ready|alive|[a][b][c]|54|Alice')
        const first = rapidCbsStats()!
        chat.scriptstate.$gold = '1'
        expect(parse(source)).toBe('wait|alive|[a][b][c]|54|Alice')
        expect(rapidCbsStats()!.wasmCalls - first.wasmCalls).toBe(1)
        expect(rapidCbsStats()!.reusedParts - first.reusedParts).toBe(4)
        chat.scriptstate.$list = '["q","r"]'
        expect(parse(source)).toBe('wait|alive|[q][r]|54|Alice')
        expect(rapidCbsStats()!.wasmCalls - first.wasmCalls).toBe(2)
        expect(parse('{{calc::3+4}}')).toBe('7')
        expect(parse('{{calc::3+4}}')).toBe('7')
    })

    test('never isolates a loop whose items can inject code or affect the next expression', async () => {
        const { parse, chat } = await useNext()
        const source = '{{#each::keep {{getvar::list}} as item}}{{slot::item}}{{/each}}{{getvar::gold}}'
        expect(parse(source, { runVar: true })).toBe('abc5')
        for (const list of ['["{{addvar::gold::1}}"]', '["\\u007b\\u007baddvar::gold::1\\u007d\\u007d"]']) {
            chat.scriptstate.$list = list
            chat.scriptstate.$gold = '5'
            expect(parse(source, { runVar: true })).toBe('6')
            expect(parse(source, { runVar: true })).toBe('7')
        }
    })

    test('emits RisuPost metadata and logo at the call site without replacing user HTML', async () => {
        const { parse, chat } = await useNext()
        const original = '<img src="/logo2.png" style="height:45px;width:45px" />'
        chat.scriptstate.$logo = original
        const macro = '{{risu}}|{{getvar::logo}}|' + original + '|{{metadata::risutype}}'
        expect(parse(macro)).toBe(original.replace('/logo2.png', '/legacy-logo.png') + '|' + original + '|' + original + '|node')
        expect(parse('{{risu}}|{{getvar::logo}}')).toBe(original.replace('/logo2.png', '/legacy-logo.png') + '|' + original)
    })

    test('defaults unversioned RapidCBS to 2.0 and serializes switches and cancellation', async () => {
        expect(rapidCbsMode(makeDb(false) as any)).toBe('js')
        expect(rapidCbsMode(makeDb(true) as any)).toBe('rapid2')
        expect(rapidCbsMode({ ...makeDb(true), rapidCbsVersion: 1 } as any)).toBe('rapid')
        await syncRapidCbsState(false)
        const loading = ensureRapidCbsReady(nextBytes, 2)
        await syncRapidCbsState(false)
        expect(await loading).toBe(false)
        expect(isRapidCbsReady()).toBe(false)
        const earlier = ensureRapidCbsReady(wasmBytes, 1)
        const latest = ensureRapidCbsReady(nextBytes, 2)
        expect(await earlier).toBe(false)
        expect(await latest).toBe(true)
        expect(rapidCbsStats()).toBeDefined()
        expect(await ensureRapidCbsReady(wasmBytes, 1)).toBe(true)
        expect(rapidCbsStats()).toBeUndefined()
    })

    test('load failure uses JS temporarily, keeps the preference and allows a retry or explicit opt-out', async () => {
        await syncRapidCbsState(false)
        h.db = makeDb(true)
        const fetchEngine = vi.fn()
            .mockResolvedValueOnce(new Response(null, { status: 503 }))
            .mockResolvedValueOnce(new Response(new Uint8Array(nextBytes)))
            .mockResolvedValueOnce(new Response(null, { status: 503 }))
        vi.stubGlobal('fetch', fetchEngine)
        const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
        try {
            expect(await selectRapidCbs(h.db, 'rapid2')).toBe(false)
            expect(rapidCbsLoadFailed()).toBe(true)
            expect(rapidCbsMode(h.db)).toBe('rapid2')
            expect(isRapidCbsReady()).toBe(false)
            expect(risuChatParser('{{calc::21*2}}', { chara: h.db.characters[0] })).toBe('42')
            reconcileRapidCbs('rapid2')
            expect(fetchEngine).toHaveBeenCalledTimes(1)
            retryRapidCbs()
            expect(await ensureRapidCbsReady()).toBe(true)
            expect(rapidCbsLoadFailed()).toBe(false)
            expect(rapidCbsStats()).toBeDefined()
            expect(await selectRapidCbs(h.db, 'rapid')).toBe(false)
            expect(rapidCbsLoadFailed()).toBe(true)
            expect(rapidCbsMode(h.db)).toBe('rapid')
            await selectRapidCbs(h.db, 'js')
            expect(h.db).toMatchObject({ useRapidCbs: false, rapidCbsVersion: 2 })
            expect(rapidCbsLoadFailed()).toBe(false)
            retryRapidCbs()
            expect(fetchEngine).toHaveBeenCalledTimes(3)
            expect(isRapidCbsReady()).toBe(false)
        } finally {
            warning.mockRestore()
            vi.unstubAllGlobals()
            await syncRapidCbsState(false)
        }
    })

    test('indexes collections within a render and invalidates them at every kind of write', async () => {
        const { chat, parse } = await useNext()
        const tag = '{{arrayelement::{{getvar::list}}::-1}}'
        const dict = '{{dictelement::{{getvar::dict}}::k}}'
        const input = [tag, '{{setvar::list::[0,42]}}', tag, dict, '{{setvar::dict::{"k":9} }}', dict,
            '{{arraylength::{{getvar::list}}}}', '{{addvar::list::3}}', tag].join('|')
        const original = structuredClone(chat.scriptstate)
        const actual = parse(input, { runVar: true })
        const updated = structuredClone(chat.scriptstate)
        expect(actual).toContain('c||42|v||9|2|')
        await ensureRapidCbsReady(wasmBytes, 1)
        h.db.rapidCbsVersion = 1
        chat.scriptstate = original
        expect(parse(input, { runVar: true })).toBe(actual)
        expect(chat.scriptstate).toEqual(updated)
    })

    test('matches 0.3.2 on numeric, text, legacy, nested, escaped and inherited lookups', async () => {
        const cases = [
            '[0,-0,1.25,true,false,null,"",{"a":[1,2]},["x"],"\\ud800"]',
            '["this::is an argument","여름 날"]', '상자§검§갑옷', '{bad}', '"json"', '[]', 'null',
            '{"x":5,"x":"last","\\u0079":1,"__proto__":"own","z":[null],"constructor":4}',
            '{"x":{"k":0,"k":8},"y":null,"z":"😀"}',
        ]
        const arrays = ['-1','-2','0','2','3','4','5','6','7','8','9','1.8','42','foo','0x02','']
        const keys = ['x','y','z','undefined','__proto__','toString','constructor','missing','0','length']
        const tpl = '{{arraylength::{{getvar::v}}}}|' +
            arrays.map(k => '{{arrayelement::{{getvar::v}}::' + k + '}}').join('|') + '|' +
            keys.map(k => '{{dictelement::{{getvar::v}}::' + k + '}}').join('|')
        const run = async (v: 1 | 2) => {
            h.db = { ...makeDb(true), rapidCbsVersion: v }
            const chara = h.db.characters[0]
            await ensureRapidCbsReady(v === 1 ? wasmBytes : nextBytes, v)
            return cases.map(value => {
                chara.chats[0].scriptstate.$v = value
                const out = tryRenderRapidCbs(tpl, { db: h.db, chara, chatID: -1 })
                expect(out).not.toBeNull()
                return out
            })
        }
        expect(await run(2)).toEqual(await run(1))
    })

    test('matches whole-template execution across adjacent tags, whitespace and edits', async () => {
        const tags = [
            '{{char}}', '{{bot}}', '{{user}}', '{{getvar::gold}}', '{{getvar:: gold }}',
            '{{getvar::hp}}', '{{getvar::없음}}', '{{getglobalvar::gv}}', '{{getglobalvar::absent}}',
            '{{arraylength::{{getvar::list}}}}', '{{arrayelement::{{getvar::list}}::-1}}',
            '{{dictelement::{{getvar::dict}}::k}}', '{{calc::(2+3)*7}}',
            '{{#if {{equal::{{getvar::gold}}::5}}}} true {{:else}} false {{/if}}',
            '{{#each {{getvar::list}} as i}} [{{slot::i}}] {{/each}}',
            '{{#each::keep {{getvar::list}} as i}} {{slot::i}} {{/each}}',
            '{{img::image.png}}', '{{slot::n}}', '{{inlay::123}}', '{{data::a::b}}',
        ]
        const templates = tags.flatMap(a => tags.map(b => '한글 ' + a + b + '\n' + b + ' ' + a + ' 🌤️'))
        const run = async (v: 1 | 2) => {
            h.db = { ...makeDb(true), rapidCbsVersion: v }
            const chara = h.db.characters[0]
            await ensureRapidCbsReady(v === 1 ? wasmBytes : nextBytes, v)
            const args = { db: h.db, chara, chatID: -1 }
            return templates.map(text => {
                const state = chara.chats[0].scriptstate
                state.$gold = '5'
                state.$list = '["a","b","c"]'
                const first = tryRenderRapidCbs(text, args)
                const second = tryRenderRapidCbs(text, args)
                state.$gold = '0'
                state.$list = '["라","마","바"]'
                return [first, second, tryRenderRapidCbs(text, args)]
            })
        }
        const expected = await run(1)
        const actual = await run(2)
        for (const [i, text] of templates.entries()) {
            expect(actual[i], text).toEqual(expected[i])
        }
    })

    test('reads the variable table once per render, then observes replacements, defaults and field changes', async () => {
        const { parse, chat } = await useNext()
        const char = h.db.characters[0]
        const template = '{{getvar::a}}|{{getvar::b}}|{{getvar::c}}|{{getvar::hp}}'
        let table: Record<string, string | number | boolean> = { $a: 0, $b: false, $c: '' }
        const read = vi.fn(() => table)
        Object.defineProperty(chat, 'scriptstate', { configurable: true, get: read })

        expect(parse(template)).toBe('0|false||10')
        expect(read).toHaveBeenCalledTimes(1)
        table.$b = true
        expect(parse(template)).toBe('0|true||10')
        table = { $a: 7, $c: 'new' }
        char.defaultVariables = 'hp=50\nb=fallback'
        expect(parse(template)).toBe('7|fallback|new|50')
        expect(parse(template)).toBe('7|fallback|new|50')
        expect(read).toHaveBeenCalledTimes(4)
    })

    test('reuses only unchanged portions of the same template, and clears on trim', async () => {
        const { parse, chat } = await useNext()
        const tpl = '<section>{{char}} · {{getvar::gold}} · {{arrayelement::{{getvar::list}}::1}} · {{getglobalvar::gv}}</section>'
        expect(parse(tpl)).toBe('<section>Alice · 5 · b · global value</section>')
        const before = rapidCbsStats()!
        expect(parse(tpl)).toContain('Alice · 5')
        expect(rapidCbsStats()!.fullHits).toBe(before.fullHits + 1)
        chat.scriptstate.$gold = '6'
        expect(parse(tpl)).toContain('Alice · 6')
        expect(rapidCbsStats()!.updatedParts).toBe(before.updatedParts + 1)
        expect(rapidCbsStats()!.reusedParts).toBe(before.reusedParts + 3)
        expect(rapidCbsStats()!.wasmCalls).toBe(before.wasmCalls)
        chat.scriptstate.$list = '["changed","same length"]'
        expect(parse(tpl)).toContain('same length')
        expect(rapidCbsStats()!.wasmCalls).toBe(before.wasmCalls + 1)
        runMemoryTrim()
        expect(parse(tpl)).toContain('same length')
        expect(rapidCbsStats()!.compiles).toBe(before.compiles + 1)
        expect(parse('{{img::smile}}|{{inlay::image-42}}')).toBe('{{img::smile}}|{{inlay::image-42}}')
    })

    test('traces dynamic variable names and branches without caching time, writes, or randomness', async () => {
        const { parse, chat } = await useNext()
        chat.scriptstate.$ref = 'gold'
        const tpl = '{{#when::{{equal::{{getvar::{{getvar::ref}}}}::5}}}}A{{:else}}B{{/when}}'
        expect(parse(tpl)).toBe('A')
        const before = rapidCbsStats()!
        expect(parse(tpl)).toBe('A')
        expect(rapidCbsStats()!.fullHits).toBe(before.fullHits + 1)
        chat.scriptstate.$ref = 'hp'
        expect(parse(tpl)).toBe('B')
        chat.scriptstate.$hp = '5'
        expect(parse(tpl)).toBe('A')
        const hits = rapidCbsStats()!.fullHits
        for (let i = 0; i < 2; i++) {
            expect(parse('{{addvar::gold::1}}{{getvar::gold}}', { runVar: true })).toBe(String(6 + i))
            parse('{{random::A::B}}')
            parse('{{unixtime}}')
        }
        expect(rapidCbsStats()!.fullHits).toBe(hits)
        expect(chat.scriptstate.$gold).toBe('7')
    })

    test('does not replay effects or leak buffered writes on errors, including budget failure', async () => {
        const { parse, chat } = await useNext()
        const chara = h.db.characters[0]
        const args = { db: h.db, chara, chatID: -1, runVar: true }
        expect(tryRenderRapidCbs('{{addvar::gold::2}}{{getvar::list}}', {
            ...args, budget: { alloc: 1 },
        })).toBe('ERROR: Allocation limit reached')
        expect(chat.scriptstate.$gold).toBe('5')
        const log = vi.spyOn(console, 'warn').mockImplementation(() => {})
        try {
            const code = '{{addvar::gold::2}}{{element::[1]::0}}'
            expect(tryRenderRapidCbs(code, args)).toBeNull()
            expect(chat.scriptstate.$gold).toBe('5')
            expect(parse(code, { runVar: true })).toBe('1')
            expect(chat.scriptstate.$gold).toBe('7')
        } finally {
            log.mockRestore()
            await syncRapidCbsState(false)
        }
    })

    test('backs off after repeated engine errors and resumes after 30 seconds', async () => {
        await syncRapidCbsState(false)
        await useNext()
        const args = { db: h.db, chara: h.db.characters[0], chatID: -1 }
        const log = vi.spyOn(console, 'warn').mockImplementation(() => {})
        try {
            for (let i = 0; i < 3; i++) {
                expect(tryRenderRapidCbs('{{char}}', args)).toBe('Alice')
                expect(tryRenderRapidCbs('{{element::[1]::0}}', args)).toBeNull()
            }
            expect(tryRenderRapidCbs('{{char}}', args)).toBeNull()
            expect(risuChatParser('{{char}}', { chara: args.chara })).toBe('Alice')
            vi.setSystemTime(NOW + 30_001)
            expect(tryRenderRapidCbs('{{char}}', args)).toBe('Alice')
        } finally {
            log.mockRestore()
            vi.setSystemTime(NOW)
            await syncRapidCbsState(false)
        }
    })

    test('respects pins, chat switches, role/visualization and volatile context', async () => {
        const { parse, chat } = await useNext()
        const tpl = '{{char}}/{{getvar::gold}}/{{getglobalvar::toggle_x}}'
        const pinId = pin.pinGenerationTarget({ chaId: 'char-a', chatId: 'chat-a' },
            { charIndex: 0, chatIndex: 0 }, { toggle_x: 'A' })
        try {
            expect(parse(tpl)).toBe('Alice/5/A')
            expect(parse(tpl, { chara: h.db.characters[1] })).toBe('Bella/99/null')
        } finally { pin.releaseGenerationPin(pinId) }
        expect(parse(tpl)).toBe('Alice/5/null')
        expect(parse('{{char}}:{{user}}', { consistantChar: true })).toBe('botname:username')
        expect(parse('{{char}}:{{user}}')).toBe('Alice:Bob')
        expect(parse('{{role}}', { role: 'user' })).toBe('user')
        expect(parse('{{role}}', { role: 'char' })).toBe('char')
        expect(parse('{{comment::hi}}')).not.toBe(parse('{{comment::hi}}', { visualize: true }))
        chat.message = Array.from({ length: 1000 }, () => ({ data: '::{{addvar::gold::1}}', role: 'char' }))
        const before = rapidCbsStats()!
        expect(parse('{{arraylength::{{history::role}}}}', { runVar: true })).toBe('1000')
        chat.message.pop()
        expect(parse('{{arraylength::{{history::raw}}}}')).toBe('999')
        expect(rapidCbsStats()!.historyLengths).toBe(before.historyLengths + 2)
        expect(rapidCbsStats()!.wasmCalls).toBe(before.wasmCalls)
        expect(chat.scriptstate.$gold).toBe('5')
    })
})
