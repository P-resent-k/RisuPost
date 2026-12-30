// Uses test/golden's isolated app. See README.md for the build and environment.
import assert from 'node:assert/strict'
import path from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import { openApp, sleep } from '../../test/golden/harness/app.mjs'
import { designs } from '../../src/lib/NewUI/themes/catalog.ts'
import { newUiLayouts } from '../../src/ts/gui/newUiLayouts.ts'
import { variants, previewName, presetName, presetFile } from '../../src/lib/NewUI/themes/preset.ts'
import { loadSample } from './sample.mjs'

const write = process.argv.includes('--write')
const imports = process.argv.includes('--files')
assert(!(write && imports), 'Capture previews from the gallery build.')
// Keep a full set of captures together before copying them to a synced
// checkout. Both preview/ and panels/ are relative to the same output root.
const captureRoot = process.env.RISUPOST_THEME_CAPTURE_DIR || path.resolve(import.meta.dirname, '../../src/lib/NewUI/themes')
const preview = path.resolve(captureRoot, 'preview')
const desktop = { width: 1100, height: 720 }
const phone = { width: 390, height: 844 }
const app = await openApp('new-ui-themes', { uiMode: 'new', viewport: desktop })
const { page } = app
page.setDefaultTimeout(10000)

async function capture(file) {
    const bytes = await page.screenshot({ type: 'jpeg', quality: 89 })
    // Sync tools on Windows occasionally hold a preview open while it is replaced.
    for (let attempt = 0; ; attempt++) {
        try { return writeFileSync(file, bytes) }
        catch (error) {
            if (attempt >= 4 || !['UNKNOWN', 'EBUSY', 'EPERM'].includes(error.code)) throw error
            await sleep(150 * (attempt + 1))
        }
    }
}

async function openList() {
    await app.G(G => G.g.stores.openThemePresetList.set(true))
    await page.locator('[data-sortable-key="0"]').waitFor()
}

async function choose(id, variant) {
    await page.locator('[data-theme-gallery]').click()
    await page.locator(`[data-theme-variant="${variant}"]`).click()
    await page.locator(`[data-theme-id="${id}"]`).click()
    if (!write) await page.locator('[data-theme-preview] img').evaluate(img => img.decode())
    await page.locator('[data-theme-apply]').click()
}

async function checkMobileGallery(touch) {
    await page.setViewportSize({ width: 320, height: 640 })
    await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await openList()
    await page.locator('[data-theme-gallery]').click()
    await page.locator('[data-theme-id="discord"]').click()
    const screen = page.locator('[data-theme-preview] img')
    await screen.evaluate(img => img.decode())
    assert.equal(await screen.evaluate(img => img.naturalWidth), phone.width)
    const themed = await screen.evaluate(img => img.currentSrc)
    await page.locator('[data-theme-panel]').click()
    await screen.evaluate(img => img.decode())
    assert.notEqual(await screen.evaluate(img => img.currentSrc), themed)
    await page.locator('[data-theme-variant="standard"]').click()
    assert.equal(await page.locator('[data-theme-panel]').count(), 0)
    await screen.evaluate(img => img.decode())
    assert.notEqual(await screen.evaluate(img => img.currentSrc), themed)
    await page.locator('[data-theme-variant="themed"]').click()
    await screen.evaluate(img => img.decode())
    assert.equal(await screen.evaluate(img => img.currentSrc), themed)
    assert(await loc('[data-theme-apply]').evaluate(el => el.getBoundingClientRect().right <= window.innerWidth))
    const original = await screen.boundingBox()
    await screen.click()
    assert((await screen.boundingBox()).width > original.width)
    await page.keyboard.press('ArrowLeft')
    await page.locator(`[data-theme-preview="${designs.at(-1).id}"]`).waitFor()
    await page.keyboard.press('ArrowRight')
    await page.locator('[data-theme-preview="discord"]').waitFor()
    await page.locator('[data-theme-preview] button').first().click()
    await page.locator('[data-theme-id="discord"]').waitFor()
    assert.equal(await page.locator('[data-theme-id]').count(), designs.length)
    await page.locator('[role="dialog"] button[aria-label="Close"]').click()
    await page.locator('[data-theme-id]').first().waitFor({ state: 'hidden' })
    await page.locator('[data-theme-gallery]').locator('..').locator('[aria-label="Close"]').click()
    await touch.send('Emulation.setTouchEmulationEnabled', { enabled: false })
    await page.setViewportSize(desktop)
}

