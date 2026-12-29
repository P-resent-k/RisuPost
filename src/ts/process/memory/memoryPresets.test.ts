import { describe, expect, it } from 'vitest'
import {
    MEMORY_PRESET_DEFAULT,
    MEMORY_PRESET_OFF,
    createMemoryPreset,
    getActiveHypaV3Preset,
    getMemoryBinding,
    getResolvedMemoryPreset,
    migrateMemoryPresets,
    normalizeExportedMemoryBindings,
    portableMemoryBinding,
    resolveMemoryPresetId,
    setChatMemoryPreset,
    syncMemoryMirror,
    type MemoryPresetDb,
    type MemoryPresetBlock,
} from './memoryPresets'
import { createHypaV3Preset } from './hypav3Preset'

function ids() {
    let n = 0
    return () => `id-${++n}`
}

function retiredBlock(mode: string): MemoryPresetBlock {
    return { source: 'localRecall', settings: { mode }, placement: 'after', budget: 768 }
}

describe('retired memory presets', () => {
    it('disables a former local default and preserves the HypaV3 part of a mixed preset', () => {
        const mixed = createMemoryPreset('Mixed', 'mixed', { memoryTokensRatio: 0.44 })
        const custom = { source: 'imported', settings: { field: 9 }, placement: 'before' as const, budget: 12 }
        mixed.blocks = [retiredBlock('hybrid'), custom]
        const inherited = { memoryPresetId: MEMORY_PRESET_DEFAULT, supaMemory: true }
        const direct = { memoryPresetId: 'mixed', supaMemory: true, hypaV3Data: { summaries: ['existing'] } }
        const db: MemoryPresetDb = {
            memoryPresets: [{ id: 'local', name: 'Local', blocks: [retiredBlock('balanced')] }, mixed],
            memoryPresetId: 'local',
            characters: [{ supaMemory: true, chats: [inherited, direct] }],
        }
        migrateMemoryPresets(db, ids())
        expect(db.memoryPresets).toEqual([{ ...mixed, blocks: [custom] }])
        expect(db.memoryPresetId).toBe(MEMORY_PRESET_OFF)
        expect(db.hypaV3).toBe(false)
        expect(db.hypaV3Presets.map(p => p.name)).toEqual(['Mixed'])
        expect(inherited).toEqual({ memoryPresetId: MEMORY_PRESET_DEFAULT, supaMemory: false })
        expect(getActiveHypaV3Preset(db, db.characters[0], inherited)).toBeNull()
        expect(getActiveHypaV3Preset(db, db.characters[0], direct).settings.memoryTokensRatio).toBe(0.44)
        expect(direct.hypaV3Data.summaries).toEqual(['existing'])
        expect(direct.supaMemory).toBe(true)
        const once = structuredClone(db)
        migrateMemoryPresets(db, ids())
        expect(db).toEqual(once)
    })

    it('disables only affected character and chat bindings without falling back to paid summaries', () => {
        const global = createMemoryPreset('Global', 'global', { alwaysToggleOn: true })
        const inherited = { memoryPresetId: MEMORY_PRESET_DEFAULT, supaMemory: true }
        const direct = { memoryPresetId: 'local', supaMemory: true, message: [{ data: 'retained' }] }
        const other = { memoryPresetId: 'global', supaMemory: true }
        const char = { memoryPresetId: 'local', supaMemory: true, chats: [inherited, other] }
        const db: MemoryPresetDb = {
            memoryPresetId: 'global',
            memoryPresets: [global, { id: 'local', name: 'Removed', blocks: [retiredBlock('deep')] }],
            characters: [char, { memoryPresetId: 'global', chats: [direct] }],
        }
        migrateMemoryPresets(db, ids())
        expect(db.memoryPresetId).toBe('global')
        expect(db.hypaV3).toBe(true)
        expect(char).toMatchObject({ memoryPresetId: MEMORY_PRESET_OFF, supaMemory: false })
        expect(inherited.supaMemory).toBe(false)
        expect(getResolvedMemoryPreset(db, char, inherited)).toBeNull()
        expect(getResolvedMemoryPreset(db, char, other)?.id).toBe('global')
        expect(direct).toEqual({ memoryPresetId: MEMORY_PRESET_OFF, supaMemory: false, message: [{ data: 'retained' }] })
        expect(getActiveHypaV3Preset(db, db.characters[1], direct)).toBeNull()
    })

    it('keeps late-loaded chat bindings off across reloads and accepts an explicit new selection', () => {
        const db: MemoryPresetDb = {
            memoryPresetId: 'global',
            memoryPresets: [createMemoryPreset('Global', 'global'), { id: 'retired', name: 'Old', blocks: [retiredBlock('economy')] }],
        }
        migrateMemoryPresets(db, ids())
        const restored = JSON.parse(JSON.stringify(db)) as MemoryPresetDb
        migrateMemoryPresets(restored, ids())
        const chat = { memoryPresetId: 'retired', supaMemory: true }
        expect(getMemoryBinding(undefined, chat, restored)).toBe(MEMORY_PRESET_OFF)
        expect(resolveMemoryPresetId(restored, undefined, chat)).toBe(MEMORY_PRESET_OFF)
        expect(resolveMemoryPresetId(restored, chat, { memoryPresetId: MEMORY_PRESET_DEFAULT })).toBe(MEMORY_PRESET_OFF)
        expect(resolveMemoryPresetId(restored, undefined, { memoryPresetId: 'deleted-by-user' })).toBe('global')
        setChatMemoryPreset(restored, undefined, chat, MEMORY_PRESET_DEFAULT)
        expect(resolveMemoryPresetId(restored, undefined, chat)).toBe('global')
        expect(chat.supaMemory).toBe(true)
    })

    it('keeps late-loaded and archived chats off when moved to a database with a paid default', () => {
        const db = { retiredMemoryPresetIds: ['retired'] }
        const destination = { memoryPresetId: 'active', memoryPresets: [createMemoryPreset('Global', 'active')] }
        const late = { memoryPresetId: 'retired', supaMemory: true, postMemory: { excluded: ['x'] } }
        const inherited = { memoryPresetId: 'default', supaMemory: true }
        const active = { memoryPresetId: 'active', supaMemory: true }
        const archived = { memoryPresetId: 'retired', supaMemory: true, chats: [late, inherited, active] }
        const portable = portableMemoryBinding(db, undefined, late)
        expect(portable).toEqual({ ...late, memoryPresetId: 'off', supaMemory: false })
        expect(resolveMemoryPresetId(destination, undefined, portable)).toBe('off')
        const migratedParent = { memoryPresetId: 'off' }
        const detached = portableMemoryBinding(db, migratedParent, { memoryPresetId: 'default', supaMemory: false })
        expect(resolveMemoryPresetId(destination, { memoryPresetId: 'active' }, detached)).toBe('off')
        expect(portableMemoryBinding(db, archived, active)).toBe(active)
        const backup = structuredClone({ ...db, characters: [archived] })
        normalizeExportedMemoryBindings(backup)
        expect(backup.characters[0]).toMatchObject({
            memoryPresetId: 'off', supaMemory: false,
            chats: [portable, { memoryPresetId: 'off', supaMemory: false }, active],
        })
        expect(late).toMatchObject({ memoryPresetId: 'retired', supaMemory: true })
    })

    it('leaves live preset IDs usable and does not create migration metadata on unaffected databases', () => {
        const db: MemoryPresetDb = { memoryPresetId: 'a', memoryPresets: [createMemoryPreset('A', 'a')] }
        migrateMemoryPresets(db, ids())
        expect(db).not.toHaveProperty('retiredMemoryPresetIds')
        db.retiredMemoryPresetIds = ['a', MEMORY_PRESET_DEFAULT, MEMORY_PRESET_OFF]
        migrateMemoryPresets(db, ids())
        expect(db).not.toHaveProperty('retiredMemoryPresetIds')
        expect(getActiveHypaV3Preset(db, undefined, { memoryPresetId: 'a' })?.name).toBe('A')
    })
})

