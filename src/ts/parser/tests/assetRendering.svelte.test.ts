import { flushSync } from 'svelte'
import { writable } from 'svelte/store'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { character } from '../../storage/database.svelte'
import { DBState } from '../../stores.svelte'
import { runMemoryTrim } from '../../memoryTrim'
import { inlineImageAssets, ParseMarkdown, type simpleCharacterArgument } from '../parser.svelte'

const manifests = vi.hoisted(() => vi.fn(async () => ({})))
const refreshed = vi.hoisted(() => ({ modules: undefined as { id: string, assets: string[][] }[] | undefined }))

vi.mock('../../stores.svelte', () => {
    const db = $state({ characters: [], modules: [], assetMaxDifference: 1 })
    return { DBState: { db }, selectedCharID: writable(0), selIdState: { selId: 0 } }
})
vi.mock('../../storage/database.svelte', () => ({
    appVer: 'test', getCurrentCharacter: () => DBState.db.characters[0], getDatabase: () => DBState.db,
}))
vi.mock('../../globalApi.svelte', () => ({
    aiWatermarkingLawApplies: () => false,
    getFileSrc: async (path: string) => '/files/' + path,
    prefetchAssetManifests: () => {},
    resolvePrioritizedAssetManifestNames: manifests,
}))
vi.mock('../../process/modules', () => ({
    getModules: () => refreshed.modules ?? DBState.db.modules,
    getModuleAssets: () => (refreshed.modules ?? DBState.db.modules).flatMap(m => m.assets ?? []),
    getModuleLorebooks: () => [],
}))
vi.mock('../../process/scripts', () => ({
    processScriptFull: async (_char: unknown, data: string) => ({ data }),
}))
vi.mock('../../process/files/inlays', () => ({ getInlayInfosBatch: async () => new Map() }))

const db = DBState.db
const shown = () => db.characters[0] as character
const raw = (name: string, owner: character | simpleCharacterArgument = shown()) =>
    ParseMarkdown('{{raw::' + name + '}}', owner, 'back')

beforeEach(() => {
    refreshed.modules = undefined
    Object.assign(db, {
        legacyMediaFindings: false,
        assetMaxDifference: 1,
        hideAllImages: false,
        characters: [{
            type: 'character', chaId: 'active', additionalAssets: [['Cat', 'cat-file', 'png']],
            emotionImages: [['Cat', 'emotion-file']], customscript: [],
        }],
        modules: [],
    })
    manifests.mockReset().mockResolvedValue({})
    flushSync()
})