async function loadFile(i, design, variant, slot) {
    const name = presetFile(i, design.id, variant)
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: /^(가져오기|Import)$/ }).last().click()
    await (await chooser).setFiles(path.join(import.meta.dirname, 'presets', variant, name))
    await page.locator(`[data-sortable-key="${slot}"]`).click()
}

async function checkPicker() {
    await app.G(G => {
        G.g.stores.SettingsMenuIndex.set(3) // Display
        G.g.stores.settingsOpen.set(true)
    })
    const picker = loc('[data-nu-layout-picker]')
    await picker.waitFor()
    assert.equal(await picker.locator('option').count(), designs.length + 1)
    for (const key of ['channels', 'gemini', 'gpt', 'medieval', 'standard']) {
        await picker.selectOption(key)
        await page.locator('.nu-root[data-navigation="' + key + '"]').waitFor()
        assert.equal(await app.G(G => G.db().newUiNavigation), key)
    }
    await app.G(G => {
        G.g.stores.settingsOpen.set(false)
        G.g.stores.SettingsMenuIndex.set(-1)
    })
    await loc('.nu-chat-host').waitFor()
    console.log('OK display layout picker')
}

// Open a real reader from the header or the compact actions menu. Some
// layouts use a different header on phones, so test both at each preset.
async function checkStoryTrigger(id) {
    const book = loc('.nu-btn[aria-label="읽기와 이야기 도구"]:visible')
    if (await book.isVisible()) await book.click()
    else {
        await loc('[data-nu-chat-actions]:visible').click()
        await loc('[data-menu-item="story"]:visible').click()
    }
    const dialog = loc('.story-frame')
    await dialog.locator('[data-story="vn"]').waitFor()
    await dialog.locator('[data-story="reader"]').click()
    await dialog.locator('.reader .page [data-passage]').first().waitFor()
    assert(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 2), id + ' reader width')
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
}

// The action row belongs to the message in both layouts. Check that a
// theme has not covered it or hidden the illustration command in its menu.
async function checkIllustrationTrigger(id, mobile) {
    for (const at of [2, 3]) {
        const turn = loc('.nu-chat-host .risu-chat[data-chat-index="' + at + '"]')
        const colors = await turn.evaluate(el => {
            const style = cls => getComputedStyle(el.querySelector(cls)).color
            return [style('.button-icon-illustration'), style('.button-icon-edit')]
        })
        assert.equal(colors[0], colors[1], id + ' illustration color at turn ' + at)
    }
    const row = loc('.nu-chat-host .risu-chat[data-chat-index="3"]')
    const icon = row.locator('.button-icon-illustration:visible').first()
    await icon.click({ trial: true })
    assert.equal(await icon.getAttribute('aria-label'), '이 메시지에 삽화 그리기', id)
    const stories = process.argv.includes('--stories')
    if (stories) await checkStoryTrigger(id)
    if (mobile) return
    await row.locator('.chattext:visible').last().click({ button: 'right', position: { x: 8, y: 10 } })
    const entry = loc('[data-menu-item="illustration"]:visible')
    await entry.click({ trial: true })
    assert.match(await entry.innerText(), /삽화 생성/, id)
    if (stories) await loc('[data-menu-item="story-tools"]:visible').click({ trial: true })
    await page.keyboard.press('Escape')
    await entry.waitFor({ state: 'hidden' })
}