describe('migrateMemoryPresets', () => {
    it('copies hypaV3Presets into memoryPresets and picks the active one as default', () => {
        const db: MemoryPresetDb = {
            hypaV3: true,
            hypaV3Presets: [createHypaV3Preset('A', { memoryTokensRatio: 0.5 }), createHypaV3Preset('B')],
            hypaV3PresetId: 1,
        }
        migrateMemoryPresets(db, ids())
        expect(db.memoryPresets.map(p => [p.id, p.name])).toEqual([['id-1', 'A'], ['id-2', 'B']])
        expect(db.memoryPresets[0].canon.settings.memoryTokensRatio).toBe(0.5)
        expect(db.memoryPresets.every(p => p.blocks.length === 0)).toBe(true)
        expect(db.memoryPresetId).toBe('id-2')
        expect(db.memoryPresetFolders).toEqual([])
    })

    it('defaults to off when HypaV3 was disabled', () => {
        const db: MemoryPresetDb = { hypaV3: false, hypaV3Presets: [createHypaV3Preset('Default')], hypaV3PresetId: 0 }
        migrateMemoryPresets(db, ids())
        expect(db.memoryPresetId).toBe(MEMORY_PRESET_OFF)
        expect(db.hypaV3).toBe(false)
    })

    it('does not migrate twice and repairs broken entries', () => {
        const db: MemoryPresetDb = {
            hypaV3Presets: [createHypaV3Preset('Stale')],
            memoryPresets: [
                { id: 'keep', name: 'Keep', canon: { source: 'hypaV3', budget: 1, settings: {} as any }, blocks: undefined },
                null as any,
                { id: '', name: 5 as any, blocks: [] },
            ],
            memoryPresetId: 'missing',
        }
        migrateMemoryPresets(db, ids())
        expect(db.memoryPresets.map(p => p.id)).toEqual(['keep', 'id-1'])
        expect(db.memoryPresets[0].canon.settings.memoryTokensRatio).toBe(0.2)
        expect(db.memoryPresets[0].blocks).toEqual([])
        expect(db.memoryPresets[1].name).toBe('Preset 2')
        expect(db.memoryPresetId).toBe(MEMORY_PRESET_OFF)
        // mirror derives from memoryPresets, not the stale legacy array
        expect(db.hypaV3Presets.map(p => p.name)).toEqual(['Keep'])
    })

    it('handles a database with no hypaV3 fields at all', () => {
        const db: MemoryPresetDb = {}
        migrateMemoryPresets(db, ids())
        expect(db.memoryPresets).toEqual([])
        expect(db.memoryPresetId).toBe(MEMORY_PRESET_OFF)
        expect(db.hypaV3Presets).toHaveLength(1)
        expect(db.hypaV3).toBe(false)
    })
})

