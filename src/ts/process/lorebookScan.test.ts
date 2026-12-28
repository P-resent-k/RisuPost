import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { loreBook } from '../storage/database.svelte'
import { loadLoreBookV3Prompt, type LorebookScanStats } from './lorebook.svelte'

const fixture = vi.hoisted(() => ({
    db: {} as any,
    trace: vi.fn(),
    vars: new Map<string, string>(),
    tokenize: async (s: string) => s.length,
}))
vi.mock('../stores.svelte', () => ({ DBState: fixture, selectedCharID: {} }))
vi.mock('../parser/chatVar.svelte', () => ({
    getChatVarOf: (_chat: any, key: string) => fixture.vars.get(key) ?? '',
    setChatVarOf: (_chat: any, key: string, value: string) => { fixture.vars.set(key, value) },
}))
vi.mock('../parser/parser.svelte', () => ({ risuChatParser: (s: string) => s }))
vi.mock('../tokenizer', () => ({ tokenize: (s: string) => fixture.tokenize(s) }))
vi.mock('../util', () => ({
    findCharacterbyId: () => ({ name: 'Guest' }),
    pickHashRand: (max: number, str: string) => str.length % max,
}))
vi.mock('../alert', () => ({}))
vi.mock('../../lang', () => ({}))
vi.mock('../globalApi.svelte', () => ({}))
vi.mock('./modules', () => ({ getModuleLorebooks: () => [] }))
vi.mock('./generationPin', () => ({ activeCharIndex: () => 0, activeChatIndexOf: () => 0 }))
vi.mock('../debug/promptInspector.svelte', () => ({ recordLorebookTrace: fixture.trace }))

function lore(key: string, content = 'related', options: Partial<loreBook> = {}): loreBook {
    return { key, content, mode: 'normal', comment: key, alwaysActive: false,
        insertorder: 100, secondkey: '', selective: false, ...options }
}

function setup(lines: string[], entries: loreBook[], recursiveScanning = false) {
    const chat = { localLore: [], message: lines.map(data => ({ role: 'user', data })) }
    fixture.db = {
        characters: [{ name: 'Bot', chats: [chat], globalLore: entries, loreSettings: { recursiveScanning } }],
        username: 'Reader', loreBookDepth: 5, loreBookToken: 500,
    }
    return chat
}

beforeEach(() => {
    fixture.trace.mockClear()
    fixture.vars.clear()
    fixture.tokenize = async (s: string) => s.length
})

it.each([1, 2, 3, 4, 5, 6, 7])('scans the last five messages of a %i-message chat', async n => {
    setup(['첫 언급', ...Array(n - 1).fill('...')], [lore('첫언급')])
    const { actives, matchLog } = await loadLoreBookV3Prompt()
    expect(actives).toHaveLength(n <= 5 ? 1 : 0)
    if (n <= 5) expect(matchLog[0]).toEqual({
        source: 'message 0 by user', prompt: '\x01{{reader}}:첫 언급\x01', activated: '첫언급',
    })
})

it('keeps raw regex input and folded/whole-word keys separate, even after an edit', async () => {
    const chat = setup(['Alpha Beta {{//Hidden}} {{comment:Secret}}'], [
        lore('alpha beta'), lore('hidden'), lore('SECRET'), lore('alp', '@@match_full_word\nshort'),
        lore('beta', '@@match_full_word\nword'), lore('/Hidden/g', 'raw', { useRegex: true }),
        lore('/Hidden/g', 'again', { useRegex: true }), lore('/[/g', 'invalid', { useRegex: true }),
        lore('alpha', 'both', { selective: true, secondkey: 'beta' }),
    ])
    const result = await loadLoreBookV3Prompt()
    expect(result.actives.map(a => a.prompt).sort()).toEqual(['again', 'both', 'raw', 'related', 'word'])
    expect(result.matchLog.find(m => m.activated === '/Hidden/g')?.prompt).toContain('{{//Hidden}}')
    expect(result.matchLog[0].prompt).not.toContain('hidden')
    chat.message[0].data = 'Another topic'
    expect((await loadLoreBookV3Prompt()).actives).toEqual([])
})