async function checkScreen(id, mobile, variant) {
    await page.setViewportSize(mobile ? phone : desktop)
    await page.locator('.nu-chat-host .risu-chat[data-chat-index="3"] .chattext').waitFor()
    await page.mouse.move(0, 0)
    await page.evaluate(async () => {
        await document.fonts.ready
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
        document.querySelector('.default-chat-screen').scrollTop = 0
    })
    await sleep(260)
    const result = await page.evaluate(() => {
        const row = document.querySelector('.risu-chat[data-chat-index="3"]')
        const targets = document.querySelectorAll([
            '.nu-root', '.nu-topbar', '.nu-nav', '.nu-nav-head', '.nu-nav-foot', '.nu-channels', '.nu-chat-host', '.default-chat-screen', '.plugin-compat-items-stretch',
            '.nu-workspace', '.nu-file-tabs', '.nu-story', '.nu-entry', '.nu-page-nav', '.nu-contacts', '.nu-entries',
            '.rp-turn', '.rp-turn-head', '.rp-turn-body', '.rp-turn-foot', '.rp-turn-tools',
        ].join(','))
        return {
            overflow: [...targets].filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 2).map(el => el.className),
            body: getComputedStyle(row.querySelector('.chattext')).display,
            edit: row.querySelector('.button-icon-edit').getBoundingClientRect().width,
            composer: document.querySelector('.text-input-area').clientWidth,
        }
    })
    assert.deepEqual(result.overflow, [], id)
    assert.equal(result.body, 'block', id)
    assert(result.edit >= 24 && result.composer > 60, id)
    if (write) {
        const file = path.join(preview, previewName(id, variant, mobile))
        await capture(file)
    }
}


// Verify the native shell separately. A color-only change should leave the
// character directory, stacked header and original composer controls intact.
async function checkStandard(id) {
    const info = await page.evaluate(() => {
        const style = selector => getComputedStyle(document.querySelector(selector))
        return [
            document.querySelector('.nu-root').dataset.navigation,
            style('.nu-nav').display, style('.nu-nav').flexDirection, style('.nu-nav > .nu-list').display,
            style('.nu-chat-topbar .nu-topbar-title').flexDirection,
            document.querySelectorAll('.nu-workspace,.nu-channels,.nu-work-bar,[data-nu-tools]').length,
            !!document.querySelector('.nu-nav > .nu-charlist'),
        ]
    })
    assert.deepEqual(info, ['standard', 'flex', 'column', 'flex', 'column', 0, true], id)
    await page.locator('.nu-chat-switch').click()
    await page.locator('.nu-inspector').waitFor()
    await page.locator('.nu-inspector .nu-tabs .nu-btn').click()
    await page.locator('.nu-inspector').waitFor({ state: 'hidden' })
}

const loc = selector => page.locator(selector).first()
const clicked = selector => loc(selector).click()
const chatIndex = () => app.G(G => G.db().characters[G.T.selectedChar()].chatPage)
const panelShot = async name => {
    if (!write) return
    const dir = path.resolve(preview, '../panels')
    mkdirSync(dir, { recursive: true })
    await page.mouse.move(0, 0)
    await sleep(280)
    await capture(path.join(dir, name + '.jpg'))
}

async function checkWorkspace(d) {
    const config = newUiLayouts[d.navigation]
    assert.equal(await loc('.nu-workspace').getAttribute('data-panel'), config.panel, d.id)
    assert.equal(await loc('.nu-work-bar').getAttribute('data-bar'), config.bar, d.id)
    await clicked('[data-nu-chat-actions]')
    await loc('[data-rp-menu]').waitFor()
    await page.keyboard.press('Escape')
    await loc('[data-rp-menu]').waitFor({ state: 'hidden' })
    await clicked('[data-nu-panel-toggle]')
    await loc('.nu-inspector .nu-tabs .nu-btn').click()
    await loc('.nu-inspector').waitFor({ state: 'hidden' })
    if (config.panel === 'tree') {
        await clicked('.nu-tree [aria-expanded="true"]')
        assert.equal(await page.locator('[data-nu-conversation]').count(), 0)
        await clicked('.nu-tree [title="서하"]')
    } else if (config.panel === 'contacts' || config.panel === 'shelf') {
        assert.equal(await page.locator('.nu-contacts > button').count(), 8)
        await clicked('[data-nu-list-switch]')
    } else if (config.panel === 'party') {
        assert.equal(await page.locator('.nu-picks button').count(), d.id === 'pixel' ? 4 : 5)
    } else if (config.panel !== 'assistant') {
        const fold = loc('.nu-index-heading [aria-expanded]')
        await fold.click()
        assert.equal(await page.locator('[data-nu-conversation]').count(), 0)
        await fold.click()
    }
    if (d.id === 'cyberpunk' || d.id === 'orbit') assert.equal(await page.locator('.nu-rail-char').count(), 8)
    assert.equal(await page.locator('[data-nu-conversation]').count(), 5, d.id)
    const entry = n => loc('[data-nu-conversation="' + n + '"] .nu-entry-open')
    await entry(1).click({ button: 'right' })
    await loc('[data-rp-menu]').waitFor()
    await page.keyboard.press('Escape')
    await loc('[data-rp-menu]').waitFor({ state: 'hidden' })
    if (config.bar === 'pages') {
        assert(await loc('[data-nu-step="-1"]').isDisabled())
        await clicked('[data-nu-step="1"]')
    } else if (config.bar === 'tabs') {
        await clicked('[data-nu-chat-tab="1"]')
    } else {
        await entry(1).click()
    }
    assert.equal(await chatIndex(), 1, d.id)
    assert.equal(await entry(1).getAttribute('aria-current'), 'true')
    if (config.bar === 'pages') await clicked('[data-nu-step="-1"]')
    else await entry(0).click()
    assert.equal(await chatIndex(), 0)
    await clicked('[data-nu-directory]')
    await loc('.nu-nav .nu-charlist').waitFor()
    await clicked('.nu-nav .nu-charlist [data-name="서하"]')
    await loc('.nu-nav .nu-charlist').waitFor({ state: 'hidden' })
    if (config.panel === 'assistant') await checkAssistant(d)
}

