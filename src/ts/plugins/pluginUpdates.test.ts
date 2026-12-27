import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, tick, unmount } from 'svelte'
import { writable } from 'svelte/store'
import type { RisuPlugin } from './plugins.svelte'
import { checkPluginUpdate, compareVersions } from './pluginUpdates'

const db = { plugins: [] as RisuPlugin[], allowV2Plugin: false, allowV21Plugin: false }
const safeMode = writable(false)
const generation = writable(new Map<string, { kind: string }>())
const save = vi.fn()
const reload = vi.fn(async (_plugin: RisuPlugin) => {})
const loadAll = vi.fn(async () => {})
const review = vi.fn(async () => ({ isSafe: true, errors: [] as string[] }))
const prompt = { open: false, errors: [] as string[] }
const unexpectedAlert = vi.fn()
const confirmAll = vi.fn()

vi.mock('src/lang', () => ({ language: { errors: { noData: 'invalid', pluginReloadAfterGeneration: 'later' } } }))
vi.mock('../storage/database.svelte', () => ({ getDatabase: () => db, setDatabaseLite: () => {} }))
vi.mock('../stores.svelte', () => ({ DBState: { db }, hotReloading: [], SafeModeStore: safeMode, pluginAlertModalStore: prompt }))
vi.mock('../alert', () => ({
    alertConfirm: unexpectedAlert, alertError: unexpectedAlert, notifyInfo: vi.fn(),
    alertConfirmMulti: confirmAll, notifyError: unexpectedAlert,
}))
vi.mock('../process/generationPin', () => ({}))
vi.mock('../process/generationState', () => ({ generationStates: generation }))
vi.mock('../globalApi.svelte', () => ({ requestImmediateSave: save }))
vi.mock('../storage/fileIO', () => ({}))
vi.mock('../util', () => ({ sleep: async () => { prompt.open = false } }))
vi.mock('../batchImport', () => ({}))
vi.mock('./pluginSafety', () => ({ checkCodeSafety: review }))
vi.mock('./pluginSafeClass', () => ({ SafeLocalStorage: class {}, SafeIdbFactory: {}, SafeDocument: class {} }))
vi.mock('./apiV3/v3.svelte', () => ({ reloadV3Plugin: reload, loadV3Plugins: loadAll }))
vi.mock('../native/mobileWork', () => ({ mobileShell: () => false }))
vi.mock('./pluginStorageStore', () => ({ init: async () => {} }))
vi.mock('./pluginDbProxy', () => ({ pluginCustomStorageProxy: {}, PLUGIN_CUSTOM_STORAGE_KEY: 'pluginCustomStorage' }))
vi.mock('./pluginCharacterSnapshot', () => ({}))
vi.mock('./pluginChatAccess.svelte', () => ({}))
vi.mock('./pluginRegistry', () => ({ pluginV2: {}, pluginProcess: {}, customProviderStore: {} }))
vi.mock('./profiler.svelte', () => ({}))
const { updatePlugins, updatePlugin, pluginUpdateState } = await import('./plugins.svelte')
const { default: PluginUpdateButton } = await import('src/lib/Setting/Pages/PluginUpdateButton.svelte')

const plugin = (name: string, opts: Partial<RisuPlugin> = {}): RisuPlugin => ({
    name, script: 'old', arguments: { token: 'string', count: 'int' }, realArg: { token: 'preset', count: 12 },
    customLink: [], argMeta: {}, enabled: true, version: '3.0', versionOfPlugin: '1.0',
    updateURL: 'https://example.test/' + name, ...opts,
})
const script = (name: string, version = '2.0', api = '3.0') =>
    `//@name ${name}\n//@version ${version}\n//@api ${api}\n//@arg token string\n//@arg count string\n//@update-url https://example.test/${name}\n`
