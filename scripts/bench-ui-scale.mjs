// Exercise the installed UI against a disposable database. Use --webkit for WebKit.
// RISUPOST_BENCH_SERVER=... RP_PW=... node scripts/bench-ui-scale.mjs --app <directory containing dist>
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { args, packr, RISUSAVE_MAGIC, shellInjection, shellLogin, startServer, writeDb } from './bench-lib.mjs'

const { flag, opt } = args()
const { chromium, webkit } = createRequire(import.meta.url)(process.env.RP_PW || 'playwright')
const port = Number(opt('port', 17764))
const origin = 'http://127.0.0.1:' + port
const prefix = path.join(os.tmpdir(), 'risupost-scale-')
const char = { chaId: 'scale', name: 'Scale Test', type: 'character', image: '', firstMessage: 'Welcome', desc: '',
    personality: '', scenario: '', alternateGreetings: [], tags: [], chatPage: 0, chatFolders: [], emotionImages: [],
    additionalAssets: [], globalLore: [], customscript: [], triggerscript: [], lastInteraction: 1800000000000,
    chats: [{ id: 'main', name: 'Room', note: '', localLore: [], lastDate: 1800000000000, fmIndex: -1,
        message: Array.from({ length: 25 }, (_, i) => ({ chatId: 'msg-' + i, role: i % 2 ? 'user' : 'char',
            time: 1700000000000 + i, data: 'Message ' + i })) }] }
const db = { characters: [char], botPresets: [], botPresetsId: 0, modules: [], enabledModules: [], username: 'scale tester',
    language: 'ko', didFirstSetup: true, aiModel: 'echo_model', subModel: 'echo_model', echoMessage: 'Scale reply 927',
    echoDelay: 0, plugins: [], pluginCustomStorage: {}, personas: [], zoomsize: 100, fixedChatTextarea: true }