async function checkAssistant(d) {
    const gemini = d.id === 'gemini'
    const input = loc('.text-input-area')
    const area = await input.boundingBox()
    const button = loc('[data-nu-model-button]')
    const model = await button.boundingBox()
    const tools = await loc('[data-nu-tools]').boundingBox()
    assert(gemini ? model.y > area.y && tools.y > area.y : model.y < area.y && tools.x < area.x, d.id)
    assert.equal(await page.locator('[data-nu-attach]').count(), gemini ? 1 : 0)
    await button.click()
    const popup = loc('[data-nu-model-popup]')
    await popup.waitFor()
    const rectangle = await popup.boundingBox()
    assert(rectangle.x >= 0 && rectangle.y >= 0 && rectangle.x + rectangle.width <= desktop.width)
    assert(gemini ? rectangle.y + rectangle.height <= model.y : rectangle.y >= model.y + model.height)
    await page.keyboard.press('Escape')
    await popup.waitFor({ state: 'hidden' })
    await clicked('[data-nu-tools]')
    await page.getByRole('menuitem', { name: '빠른 답장' }).click()
    await loc('button[title="퀵 리플라이 접기/펼치기"]').waitFor()
    await clicked('[data-nu-tools]')
    await page.getByRole('menuitem', { name: '빠른 답장' }).click()
    await loc('button[title="퀵 리플라이 접기/펼치기"]').waitFor({ state: 'hidden' })
    await clicked(gemini ? '.nu-gemini-home' : '.nu-go-home')
    await loc('.nu-start').waitFor()
    await panelShot(d.id + '-home')
    await loc('.nu-start-search input').fill('서 하')
    assert.equal(await page.locator('.nu-start-picks [data-cha-id]').count(), 1)
    await loc('.nu-start-search input').press('Enter')
    await loc('.nu-chat-host').waitFor()
}

async function checkDrawer(d) {
    await clicked('[data-nu-open-nav]')
    await loc('.nu-nav-drawer .nu-workspace').waitFor()
    await panelShot(d.id + '-nav')
    const over = await page.evaluate(() => [...document.querySelectorAll(
        '.nu-nav,.nu-workspace,.nu-story,.nu-ai-nav,.nu-entries,.nu-entry,.nu-picks,.nu-nav-head,.nu-nav-foot,.nu-contacts,.nu-tree'
    )].filter(e => e.clientWidth && e.scrollWidth > e.clientWidth + 2).map(e => e.className))
    assert.deepEqual(over, [], d.id + ' drawer')
    await clicked('[data-nu-history-search]')
    await loc('.nu-history-search input').fill('불빛이닿는곳')
    assert.equal(await page.locator('[data-nu-conversation]').count(), 1)
    await clicked('[data-nu-conversation="0"] .nu-entry-open')
    await loc('.nu-nav-drawer').waitFor({ state: 'hidden' })
    if (d.id === 'gemini' || d.id === 'gpt') {
        await page.setViewportSize({ width: 320, height: 640 })
        const input = loc('.text-input-area')
        await input.fill('한 줄\n두 줄\n세 줄\n네 줄')
        await page.waitForFunction(() => document.querySelector('.text-input-area').clientHeight > 70)
        assert(await input.evaluate(el => el.scrollHeight <= el.clientHeight + 2))
        await input.fill('')
        await clicked('[data-nu-model-button]')
        await loc('[data-nu-model-popup].nu-popup-sheet').waitFor()
        await clicked('[data-nu-model-popup] .nu-popup-head button')
    }
}