const yes = async () => true
const mockFetch = (respond: (name: string, header: boolean) => Response | Promise<Response>) => {
    const fn = vi.fn(async (url: string, options: RequestInit) =>
        respond(new URL(url).pathname.slice(1), !!(options.headers as Record<string, string>).Range))
    vi.stubGlobal('fetch', fn)
    return fn
}

beforeEach(() => {
    safeMode.set(false)
    generation.set(new Map())
    db.plugins = []
    db.allowV21Plugin = false
    pluginUpdateState.report = null
    vi.clearAllMocks()
})
afterEach(() => { vi.unstubAllGlobals() })

describe('plugin settings toolbar', () => {
    it('stays disabled for local plugins without an update address', async () => {
        const component = mount(PluginUpdateButton, { target: document.body, props: {
            plugins: [plugin('local', { updateURL: '' })], ko: true,
        } })
        try {
            const button = document.querySelector('button')
            expect(button.textContent).toContain('전체 업데이트')
            expect(button.disabled).toBe(true)
            button.click()
            await tick()
            expect(confirmAll).not.toHaveBeenCalled()
        } finally { await unmount(component) }
    })

    it.each([0, -1])('shows versions, blocks double clicks and respects the confirmation result %i', async choice => {
        db.plugins = [plugin('hidden', { folderId: 'closed', displayName: '접힌 플러그인' }),
            plugin('current', { versionOfPlugin: '2.0' })]
        const fetch = mockFetch(name => new Response(script(name)))
        let answer: (choice: number) => void
        confirmAll.mockImplementationOnce(() => new Promise<number>(resolve => { answer = resolve }))
        const component = mount(PluginUpdateButton, { target: document.body, props: { plugins: db.plugins, ko: true } })
        try {
            const button = document.querySelector('button')
            expect(button.disabled).toBe(false)
            button.click()
            button.click()
            await vi.waitFor(() => expect(confirmAll).toHaveBeenCalledOnce())
            expect(confirmAll).toHaveBeenCalledWith('플러그인 1개를 업데이트할까요?', ['전체 업데이트'], '접힌 플러그인  ·  1.0 → 2.0')
            expect(button.disabled).toBe(true)
            expect(button.getAttribute('aria-busy')).toBe('true')
            expect(button.textContent).toContain('확인 대기 중')
            expect(fetch).toHaveBeenCalledTimes(2)
            expect(save).not.toHaveBeenCalled()
            answer(choice)
            await vi.waitFor(() => expect(button.disabled).toBe(false))
            expect(button.textContent).toContain('전체 업데이트')
            expect(db.plugins[0].versionOfPlugin).toBe(choice === 0 ? '2.0' : '1.0')
            expect(save).toHaveBeenCalledTimes(choice === 0 ? 1 : 0)
            expect(unexpectedAlert).not.toHaveBeenCalled()
        } finally {
            answer?.(-1)
            await unmount(component)
        }
    })
})