describe('inline assets during a display parse', () => {
    it('discards hits and misses on in-place edits, additions, removals and settings changes', async () => {
        expect(await raw('CaT')).toBe('/files/cat-file')
        expect(await raw('cut')).toBe('/files/cat-file')
        expect(await raw('birds')).toBe('')
        db.assetMaxDifference = 0
        expect(await raw('cut')).toBe('')
        db.assetMaxDifference = 1
        db.legacyMediaFindings = true
        expect(await raw('cut')).toBe('')
        db.legacyMediaFindings = false
        const list = shown().additionalAssets!
        list[0][1] = 'edited'
        list.push(['bird', 'added', 'webp'])
        flushSync()
        expect(await raw('cut')).toBe('/files/edited')
        expect(await raw('birds')).toBe('/files/added')
        list[0][0] = 'tiger'
        list.pop()
        flushSync()
        expect(await raw('cut')).toBe('')
        expect(await raw('birds')).toBe('')
        expect(await raw('tigers')).toBe('/files/edited')
    })

    it('keeps the active table across preview parses and detects mutable preview arrays', async () => {
        const preview: simpleCharacterArgument = {
            type: 'simple', chaId: 'other', additionalAssets: [['cat', 'other', 'webp']], customscript: [],
        }
        const active = inlineImageAssets(shown())
        expect(await raw('cut', preview)).toBe('/files/other')
        preview.additionalAssets![0][1] = 'new-preview'
        expect(await raw('cut', preview)).toBe('/files/new-preview')
        expect(inlineImageAssets(shown())).toBe(active)
        expect(await raw('cut')).toBe('/files/cat-file')
    })

    it.each(['active', ''])('isolates active hits and misses from another source with the same id (%s)', async id => {
        shown().chaId = id
        flushSync()
        const active = inlineImageAssets(shown())
        expect(await raw('birds')).toBe('')
        const preview: simpleCharacterArgument = {
            type: 'simple', chaId: id, customscript: [],
            additionalAssets: [['bird', 'other', 'webp']], emotionImages: [['cat', 'other-emotion']],
        }
        expect(await raw('birds', preview)).toBe('/files/other')
        expect(await raw('cat', preview)).toBe('')
        expect(await ParseMarkdown('{{emotion::cat}}', preview, 'back')).toContain('/files/other-emotion')
        preview.additionalAssets![0][1] = 'edited'
        expect(await raw('birds', preview)).toBe('/files/edited')
        expect(await raw('birds')).toBe('')
        expect(inlineImageAssets(shown())).toBe(active)
    })

    it('honors the caller’s ordered modules and original character when the displayed lists differ', () => {
        refreshed.modules = [{ id: 'global', assets: [['street', 'global-street', 'jpg']] }]
        const supplied: typeof db.modules = [{ id: 'chosen', name: 'chosen', description: '', assets: [['sky', 'private-sky', 'png']] }]
        const preview = { ...shown(), additionalAssets: [['cat', 'private-cat', 'png']] } as character
        const table = inlineImageAssets(preview, supplied)
        expect(table.exactImage('cat')).toBe('private-cat')
        expect(table.exactImage('sky')).toBe('private-sky')
        expect(table.exactImage('street')).toBeUndefined()
        expect(inlineImageAssets(shown(), []).exactImage('street')).toBeUndefined()
        expect(inlineImageAssets(shown()).exactImage('street')).toBe('global-street')
        supplied[0].assets![0][1] = 'edited-sky'
        expect(inlineImageAssets(preview, supplied).exactImage('sky')).toBe('edited-sky')
    })

    it('sees replacements, length changes and tuple edits before the next Svelte effect flush', () => {
        const owner = shown()
        const first = inlineImageAssets(owner)
        expect(first.closestImage('bird.png')).toBeNull()
        owner.additionalAssets = [['bird.png', 'bird', 'png']]
        expect(inlineImageAssets(owner).exactImage('bird.png')).toBe('bird')
        owner.additionalAssets.push(['night', 'dark', 'png'])
        expect(inlineImageAssets(owner).exactImage('night')).toBe('dark')
        owner.additionalAssets[0][1] = 'updated'
        expect(inlineImageAssets(owner).exactImage('bird.png')).toBe('updated')
        owner.additionalAssets.pop()
        expect(inlineImageAssets(owner).exactImage('night')).toBeUndefined()
        const beforeEmotions = inlineImageAssets(owner)
        owner.emotionImages = [['bird', 'new-emotion']]
        const replaced = inlineImageAssets(owner)
        expect(replaced).not.toBe(beforeEmotions)
        owner.emotionImages.push(['night', 'second'])
        const latest = inlineImageAssets(owner)
        expect(latest).not.toBe(replaced)
        flushSync()
        expect(inlineImageAssets(owner)).toBe(latest)
    })

    it.each(['reactive', 'serialized'])('avoids rescans after replacing a %s module with a reactive one under the same id', previous => {
        let reads = 0
        const makeFiles = (path: string) => {
            const files: [string, string, string][] = Array.from({ length: 200 }, (_, i) => [path + i, path, 'png'])
            for (const file of files) Object.defineProperty(file, 1, { get: () => { reads++; return path } })
            return files
        }
        shown().additionalAssets = makeFiles('char')
        const modules = $state([{ id: 'same', assets: makeFiles('first') }])
        refreshed.modules = previous === 'reactive' ? modules : [{ id: 'same', assets: makeFiles('second') }]
        flushSync()
        const initial = previous === 'reactive' ? 'first' : 'second'
        expect(inlineImageAssets(shown()).exactImage(initial + '0')).toBe(initial)
        modules[0] = { id: 'same', assets: makeFiles('second') }
        refreshed.modules = modules
        const next = inlineImageAssets(shown())
        expect(next.exactImage('second0')).toBe('second')
        const afterBuild = reads
        expect(afterBuild).toBeGreaterThan(0)
        for (let i = 0; i < 10; i++) expect(inlineImageAssets(shown())).toBe(next)
        expect(reads).toBe(afterBuild)
    })

    it('releases preview subscriptions on memory trim and keeps the current table live', () => {
        const active = inlineImageAssets(shown())
        const preview = $state({ ...shown(), additionalAssets: [['cat', 'preview', 'png']] } as character)
        const before = inlineImageAssets(preview)
        flushSync()
        runMemoryTrim()
        expect(inlineImageAssets(shown())).toBe(active)
        expect(inlineImageAssets(preview)).not.toBe(before)
        shown().additionalAssets![0][1] = 'after-trim'
        expect(inlineImageAssets(shown()).exactImage('cat')).toBe('after-trim')
    })

    it('keeps the caller’s snapshot stable across a manifest wait and a concurrent preview edit', async () => {
        const preview: simpleCharacterArgument = {
            type: 'simple', chaId: shown().chaId, customscript: [], additionalAssets: [['bird', 'first', 'jpg']],
            additionalAssetManifest: { id: 'a', version: 1, sha256: 'a', count: 1 },
        }
        let finish: () => void
        manifests.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve({}) }))
        const pending = raw('birds', preview)
        await vi.waitFor(() => expect(manifests).toHaveBeenCalledOnce())
        const other = JSON.parse(JSON.stringify(preview)) as simpleCharacterArgument
        other.additionalAssets![0][1] = 'second'
        preview.additionalAssets![0][1] = 'edited'
        expect(await raw('birds', other)).toBe('/files/second')
        expect(await raw('birds', preview)).toBe('/files/edited')
        finish()
        expect(await pending).toBe('/files/first')
    })

    it('reindexes both paths after changing ordered modules and retains exact matches ahead of near-misses', async () => {
        Object.assign(db, { modules: [{ assets: [['cut', 'module1', 'png']] }, { assets: [['cut', 'module2', 'webp']] }] })
        flushSync()
        expect(await raw('cut')).toBe('/files/module1')
        expect(inlineImageAssets(shown()).exactImage('cut')).toBe('module2')
        expect(inlineImageAssets(shown()).closestImage('cot')).toBe('module1')
        db.modules.reverse()
        flushSync()
        expect(await raw('cut')).toBe('/files/module2')
        expect(inlineImageAssets(shown()).exactImage('cut')).toBe('module1')
        expect(inlineImageAssets(shown()).closestImage('cot')).toBe('module2')
    })

    it('isolates manifest hits across requests and applies exact, then fuzzy priority', async () => {
        shown().additionalAssetManifest = { id: 'm1', count: 1, version: 1, sha256: 'test' }
        flushSync()
        manifests.mockResolvedValueOnce({ cat: { path: 'fuzzy', fuzzy: true } })
        expect(await raw('cat')).toBe('/files/cat-file')
        manifests.mockResolvedValueOnce({ cat: { path: 'exact', fuzzy: false } })
        expect(await raw('cat')).toBe('/files/exact')
        expect(await raw('cat')).toBe('/files/cat-file')
        manifests.mockResolvedValueOnce({ cut: { path: 'fuzzy', fuzzy: true } })
        expect(await raw('cut')).toBe('/files/fuzzy')
        expect(await raw('cut')).toBe('/files/cat-file')
        expect(await ParseMarkdown('{{emotion::cat}}', shown(), 'back')).toContain('/files/emotion-file')
    })

    it('observes refreshed same-id module sources even without a reactive library change', async () => {
        expect(await raw('night')).toBe('')
        refreshed.modules = [{ id: 'module', assets: [['night', 'old', 'jpg']] }]
        expect(await raw('night')).toBe('/files/old')
        refreshed.modules = [{ id: 'module', assets: [['night', 'replacement', 'jpg']] }]
        expect(inlineImageAssets(shown()).exactImage('night')).toBe('replacement')
        expect(await raw('night')).toBe('/files/replacement')
        refreshed.modules[0].assets[0][1] = 'edited-again'
        expect(await raw('night')).toBe('/files/edited-again')
        refreshed.modules = []
        expect(await raw('night')).toBe('')
    })
})