// Exercise both lists against the app's real selection and chat stores.
// This runs after all gallery previews, so creating a chat cannot change them.
async function checkChannels(touch) {
    const rail = page.locator('.nu-nav-channels [data-nu-rail]')
    const channels = page.locator('.nu-channels [data-channel-index]')
    const channel = index => page.locator(`[data-channel-index="${index}"]`)
    const current = () => app.G(G => {
        const char = G.db().characters[G.T.selectedChar()]
        return [char.name, char.chatPage, char.chats[char.chatPage].name]
    })
    await rail.waitFor()
    assert.equal(await rail.locator('.nu-rail-char').count(), 8)
    assert.equal(await channels.count(), 5)
    assert.equal(await page.locator('.nu-channel-hash').count(), 1)
    assert.equal(await page.locator('[data-chat-index="-1"] [data-rp-time]').count(), 0)
    assert.equal(await page.locator('[data-chat-index="3"] [data-rp-time]').getAttribute('data-rp-time'), '20:29')
    assert.match(await page.locator('[data-rp-channel]').getAttribute('data-rp-channel'), /불빛이 닿는 곳/)

    await page.setViewportSize({ width: 1480, height: 760 })
    await page.locator('.nu-chat-switch').click()
    await page.locator('.nu-members').waitFor()
    assert.deepEqual(await page.locator('.nu-members .nu-row-title').allTextContents(), ['서하', '윤슬'])
    await panelShot('discord-members')
    await page.locator('.nu-inspector .nu-tabs .nu-btn').click()
    await page.setViewportSize(phone)
    await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await page.locator('.nu-chat-topbar > button').first().click()
    await page.locator('.nu-nav-drawer.nu-nav-channels').waitFor()
    await panelShot('discord-channels')
    await channel(2).click()
    await rail.waitFor({ state: 'hidden' })
    assert.deepEqual(await current(), ['서하', 2, '오래된 조난 신호'])
    await touch.send('Emulation.setTouchEmulationEnabled', { enabled: false })
    await page.setViewportSize(desktop)
    await channel(2).waitFor()
    const toggle = page.locator('.nu-channel-heading [aria-expanded]')
    await toggle.click()
    assert.equal(await channels.count(), 1)
    assert.equal(await channel(2).getAttribute('aria-current'), 'true')
    await toggle.click()
    await channel(0).click()
    assert.deepEqual(await current(), ['서하', 0, '불빛이 닿는 곳'])
    await channel(1).click({ button: 'right' })
    await page.locator('[data-rp-menu]').first().waitFor()
    await page.keyboard.press('Escape')
    await page.locator('[data-rp-menu]').first().waitFor({ state: 'hidden' })

    await page.locator('.nu-channel-switch').click()
    await page.locator('.nu-nav .nu-charlist').waitFor()
    await rail.locator('[data-name="해온"]').click()
    await page.locator('.nu-channels').waitFor()
    assert.equal((await current())[0], '해온')
    assert.equal(await channels.count(), 1)
    await rail.locator('[data-name="서하"]').click()
    await channel(4).waitFor()
    await page.locator('[data-nu-nav-toggle]').click()
    await page.locator('.nu-nav-rail [data-nu-nav-toggle]').click()
    await channel(0).waitFor()
    await page.locator('.nu-channel-heading .nu-btn-icon').click()
    await channel(5).waitFor()
    assert.equal(await channels.count(), 6)
    assert.equal((await current())[1], 0)
    await page.locator('.nu-channels [title="불빛이 닿는 곳"]').click()
    assert.deepEqual(await current(), ['서하', 1, '불빛이 닿는 곳'])
    console.log('OK channel sidebar, participants, drawer, chat menu and new chat')
}

