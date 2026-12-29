import { expect, test } from 'vitest'
import { firstRun, startSession } from './harness/session.mjs'

// A separate page is essential. A previously successful JS import would
// bypass the network and exercise only the independent WASM retry path.
test('a cold RapidCBS import survives a failed retry and recovers in the same document', async () => {
    const session = await startSession({ name: 'rapidcbs-reconnect' })
    const { page } = session
    const dialogs: string[] = []
    let offline = true
    let attempts = 0
    try {
        page.on('dialog', (dialog: any) => dialogs.push(dialog.message()))
        await page.route(/\/assets\/rapidEngine-[\w-]+\.js(?:[?#].*)?$/, (route: any) => {
            attempts++
            if (offline) return route.abort('internetdisconnected')
            return route.continue()
        })
        await firstRun(session)
        const fallback = await page.evaluate(async () => {
            const hooks = (globalThis as any).__risupostTest
            const { rapid } = await hooks.performanceModules()
            const { parser } = await hooks.golden()
            return [rapid.rapidCbsLoadFailed(), rapid.isRapidCbsReady(), parser.risuChatParser('{{calc::2*21}}')]
        })
        expect(fallback).toEqual([true, false, '42'])
        // First-run setup may navigate through multiple documents.
        const startupAttempts = attempts
        expect(startupAttempts).toBeGreaterThan(0)
        await page.evaluate(async () => {
            const { rapid } = await (globalThis as any).__risupostTest.performanceModules()
            rapid.retryRapidCbs()
        })
        await page.waitForFunction(async () => {
            const { rapid } = await (globalThis as any).__risupostTest.performanceModules()
            return rapid.rapidCbsLoadFailed()
        }, null, { timeout: 5000 })
        expect(attempts).toBe(startupAttempts + 1)
        offline = false
        await page.evaluate(() => window.dispatchEvent(new Event('online')))
        await page.waitForFunction(async () => {
            const { rapid } = await (globalThis as any).__risupostTest.performanceModules()
            return rapid.isRapidCbsReady() && !!rapid.rapidCbsStats() && !rapid.rapidCbsLoadFailed()
        }, null, { timeout: 8000 })
        expect(attempts).toBe(startupAttempts + 2)
        expect(dialogs).toEqual([])
    } finally {
        await session.close()
    }
})