describe('syncMemoryMirror', () => {
    it('mirrors only HypaV3 presets and points the legacy index at the default', () => {
        const db: MemoryPresetDb = {
            memoryPresets: [
                createMemoryPreset('A', 'a'),
                { id: 'blocks-only', name: 'Blocks', blocks: [] },
                createMemoryPreset('B', 'b'),
            ],
            memoryPresetId: 'b',
        }
        syncMemoryMirror(db)
        expect(db.hypaV3Presets.map(p => p.name)).toEqual(['A', 'B'])
        expect(db.hypaV3PresetId).toBe(1)
        expect(db.hypaV3).toBe(true)
        expect(db.memoryAlgorithmType).toBe('hypaMemoryV3')
    })

    it('mirror settings are copies, not shared references', () => {
        const db: MemoryPresetDb = { memoryPresets: [createMemoryPreset('A', 'a')], memoryPresetId: 'a' }
        syncMemoryMirror(db)
        db.memoryPresets[0].canon.settings.memoryTokensRatio = 0.9
        expect(db.hypaV3Presets[0].settings.memoryTokensRatio).toBe(0.2)
    })

    it('turns hypaV3 off when the default preset has no HypaV3 canon', () => {
        const db: MemoryPresetDb = {
            memoryPresets: [createMemoryPreset('A', 'a'), { id: 'x', name: 'X', blocks: [] }],
            memoryPresetId: 'x',
        }
        syncMemoryMirror(db)
        expect(db.hypaV3).toBe(false)
        expect(db.hypaV3PresetId).toBe(0)
        expect(db.memoryAlgorithmType).toBe('none')
    })
})