try {
    if (write) mkdirSync(preview, { recursive: true })
    await app.G(loadSample)
    await page.locator('.nu-chat-host .risu-chat[data-chat-index="3"] .chattext').waitFor()
    const touch = await page.context().newCDPSession(page)
    const state = () => app.G(G => {
        const db = G.db()
        return [db.customCSS, db.colorSchemeName, db.lineHeight, db.zoomsize, db.themePresetsId, db.newUiNavigation ?? 'standard']
    })
    const initial = await state()
    if (!write && !imports) {
        await checkPicker()
        await checkMobileGallery(touch)
        assert.deepEqual(await state(), initial)
        console.log('OK mobile gallery, zoom, wraparound, cancel without applying')
    }
    assert.equal(await app.G(G => G.db().themePresets.length), 1)
    const currentApp = await loc('.nu-root[data-navigation]').count() > 0
    const total = variants.length * designs.length
    for (const variant of variants) {
        for (const [i, d] of designs.entries()) {
            const slot = variants.indexOf(variant) * designs.length + i + 1
            console.log('Checking', variant, d.id)
            await openList()
            if (imports) await loadFile(i, d, variant, slot)
            else await choose(d.id, variant)
            await page.waitForFunction(n => globalThis.__G.db().themePresetsId === n, slot)
            const applied = await app.G(G => {
                const db = G.db()
                return [db.themePresets[db.themePresetsId].name, db.colorScheme.bgcolor, db.lineHeight, db.theme]
            })
            assert.deepEqual(applied, [presetName(d, 'ko', variant), d.color.bgcolor, d.lineHeight, ''])
            await checkScreen(d.id, false, variant)
            if (currentApp) {
                if (!write) await checkIllustrationTrigger(d.id, false)
                const expected = variant === 'standard' ? 'standard' : d.navigation
                assert.equal(await app.G(G => G.db().newUiNavigation), expected)
                assert.equal(await loc('.nu-root').getAttribute('data-navigation'), expected)
                if (d.id === 'gemini') {
                    const icons = page.locator('[data-role="char"] .rp-turn-head')
                    assert.equal(await icons.first().evaluate(el => getComputedStyle(el, '::before').content), 'none')
                }
                if (variant === 'standard') await checkStandard(d.id)
                else if (d.id !== 'discord') await checkWorkspace(d)
            }
            await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
            await checkScreen(d.id, true, variant)
            if (currentApp && !write) await checkIllustrationTrigger(d.id, true)
            if (currentApp && variant === 'themed' && d.id !== 'discord') await checkDrawer(d)
            await touch.send('Emulation.setTouchEmulationEnabled', { enabled: false })
            await page.setViewportSize(desktop)
            console.log('OK', variant, d.id)
        }
    }
    const names = await app.G(G => G.db().themePresets.map(t => t.name))
    assert.equal(new Set(names).size, total + 1)
    if (!imports) {
        const themedSlot = designs.length + 1
        await openList()
        await choose(designs[0].id, 'themed')
        assert.deepEqual(await app.G(G => [G.db().themePresetsId, G.db().themePresets.length]), [themedSlot, total + 1])
        await checkChannels(touch)
        await app.G(G => G.db().customCSS += '\n/* edit */')
        await openList()
        await choose(designs[0].id, 'standard')
        assert.equal(await app.G(G => G.db().themePresetsId), 1)
        assert.equal(await app.G(G => G.db().customCSS.endsWith('/* edit */')), false)
        await openList()
        await choose(designs[0].id, 'themed')
        assert.equal(await app.G(G => G.db().themePresetsId), total + 1)
        assert(await app.G((G, n) => G.db().themePresets[n].customCSS.endsWith('/* edit */'), themedSlot))
        console.log('OK separate saves and preservation of manual changes')
    }
    await openList()
    await page.locator('[data-sortable-key="0"]').click()
    assert.deepEqual(await state(), initial)
    assert.equal(app.upstream.log.length, 0)
    assert.deepEqual(app.consoleErr.filter(e => e.startsWith('pageerror ')), [])
    console.log('Restored the initial preset.')
} finally {
    await app.close()
}