it('keeps recursion, custom depths, exclusions and the budget trace in activation order', async () => {
    setup(['old', 'new'], [
        lore('old', '@@scan_depth 1\nnot visible'),
        lore('chain', '@@scan_depth 0\nend', { insertorder: 1 }),
        lore('chain', '@@no_recursive_search\nnot recursive'),
        lore('new', '@@exclude_keys old\nexcluded'),
        lore('new', 'chain', { comment: 'start' }),
    ], true)
    fixture.db.loreBookToken = 5
    const { actives, matchLog } = await loadLoreBookV3Prompt()
    expect(actives.map(a => a.prompt)).toEqual(['chain'])
    expect(matchLog.filter(m => m.activated === 'chain')).toEqual([
        { source: 'lorebook start', prompt: 'chain', activated: 'chain' },
    ])
    expect(fixture.trace.mock.calls[0][0].map((e: any) => [e.source, e.status])).toEqual([
        ['start', 'included'], ['chain', 'evicted'],
    ])
})

function emptyStats(): LorebookScanStats {
    return {
        passes: 0,
        decoratorParses: 0,
        stringIncludesChecks: 0,
        fullWordChecks: 0,
        regexChecks: 0,
        incrementalSkippedEntries: 0,
        chatInvalidations: 0,
    }
}

async function runBaselineVsIncremental(prepare: () => void) {
    fixture.trace.mockClear()
    fixture.vars.clear()
    prepare()
    const baseStats = emptyStats()
    const base = await loadLoreBookV3Prompt(undefined, { incrementalScan: false, stats: baseStats })
    const baseTrace = structuredClone(fixture.trace.mock.calls)
    const baseVars = new Map(fixture.vars)

    fixture.trace.mockClear()
    fixture.vars.clear()
    prepare()
    const optStats = emptyStats()
    const opt = await loadLoreBookV3Prompt(undefined, { incrementalScan: true, stats: optStats })
    const optTrace = structuredClone(fixture.trace.mock.calls)
    const optVars = new Map(fixture.vars)

    expect(opt).toEqual(base)
    expect(optTrace).toEqual(baseTrace)
    expect(optVars).toEqual(baseVars)
    expect(optStats.passes).toBe(baseStats.passes)
    return { base, opt, baseStats, optStats }
}

function buildChainLorebooks(chainLen: number, fillerCount: number, reverse: boolean): loreBook[] {
    const chain: loreBook[] = []
    for (let i = 0; i < chainLen; i++) {
        const key = i === 0 ? 'trigger_000' : `chain_key_${String(i).padStart(3, '0')}`
        const nextKey = i + 1 < chainLen ? `chain_key_${String(i + 1).padStart(3, '0')}` : 'chain_end'
        chain.push(lore(key, nextKey, { comment: `chain_${i}`, insertorder: 100 + i }))
    }
    const fillers: loreBook[] = []
    for (let i = 0; i < fillerCount; i++) {
        fillers.push(lore(`unrelated_key_${i}`, `filler_body_${i}`, { comment: `filler_${i}`, insertorder: 50 }))
    }
    return reverse ? [...fillers, ...chain.reverse()] : [...chain, ...fillers]
}