async function run(browser, mode, scale) {
    const data = await mkdtemp(prefix)
    let server, context, page
    const label = mode + ' ' + scale + '%'
    try {
        server = await startServer({ port, data, appRoot: path.resolve(opt('app', '.')) })
        const jwt = await shellLogin(port, server.shellToken)
        await writeDb(port, jwt, Buffer.concat([RISUSAVE_MAGIC, packr().pack(db)]))
        context = await browser.newContext({ viewport: { width: 1640, height: 675 } })
        await context.addInitScript({ content: shellInjection(server.shellToken)
            + ';localStorage.setItem("risupost-ui-mode",' + JSON.stringify(mode) + ')'
            + ';localStorage.setItem("risupost-ui-scale",' + JSON.stringify(String(scale)) + ')' })
        await context.addInitScript(() => {
            window.layoutErrors = []
            window.addEventListener('error', event => {
                if (event.message?.includes('ResizeObserver')) window.layoutErrors.push(event.message)
            })
        })
        page = await context.newPage()
        page.setDefaultTimeout(12000)
        await page.route('**/*', r => r.request().url().startsWith(origin + '/') ? r.continue() : r.abort())
        page.on('pageerror', e => console.warn(label, e.message))
        await page.goto(origin)
        const input = page.locator('[data-composer] textarea.text-input-area:visible').first()
        const send = page.locator('[data-composer] .button-icon-send:visible').first()
        await page.getByText(char.name, { exact: true }).filter({ visible: true }).first().click()
        await input.waitFor()
        // The chat mounts before the initial loading overlay goes away.
        // Wait without focusing or scrolling the composer into view.
        await page.waitForFunction(() => {
            const el = document.querySelector('[data-composer] .button-icon-send')
            if (!el) return false
            const r = el.getBoundingClientRect()
            return r.bottom > innerHeight || el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
        })
        if (mode === 'new') {
            // Hidden overflow is still a scroll container during focus. Both
            // a nested control and an external popover used to displace the
            // whole shell by the height of the control (48px on desktop).
            const shifts = await page.evaluate(() => {
                const shell = document.querySelector('.nu-shell')
                const scroll = document.querySelector('.default-chat-screen')
                const before = shell.getBoundingClientRect()
                const marks = []
                for (const parent of [shell, document.body]) {
                    const probe = document.createElement('button')
                    probe.style.cssText = 'position:absolute;top:100%;height:48px'
                    parent.append(probe)
                    const saved = scroll.scrollTop
                    probe.focus()
                    probe.scrollIntoView({block:'nearest'})
                    const after = shell.getBoundingClientRect()
                    marks.push([after.top-before.top, after.bottom-before.bottom, scroll.scrollTop-saved])
                    probe.remove()
                }
                return marks
            })
            assert.deepEqual(shifts, [[0,0,0],[0,0,0]], label+' shell drift on focus')
        }
        const longDraft = ('배율 확인 ' + label + ' · 여러 줄로 입력합니다.\n보내기 버튼이 보이는지 확인합니다.\n').repeat(8)
        const cases = [[1640, 675], [865, 533], [390, 760], [390, 760, 370], [780, 382], [1280, 730],
            [320, 568], [1366, 630], [412, 915], [320, 569, 255], [780, 380, 205], [375, 740, 336]]
        for (const [index, [width, height, keyboard]] of [...cases, ...cases].entries()) {
            if (index === cases.length) await input.fill(longDraft)
            await page.setViewportSize({ width, height })
            await page.evaluate(async kb => {
                const app = document.getElementById('app')
                document.documentElement.classList.toggle('risu-ios-rest', !!kb)
                app.toggleAttribute('data-rp-keyboard', !!kb)
                app.style.setProperty('--rp-keyboard-top', '12px')
                app.style.setProperty('--rp-keyboard-height', kb + 'px')
                // Let toolbar reflow and text measurement settle after the viewport changes.
                for (let frame = 0; frame < 4; frame++) await new Promise(requestAnimationFrame)
            }, keyboard || 0)
            await input.waitFor()
            await send.waitFor()
            if (index >= cases.length && width === 320 && !keyboard) {
                // A scrollbar may push Send onto a new row. Fractional zoom
                // must settle after reflow instead of cycling between sizes.
                const states = await input.evaluate(async field => {
                    const states = []
                    for (let i = 0; i < 9; i++) {
                        await new Promise(requestAnimationFrame)
                        const { y, height } = field.getBoundingClientRect()
                        states.push([y, height, field.parentElement.clientWidth].join('/'))
                    }
                    return states
                })
                assert.equal(new Set(states.slice(-6)).size, 1, label + ' oscillating composer ' + states)
            }
            const rects = await page.evaluate(() => {
                const measure = selector => {
                    const el = [...document.querySelectorAll(selector)].find(e => e.offsetWidth)
                    const { x, y, width, height, bottom, right } = el.getBoundingClientRect()
                    const hit = document.elementFromPoint(x + width / 2, y + height / 2)
                    return { x, y, width, height, bottom, right, hit: el.contains(hit) }
                }
                return ['#app', '[data-composer] textarea.text-input-area', '[data-composer] .button-icon-send', '[data-composer]'].map(measure)
            })
            const bottom = keyboard ? keyboard + 12 : height
            if (flag('trace')) console.log(label, width, bottom, JSON.stringify(rects))
            assert.ok(Math.abs(rects[0].bottom - bottom) <= 2, label + ' viewport ' + JSON.stringify(rects))
            const composer = rects[3]
            for (const box of rects.slice(1, 3)) {
                assert.ok(box.hit && box.x >= -1 && box.y >= Math.max(0, composer.y) - 1 && box.width >= 16 && box.height >= 16
                    && box.right <= width + 1 && box.bottom <= Math.min(bottom, composer.bottom) + 1,
                    label + ' ' + width + 'px ' + JSON.stringify(rects))
            }
        }
        assert.equal(await input.inputValue(), longDraft)
        const box = await send.boundingBox()
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
        await page.getByText(db.echoMessage, { exact: true }).first().waitFor()
        assert.equal(await input.inputValue(), '')
        assert.deepEqual(await page.evaluate(() => window.layoutErrors), [])
        console.log(label, 'passed')
    } catch (e) {
        if (page) console.warn((await page.locator('body').innerText()).slice(0, 400))
        throw e
    } finally {
        await context?.close()
        await server?.stop()
        if (data.startsWith(prefix)) await rm(data, { recursive: true, force: true, maxRetries: 3 })
    }
}

async function main() {
    const browser = flag('webkit') ? await webkit.launch() : await chromium.launch({ channel: 'chrome' })
    try {
        for (const mode of ['new', 'classic']) {
            const scales = flag('all') ? Array.from({ length: 16 }, (_, i) => 150 - i * 5) : [150, 115, 75, 100]
            for (const scale of scales) await run(browser, mode, scale)
        }
    } finally {
        await browser.close()
    }
}

main().then(() => process.exit(0), e => { console.error(e); process.exit(1) })