describe('plugin update workflow', () => {
    it('orders dotted versions, release candidates and metadata without offering a downgrade', async () => {
        expect(compareVersions('v1.10', '1.9.8')).toBe(1)
        expect(compareVersions('1.0', '1.0.0+mirror')).toBe(0)
        expect(compareVersions('1.2.3-beta.2', '1.2.3-beta.10')).toBe(-1)
        expect(compareVersions('1.2.3-rc.1', '1.2.3')).toBe(-1)
        expect(compareVersions('1.2.3', '1.2.3-beta')).toBe(1)
        db.plugins = [plugin('invalid', { versionOfPlugin: 'custom' }), plugin('stable', { versionOfPlugin: '2.0.0' }),
            plugin('legacy', { enabled: undefined, versionOfPlugin: '2.0.0-beta.2' })]
        mockFetch(name => new Response(script(name, '2.0.0-beta.3')))
        const result = await updatePlugins(db.plugins, yes)
        expect(result.updated).toEqual(['legacy'])
        expect(result.current).toBe(1)
        expect(result.failed.map(p => p.name)).toEqual(['invalid'])
        expect(db.plugins[2].enabled).toBe(false)
        expect(reload).not.toHaveBeenCalled()
    })

    it('uses the same TypeScript transpiler as file import for .ts update addresses', async () => {
        db.plugins = [plugin('source.ts', { updateURL: 'https://example.test/source.ts?rev=2' })]
        mockFetch(name => new Response(script(name) + 'const answer: number = 42;'))
        const result = await updatePlugins(db.plugins, yes)
        expect(result.updated).toEqual(['source.ts'])
        expect(db.plugins[0].script).toContain('const answer = 42;')
        expect(reload).toHaveBeenCalledOnce()
    })

    it('includes hidden and disabled entries, confirms only newer versions and saves once', async () => {
        db.plugins = [plugin('off', { enabled: false, folderId: 'closed', nodeOnlyFullStorageAccess: true }),
            plugin('on'), plugin('local', { updateURL: undefined }), plugin('current', { versionOfPlugin: '2.0' })]
        const fetch = mockFetch(name => new Response(script(name)))
        const confirm = vi.fn(yes)
        const result = await updatePlugins(db.plugins, confirm)
        expect(confirm).toHaveBeenCalledTimes(1)
        expect(fetch).toHaveBeenCalledTimes(5)
        expect(result).toMatchObject({ updated: ['off', 'on'], current: 1, failed: [], skipped: [] })
        expect(db.plugins.map(p => p.name)).toEqual(['off', 'on', 'local', 'current'])
        expect(db.plugins[0]).toMatchObject({ enabled: false, folderId: 'closed', nodeOnlyFullStorageAccess: true, versionOfPlugin: '2.0',
            realArg: { token: 'preset', count: '' } })
        expect(reload).toHaveBeenCalledTimes(1)
        expect(reload.mock.calls[0][0].name).toBe('on')
        expect(save).toHaveBeenCalledTimes(1)
        expect(loadAll).not.toHaveBeenCalled()
        expect(pluginUpdateState.progress).toBeNull()
    })

    it('leaves scripts untouched on cancel and performs no full-script downloads', async () => {
        db.plugins = [plugin('cancel')]
        const fetch = mockFetch(name => new Response(script(name)))
        expect((await updatePlugins(db.plugins, async () => false))?.cancelled).toBe(true)
        expect(fetch).toHaveBeenCalledTimes(1)
        expect(db.plugins[0].script).toBe('old')
        expect(save).not.toHaveBeenCalled()
        expect(reload).not.toHaveBeenCalled()
    })

    it('continues after a failed check, truncated download, name swap, version race or unsupported API', async () => {
        db.plugins = ['network', 'partial', 'other', 'stale', 'bad-api', 'good'].map(name => plugin(name))
        mockFetch((name, header) => {
            if (name === 'network') throw Error('offline')
            if (header) return new Response(script(name), { status: 206 })
            if (name === 'partial') return new Response(script(name), { status: 206 })
            if (name === 'other') return new Response(script('good'))
            if (name === 'stale') return new Response(script(name, '1.0'))
            if (name === 'bad-api') return new Response(script(name, '2.0', '99.0'))
            return new Response(script(name))
        })
        const result = await updatePlugins(db.plugins, yes)
        expect(result.updated).toEqual(['good'])
        expect(result.failed.map(p => p.name).sort()).toEqual(['bad-api', 'network', 'other', 'partial', 'stale'])
        expect(db.plugins.slice(0, 5).every(p => p.script === 'old')).toBe(true)
        expect(save).toHaveBeenCalledOnce()
        expect(unexpectedAlert).not.toHaveBeenCalled()
    })

    it('does not reinstall deleted entries, overwrite a concurrent edit or lose fresh settings', async () => {
        db.plugins = [plugin('delete'), plugin('edit'), plugin('move')]
        mockFetch(name => new Response(script(name)))
        const result = await updatePlugins(db.plugins, async () => {
            db.plugins.shift()
            db.plugins[0].script = 'changed'
            db.plugins[1].folderId = 'new-folder'
            db.plugins[1].realArg.token = 'fresh'
            db.plugins.reverse()
            return true
        })
        expect(result.skipped).toEqual(['delete', 'edit'])
        expect(result.updated).toEqual(['move'])
        expect(db.plugins[0]).toMatchObject({ name: 'move', folderId: 'new-folder', realArg: { token: 'fresh' } })
        expect(db.plugins[1].script).toBe('changed')
        expect(db.plugins).toHaveLength(2)
    })

    it('preserves API 2.1 safety review, including a declined review, and never runs code in safe mode', async () => {
        safeMode.set(true)
        db.allowV21Plugin = true
        db.plugins = [plugin('review'), plugin('safe')]
        review.mockResolvedValueOnce({ isSafe: false, errors: ['blocked'] })
        mockFetch(name => new Response(script(name, '2.0', name === 'review' ? '2.1' : '3.0')))
        const result = await updatePlugins(db.plugins, yes)
        expect(review).toHaveBeenCalledOnce()
        expect(result.skipped).toEqual(['review'])
        expect(result.updated).toEqual(['safe'])
        expect(reload).not.toHaveBeenCalled()
        expect(loadAll).not.toHaveBeenCalled()
    })

    it('bounds header concurrency, deduplicates shared checks and excludes a second installation', async () => {
        db.plugins = Array.from({ length: 14 }, (_, i) => plugin('concurrent' + i))
        let running = 0
        let peak = 0
        const fetch = mockFetch(async name => {
            peak = Math.max(peak, ++running)
            await new Promise(resolve => setTimeout(resolve, 1))
            running--
            return new Response(script(name))
        })
        const first = checkPluginUpdate(db.plugins[0])
        const batch = updatePlugins(db.plugins, yes)
        expect(await updatePlugins(db.plugins, yes)).toBeUndefined()
        expect((await first)?.version).toBe('2.0')
        expect((await batch).updated).toHaveLength(14)
        expect(peak).toBeLessThanOrEqual(4)
        expect(fetch).toHaveBeenCalledTimes(28)
        expect(save).toHaveBeenCalledTimes(1)
    })

    it('reports single-plugin rejection as failure and handles a changed update URL', async () => {
        db.plugins = [plugin('original')]
        mockFetch(name => new Response(script(name, name === 'changed' ? '3.0' : '2.0')))
        expect((await checkPluginUpdate(db.plugins[0]))?.version).toBe('2.0')
        db.plugins[0].updateURL = 'https://example.test/changed'
        expect((await checkPluginUpdate(db.plugins[0]))?.version).toBe('3.0')
        expect(await updatePlugin(db.plugins[0])).toBe(false)
        expect(db.plugins[0].script).toBe('old')
        expect(save).not.toHaveBeenCalled()
    })

    it('does not terminate active plugins during generation and reloads once after generation', async () => {
        db.plugins = [plugin('writing'), plugin('provider')]
        generation.set(new Map([['room', { kind: 'live' }]]))
        mockFetch(name => new Response(script(name)))
        const result = await updatePlugins(db.plugins, yes)
        expect(result.deferred).toBe(true)
        expect(save).toHaveBeenCalledOnce()
        expect(reload).not.toHaveBeenCalled()
        expect(loadAll).not.toHaveBeenCalled()
        generation.set(new Map())
        await vi.waitFor(() => expect(loadAll).toHaveBeenCalledOnce())
    })

    it('keeps activation errors distinct from install errors and continues to the next V3 plugin', async () => {
        db.plugins = [plugin('broken'), plugin('healthy')]
        reload.mockRejectedValueOnce(Error('cannot activate'))
        mockFetch(name => new Response(script(name)))
        const result = await updatePlugins(db.plugins, yes)
        expect(result.updated).toEqual(['broken', 'healthy'])
        expect(result.failed).toEqual([])
        expect(result.reloadFailed).toEqual(['broken'])
        expect(reload).toHaveBeenCalledTimes(2)
    })
})