describe('incremental recursive scanning (D)', () => {
    it('matches baseline exactly on a 1,000-rule 50-step reverse chain and cuts checks by >=85%', async () => {
        const messages = [
            'intro line 1', 'intro line 2', 'intro line 3', 'intro line 4',
            'intro line 5', 'intro line 6', 'intro line 7', 'start with trigger_000 here',
        ]
        const entries = buildChainLorebooks(50, 950, true)

        const { opt, baseStats, optStats } = await runBaselineVsIncremental(() => {
            setup(messages, structuredClone(entries), true)
            fixture.db.loreBookDepth = 8
            fixture.db.loreBookToken = 20000
            fixture.tokenize = async () => 1
        })

        expect(opt.actives).toHaveLength(50)
        expect(baseStats.passes).toBe(51)
        expect(optStats.passes).toBe(51)
        expect(baseStats.stringIncludesChecks).toBe(1629875)
        expect(optStats.stringIncludesChecks).toBe(64717)
        const reduction = 1 - optStats.stringIncludesChecks / baseStats.stringIncludesChecks
        expect(reduction).toBeGreaterThanOrEqual(0.85)
        expect(baseStats.decoratorParses).toBe(49725)
        expect(optStats.decoratorParses).toBe(1999)
    })

    it('matches baseline on forward-order chain and tight budget evictions', async () => {
        const messages = ['m0', 'm1', 'm2', 'm3', 'm4', 'm5', 'm6', 'trigger_000']
        const entries = buildChainLorebooks(50, 200, false)

        const { opt, baseStats, optStats } = await runBaselineVsIncremental(() => {
            setup(messages, structuredClone(entries), true)
            fixture.db.loreBookDepth = 8
            fixture.db.loreBookToken = 15
            fixture.tokenize = async () => 1
        })

        expect(opt.actives).toHaveLength(15)
        expect(optStats.stringIncludesChecks).toBeLessThan(baseStats.stringIncludesChecks)
        expect(optStats.decoratorParses).toBeLessThan(baseStats.decoratorParses)
    })

    it('preserves same-pass visibility, multi-key order, duplicates, and pure decorators', async () => {
        const entries: loreBook[] = [
            lore('k2', '@@priority 200\n@@match_full_word\n@@depth 2\n@@role assistant\nk3', { comment: 'step2' }),
            lore('k3, k4', '@@inject_lore start\n@@inject_prepend\nPRE', { comment: 'injector' }),
            lore('dup', 'from_first', { comment: 'dup_consumer' }),
            lore('k1', 'dup k2', { comment: 'step1_a', insertorder: 90 }),
            lore('k1', 'dup', { comment: 'step1_b', insertorder: 80 }),
            lore('never_hit', '@@no_recursive_search\nnever', { comment: 'no_rec' }),
            lore('   , , ', 'empty_key_entry', { comment: 'blank_key' }),
            lore('start', 'k1', { comment: 'start', insertorder: 100 }),
        ]

        const { opt, optStats } = await runBaselineVsIncremental(() => {
            setup(['say start'], structuredClone(entries), true)
            fixture.db.loreBookDepth = 5
            fixture.db.loreBookToken = 5000
        })

        expect(opt.actives.find(a => a.source === 'start')?.prompt).toBe('PRE k1')
        expect(opt.matchLog.find(m => m.activated === 'dup')?.source).toBe('lorebook step1_a')
        expect(optStats.incrementalSkippedEntries).toBeGreaterThan(0)
    })

    it('supports @@recursive overriding global recursiveScanning=false', async () => {
        const entries: loreBook[] = [
            lore('hop2', 'final_body', { comment: 'end_node' }),
            lore('hop1', '@@recursive\nhop2', { comment: 'mid_node' }),
            lore('seed', '@@recursive\nhop1', { comment: 'seed_node' }),
        ]
        const { opt } = await runBaselineVsIncremental(() => {
            setup(['seed'], structuredClone(entries), false)
            fixture.db.loreBookDepth = 5
            fixture.db.loreBookToken = 5000
        })
        expect(opt.actives.map(a => a.source)).toEqual(['end_node', 'mid_node', 'seed_node'])
    })

    it('keeps random, negative, compound, regex, child, force, history, and variable rules on baseline path', async () => {
        const randomValues = [0.9, 0.1, 0.9, 0.1, 0.9, 0.1]
        let randIdx = 0
        const randSpy = vi.spyOn(Math, 'random').mockImplementation(() => randomValues[randIdx++ % randomValues.length])

        try {
            const entries: loreBook[] = [
                // Probability fails on pass 1 (0.9*100 > 50) then succeeds on pass 2 (0.1*100 <= 50) against OLD chat message!
                lore('old_msg', '@@probability 50\nprob_hit', { comment: 'prob_rule' }),
                // Compound selective rule: key matches old_msg on pass 1, secondkey matches recursive on pass 2
                lore('old_msg', 'selective_hit', { comment: 'selective_rule', selective: true, secondkey: 'rec_token' }),
                // Additional keys compound rule
                lore('rec_token', '@@additional_keys old_msg\nadd_keys_hit', { comment: 'add_keys_rule' }),
                // Negative rules (exclude_keys & exclude_keys_all)
                lore('rec_token', '@@exclude_keys ban_word\nexcluded_by_rec', { comment: 'neg_rule' }),
                lore('rec_token', '@@exclude_keys_all old_msg, rec_token\nnot_all_excluded', { comment: 'neg_all_partial' }),
                // Regex rule
                lore('/REC_TOKEN/i', 'regex_hit', { comment: 'regex_rule', useRegex: true }),
                // Variable-dependent keep_activate_after_match sharing an id with later activator
                lore('never_key', '@@keep_activate_after_match\nkept_from_var', { comment: 'ka_reader', id: 'shared_ka' }),
                lore('old_msg', '@@keep_activate_after_match\nka_writer', { comment: 'ka_writer', id: 'shared_ka' }),
                // dont_activate_after_match sharing an id
                lore('rec_token', '@@dont_activate_after_match\nda_blocked', { comment: 'da_reader', id: 'shared_da' }),
                lore('old_msg', '@@dont_activate_after_match\nda_writer', { comment: 'da_writer', id: 'shared_da' }),
                // History-dependent directives
                lore('rec_token', '@@activate_only_after 2\nafter_ok', { comment: 'after_rule' }),
                lore('rec_token', '@@activate_only_every 2\nevery_ok', { comment: 'every_rule' }),
                lore('rec_token', '@@is_greeting 1\ngreeting_ok', { comment: 'greeting_rule' }),
                // Child mode rule
                lore('unmatched_parent', 'parent_body', { comment: 'parent_rule', id: 'child_pair' }),
                lore('ignored_child_key', 'child_placeholder', { comment: 'child_rule', mode: 'child', id: 'child_pair' }),
                // Force activate / deactivate & disable_ui_prompt & unknown decorator fallback
                lore('never_key', '@@activate\nforced_on', { comment: 'force_on' }),
                lore('old_msg', '@@dont_activate\nforced_off', { comment: 'force_off' }),
                lore('rec_token', '@@disable_ui_prompt system_prompt\nui_disabled', { comment: 'ui_prompt' }),
                lore('old_msg', '@@unknown_dec\n@@@probability 50\nfallback_prob', { comment: 'fallback_dec' }),
                // Recursive trigger at the end to force pass 2+
                lore('old_msg', 'rec_token ban_word', { comment: 'starter' }),
            ]

            const { opt } = await runBaselineVsIncremental(() => {
                randIdx = 0
                const chat: any = setup(['old_msg'], structuredClone(entries), true)
                chat.fmIndex = 0
                fixture.db.loreBookDepth = 5
                fixture.db.loreBookToken = 5000
            })

            const activeSources = opt.actives.map(a => a.source)
            expect(activeSources).toContain('prob_rule')
            expect(activeSources).toContain('selective_rule')
            expect(activeSources).toContain('add_keys_rule')
            expect(activeSources).not.toContain('neg_rule')
            expect(activeSources).toContain('neg_all_partial')
            expect(activeSources).toContain('regex_rule')
            expect(activeSources).toContain('ka_reader')
            expect(activeSources).not.toContain('da_reader')
            expect(activeSources).toContain('after_rule')
            expect(activeSources).toContain('every_rule')
            expect(activeSources).toContain('greeting_rule')
            expect(activeSources).toContain('parent_rule') // child copies parent's comment
            expect(activeSources).toContain('force_on')
            expect(activeSources).not.toContain('force_off')
        } finally {
            randSpy.mockRestore()
        }
    })

    it('invalidates incremental cursors and re-scans from scratch if chat messages mutate across await', async () => {
        const entries: loreBook[] = [
            lore('seed', 'hop2', { comment: 'seed_rule' }),
            lore('late_edit', 'found_after_edit', { comment: 'edit_watcher' }),
            lore('pushed_msg', 'found_after_push', { comment: 'push_watcher' }),
            lore('hop2', 'hop3', { comment: 'hop2_rule' }),
        ]

        const { opt, optStats } = await runBaselineVsIncremental(() => {
            const chat = setup(['initial_text', 'seed'], structuredClone(entries), true)
            fixture.db.loreBookDepth = 5
            fixture.db.loreBookToken = 5000
            let mutated = false
            fixture.tokenize = async (s: string) => {
                if (!mutated && s === 'hop3') {
                    mutated = true
                    chat.message[0].data = 'late_edit'
                    chat.message.push({ role: 'user', data: 'pushed_msg' })
                }
                return s.length
            }
        })

        expect(opt.actives.map(a => a.source)).toEqual(['push_watcher', 'edit_watcher', 'hop2_rule', 'seed_rule'])
        expect(optStats.chatInvalidations).toBeGreaterThanOrEqual(1)
    })

    it('detects chat push even when chat started empty', async () => {
        const entries: loreBook[] = [
            lore('always_trigger', '@@activate\nhop2', { comment: 'bootstrap' }),
            lore('arrived_later', 'caught', { comment: 'watcher' }),
            lore('hop2', 'trigger_push', { comment: 'pusher' }),
        ]

        const { opt, optStats } = await runBaselineVsIncremental(() => {
            const chat = setup([], structuredClone(entries), true)
            fixture.db.loreBookDepth = 5
            fixture.db.loreBookToken = 5000
            let pushed = false
            fixture.tokenize = async (s: string) => {
                if (!pushed && s === 'trigger_push') {
                    pushed = true
                    chat.message.push({ role: 'user', data: 'arrived_later' })
                }
                return s.length
            }
        })

        expect(opt.actives.map(a => a.source)).toEqual(['watcher', 'pusher', 'bootstrap'])
        expect(optStats.chatInvalidations).toBeGreaterThanOrEqual(1)
    })

    it('reduces full-word checks on reverse recursive chain while matching baseline', async () => {
        const chain: loreBook[] = []
        for (let i = 0; i < 10; i++) {
            const key = i === 0 ? 'wstart' : `word${i}`
            const next = i + 1 < 10 ? `prefix word${i + 1} suffix` : 'done'
            chain.push(lore(key, `@@match_full_word\n${next}`, { comment: `fw_${i}`, insertorder: 100 + i }))
        }
        const fillers = Array.from({ length: 40 }, (_, i) =>
            lore(`nope${i}`, `@@match_full_word\nbody_${i}`, { comment: `fw_filler_${i}` })
        )
        const entries = [...fillers, ...chain.reverse()]

        const { opt, baseStats, optStats } = await runBaselineVsIncremental(() => {
            setup(['say wstart now'], structuredClone(entries), true)
            fixture.db.loreBookDepth = 5
            fixture.db.loreBookToken = 5000
        })

        expect(opt.actives).toHaveLength(10)
        expect(optStats.fullWordChecks).toBeLessThan(baseStats.fullWordChecks)
    })

    it('re-evaluates @@is_greeting if fmIndex mutates across await', async () => {
        const entries: loreBook[] = [
            lore('next_hop', '@@is_greeting 2\ngreeting_2_hit', { comment: 'greet2' }),
            lore('seed', 'next_hop', { comment: 'seed_rule' }),
        ]

        const { opt } = await runBaselineVsIncremental(() => {
            const chat: any = setup(['seed'], structuredClone(entries), true)
            chat.fmIndex = 0
            fixture.db.loreBookDepth = 5
            fixture.db.loreBookToken = 5000
            fixture.tokenize = async (s: string) => {
                if (s === 'next_hop') {
                    chat.fmIndex = 1
                }
                return s.length
            }
        })

        expect(opt.actives.map(a => a.source)).toEqual(['greet2', 'seed_rule'])
    })

    it('matches baseline when @@exclude_keys_all actually excludes across recursive scan', async () => {
        const entries: loreBook[] = [
            lore('rec_token', '@@scan_depth 0\n@@exclude_keys_all rec_token, ban_word\nexcluded_all', { comment: 'neg_all_rule' }),
            lore('old_msg', 'rec_token ban_word', { comment: 'starter' }),
        ]

        const { opt } = await runBaselineVsIncremental(() => {
            setup(['old_msg'], structuredClone(entries), true)
            fixture.db.loreBookDepth = 5
            fixture.db.loreBookToken = 5000
        })

        expect(opt.actives.map(a => a.source)).toEqual(['starter'])
    })
})