describe('resolveMemoryPresetId', () => {
    const db: MemoryPresetDb = {
        memoryPresets: [createMemoryPreset('A', 'a'), createMemoryPreset('B', 'b')],
        memoryPresetId: 'a',
    }

    it('legacy chats: supaMemory decides between inherit and off', () => {
        expect(getMemoryBinding(undefined, {})).toBe(MEMORY_PRESET_OFF)
        expect(getMemoryBinding(undefined, { supaMemory: true })).toBe(MEMORY_PRESET_DEFAULT)
        expect(getMemoryBinding({ supaMemory: true }, { supaMemory: false })).toBe(MEMORY_PRESET_OFF)
        expect(getMemoryBinding({ supaMemory: true }, {})).toBe(MEMORY_PRESET_DEFAULT)
        expect(resolveMemoryPresetId(db, undefined, {})).toBe(MEMORY_PRESET_OFF)
        expect(resolveMemoryPresetId(db, undefined, { supaMemory: true })).toBe('a')
    })

    it('chat binding wins over character and legacy flags', () => {
        expect(resolveMemoryPresetId(db, { memoryPresetId: 'a' }, { memoryPresetId: 'b', supaMemory: false })).toBe('b')
        expect(resolveMemoryPresetId(db, { memoryPresetId: 'b' }, { supaMemory: true })).toBe('b')
        expect(resolveMemoryPresetId(db, undefined, { memoryPresetId: MEMORY_PRESET_OFF, supaMemory: true })).toBe(MEMORY_PRESET_OFF)
        expect(resolveMemoryPresetId(db, undefined, { memoryPresetId: MEMORY_PRESET_DEFAULT })).toBe('a')
    })

    it("a chat on 'default' follows the character binding before the global default", () => {
        expect(getMemoryBinding({ memoryPresetId: 'b' }, { memoryPresetId: MEMORY_PRESET_DEFAULT })).toBe('b')
        expect(getMemoryBinding({ memoryPresetId: MEMORY_PRESET_OFF }, { memoryPresetId: MEMORY_PRESET_DEFAULT })).toBe(MEMORY_PRESET_OFF)
        expect(getMemoryBinding({ supaMemory: false }, { memoryPresetId: MEMORY_PRESET_DEFAULT })).toBe(MEMORY_PRESET_DEFAULT)
        expect(resolveMemoryPresetId(db, { memoryPresetId: 'b' }, { memoryPresetId: MEMORY_PRESET_DEFAULT })).toBe('b')
    })

    it('a deleted preset falls back to the global default, or off when that is off too', () => {
        expect(resolveMemoryPresetId(db, undefined, { memoryPresetId: 'gone' })).toBe('a')
        expect(resolveMemoryPresetId({ ...db, memoryPresetId: MEMORY_PRESET_OFF }, undefined, { memoryPresetId: 'gone' })).toBe(MEMORY_PRESET_OFF)
        expect(resolveMemoryPresetId({ ...db, memoryPresetId: MEMORY_PRESET_OFF }, undefined, { memoryPresetId: 'b' })).toBe('b')
    })

    it('getActiveHypaV3Preset exposes the live settings object', () => {
        const preset = getActiveHypaV3Preset(db, undefined, { memoryPresetId: 'b' })
        expect(preset.name).toBe('B')
        expect(preset.settings).toBe(db.memoryPresets[1].canon.settings)
        expect(getActiveHypaV3Preset(db, undefined, {})).toBeNull()
    })

    it('setChatMemoryPreset keeps the supaMemory mirror in step', () => {
        const chat = { supaMemory: true }
        setChatMemoryPreset(db, undefined, chat, MEMORY_PRESET_OFF)
        expect(chat).toEqual({ supaMemory: false, memoryPresetId: MEMORY_PRESET_OFF })
        setChatMemoryPreset(db, undefined, chat, 'b')
        expect(chat.supaMemory).toBe(true)
        setChatMemoryPreset({ ...db, memoryPresetId: MEMORY_PRESET_OFF }, undefined, chat, MEMORY_PRESET_DEFAULT)
        expect(chat.supaMemory).toBe(false)
    })
})
