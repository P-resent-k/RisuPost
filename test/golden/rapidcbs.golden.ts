// Exercise real lazy chunks and a real module worker in the isolated golden app.
// No test host, worker shim, external model or user data.
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { buildFixtures } from './fixtures/gen.mjs'
import { openApp } from './harness/app.mjs'

let app: any

beforeAll(async () => {
    app = await openApp('rapidcbs')
    const card = buildFixtures().find((f: any) => f.name === 'v2-no-extensions.json')!
    const imp = await app.G((G: any, a: any) => G.importCard(a.name, a.b64), {
        name: card.name, b64: card.bytes.toString('base64'),
    })
    await app.G((G: any, index: number) => G.g.characters.changeChar(index), imp.index)
})

afterAll(async () => { await app?.close() })

describe('Optional performance features in the production bundle', () => {
    test('only downloads a selected engine and can switch back in the same page', async () => {
        const result = await app.G(async (G: any) => {
            const { rapid } = await (globalThis as any).__risupostTest.performanceModules()
            const db = G.db()
            const resources = () => performance.getEntriesByType('resource')
                .filter(r => /\/rcbs2?[-.][^/]*\.wasm$/.test(r.name)).map(r => r.name)
            const before = resources()
            const modes = []
            for (const mode of ['js', 'rapid', 'rapid2', 'js']) {
                await rapid.selectRapidCbs(db, mode)
                modes.push([rapid.rapidCbsMode(db), rapid.isRapidCbsReady(), resources().length,
                    G.g.parser.risuChatParser('{{calc::20+22}}')])
            }
            return { before, modes }
        })
        expect(result.before).toEqual([])
        expect(result.modes).toEqual([
            ['js', false, 0, '42'], ['rapid', true, 1, '42'], ['rapid2', true, 2, '42'], ['js', false, 2, '42'],
        ])
    })

    test('uses a worker for a read-only display loop and invalidates the result when a variable changes', async () => {
        const result = await app.G(async (G: any) => {
            const hooks = (globalThis as any).__risupostTest
            const { rapid } = await hooks.performanceModules()
            const db = G.db()
            await rapid.selectRapidCbs(db, 'rapid2')
            const character = db.characters[hooks.selectedChar()]
            const chat = character.chats[character.chatPage]
            chat.scriptstate ??= {}
            const source = '{{#each::keep ' + JSON.stringify(Array.from({ length: 140 }, (_, i) => i)) +
                ' as n}}[{{slot::n}}:{{getvar::hp}}]{{/each}}'
            const outputs = []
            for (const hp of ['13', '13', '0']) {
                chat.scriptstate.$hp = hp
                const { data } = await G.g.scripts.processScriptFull(character, source, 'editdisplay')
                outputs.push({ match: data === Array.from({ length: 140 }, (_, i) => '[' + i + ':' + hp + ']').join(''),
                    workers: rapid.rapidCbsStats()?.workerRenders })
            }
            await rapid.selectRapidCbs(db, 'js')
            return outputs
        })
        expect(result).toEqual([{ match: true, workers: 1 }, { match: true, workers: 1 }, { match: true, workers: 2 }])
    })

    test('reconciles the active engine after an external database replacement', async () => {
        const transitions = await app.G(async (G: any) => {
            const { rapid } = await (globalThis as any).__risupostTest.performanceModules()
            const modes = []
            for (const version of [1, 2, 0]) {
                const db = { ...G.db(), useRapidCbs: version !== 0, rapidCbsVersion: version || 1 }
                G.g.database.setDatabaseLite(db)
                const mode = () => !rapid.isRapidCbsReady() ? 0 : rapid.rapidCbsStats() ? 2 : 1
                for (let n = 0; n < 200 && mode() !== version; n++) {
                    await new Promise(resolve => setTimeout(resolve, 10))
                }
                modes.push(mode())
            }
            return modes
        })
        expect(transitions).toEqual([1, 2, 0])
    })

    test('a missing language chunk falls back without a blocking dialog and recovers after reconnect', async () => {
        const dialogs: string[] = []
        const dismiss = (dialog: any) => {
            dialogs.push(dialog.message())
            void dialog.dismiss()
        }
        const pattern = /\/assets\/de-[\w-]+\.js(?:\?.*)?$/
        app.page.on('dialog', dismiss)
        await app.page.route(pattern, (route: any) => route.abort('internetdisconnected'))
        try {
            const failed = await app.G(async () => {
                const { lang } = await (globalThis as any).__risupostTest.performanceModules()
                const ok = await lang.changeLanguage('de')
                await new Promise(resolve => setTimeout(resolve, 25))
                return [ok, lang.getActiveLanguage(), lang.getFailedLanguage()]
            })
            expect(failed).toEqual([false, 'en', 'de'])
            expect(dialogs).toEqual([])
        } finally {
            await app.page.unroute(pattern)
            app.page.off('dialog', dismiss)
        }
        const restored = await app.G(async () => {
            const { lang } = await (globalThis as any).__risupostTest.performanceModules()
            window.dispatchEvent(new Event('online'))
            const ok = await lang.waitForLanguage(5000)
            const state = [ok, lang.getActiveLanguage(), lang.getFailedLanguage()]
            await lang.changeLanguage('ko')
            return state
        })
        expect(restored).toEqual([true, 'de', null])
    })

    test('loads all six real language packs and keeps the last selection after racing requests', async () => {
        const result = await app.G(async () => {
            const { lang } = await (globalThis as any).__risupostTest.performanceModules()
            const initial = lang.getActiveLanguage()
            const loaded = await Promise.all(lang.LAZY_LANGUAGES.map((code: string) => lang.getLanguagePack(code)))
            const preserved = lang.getActiveLanguage() === initial
            await Promise.all([lang.changeLanguage('ja'), lang.changeLanguage('ko')])
            const final = lang.getActiveLanguage()
            await lang.changeLanguage(initial)
            return { preserved, final, packs: loaded.filter(p => p?.language).length }
        })
        expect(result).toEqual({ preserved: true, final: 'ko', packs: 6 })
    })

    test('the real settings selector changes engines and survives a language change in place', async () => {
        await app.G((G: any) => {
            G.g.stores.SettingsMenuIndex.set(10)
            G.g.stores.settingsOpen.set(true)
        })
        const selector = app.page.locator('.rs-setting-cont select:has(option[value="rapid2"])').first()
        try {
            await selector.waitFor({ state: 'visible', timeout: 8000 })
            const initial = await selector.elementHandle()
            await selector.selectOption('rapid2')
            await app.page.waitForFunction(async () => {
                const { rapid } = await (globalThis as any).__risupostTest.performanceModules()
                return rapid.isRapidCbsReady() && !!rapid.rapidCbsStats()
            }, null, { timeout: 5000 })
            await app.G(async () => {
                const { lang } = await (globalThis as any).__risupostTest.performanceModules()
                await lang.changeLanguage('ja')
            })
            expect(await initial.evaluate((el: HTMLSelectElement) => [el.isConnected, el.value, el.getAttribute('aria-label')]))
                .toEqual([true, 'rapid2', 'CBS テンプレートエンジン'])
            await selector.selectOption('js')
            expect(await app.G((G: any) => G.db().useRapidCbs)).toBe(false)
        } finally {
            await app.G(async (G: any) => {
                const { lang, rapid } = await (globalThis as any).__risupostTest.performanceModules()
                await rapid.selectRapidCbs(G.db(), 'js')
                await lang.changeLanguage('ko')
                G.g.stores.settingsOpen.set(false)
            })
        }
    })
})
