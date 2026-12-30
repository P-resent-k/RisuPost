// Exercises RisuPost story tools in a disposable profile, with no model keys.
// Build with VITE_RISUPOST_TEST_HOOKS=1. For static mode use scripts/web/build.mjs --test.
// Use --settings [--classic] for the two settings layouts and persistence.
// RP_PW=... RISUPOST_BENCH_SERVER=... node scripts/bench-story.mjs [--phone] [--webkit] [--web]
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { args, packr, RISUSAVE_MAGIC, shellInjection, shellLogin, startServer, writeDb } from './bench-lib.mjs'

const { flag, opt } = args()
const { chromium, webkit } = createRequire(import.meta.url)(process.env.RP_PW || 'playwright')
const web = flag('web'),
    phone = flag('phone'),
    wk = flag('webkit')
const port = Number(opt('port', 17779)),
    origin = 'http://127.0.0.1:' + port
const base = web ? '/RisuPost/app/' : '/'
const label =
    (flag('classic') ? 'classic-' : '') +
    (flag('sqlite') ? 'sql-' : '') +
    (web ? 'web' : 'desktop') +
    '-' +
    (wk ? 'webkit' : 'chrome') +
    (phone ? '-phone' : '')
const prefix = path.join(os.tmpdir(), 'rp-story-')
const data = await mkdtemp(prefix)
const name = '한서윤'
const keep = '등대문에 남은 메모를 접어 주머니에 넣었다.'
const tail = '마지막 배는 오늘 밤 아홉 시에 부두를 떠난다.'
const para = (i) => '기록 ' + i + '. ' + '항구를 가득 채운 안개 사이로 등대의 불빛이 길게 사라졌다. '.repeat(5).trim()
const paragraphs = Array.from({ length: 185 }, (_, i) => para(i))
paragraphs.splice(120, 0, keep, keep)
paragraphs.push(tail)
const long = paragraphs.join('\n\n')
assert.ok(long.split(/\s+/).length > 8000)
const messages = [
    '모래사장에서 녹슨 열쇠를 주웠다.',
    '“서윤아, 저 탑에 가 봤어?”',
    '“나는 선착장에서 그를 만나기로 했어.”\n\n서윤은 회중시계를 열었다.',
    '약속을 잊지 마.',
    '“반드시 돌아올게.”',
    '지도에 그려진 바람길을 따라가자.',
    long,
    '그 메모에는 누가 서명했어?',
    '서윤은 종이를 뒤집어 보았다.\n\n“선장님이 남긴 거야.”\n\n창밖에 빗방울이 맺혔다.'
]
if (flag('auto')) {
    messages[6] = '주머니에서 부스럭 소리가 났다.'
    messages.push('그 다음에는?', '문밖은 조용했다.')
}
if (flag('matrix')) messages[0] = name + ': ' + messages[0]
const char = {
    chaId: 'seoyun',
    name,
    type: 'character',
    image: '',
    firstMessage: '바닷가의 기차역에는 아무도 없었다.',
    desc: '섬의 등대지기',
    personality: '침착함',
    scenario: '',
    alternateGreetings: [],
    tags: [],
    chatPage: 0,
    chatFolders: [],
    emotionImages: [],
    additionalAssets: [],
    globalLore: [],
    customscript: [],
    triggerscript: [],
    lastInteraction: 1800000000000,
    chats: [
        {
            id: 'pier',
            name: '해무역의 마지막 열차',
            note: '',
            localLore: [],
            lastDate: 1800000000000,
            fmIndex: -1,
            message: messages.map((body, i) => ({
                chatId: 'turn-' + i,
                role: i % 2 ? 'user' : 'char',
                time: 1700000000000 + i,
                data: body
            }))
        }
    ]
}
const db = {
    characters: [char],
    botPresets: [],
    botPresetsId: 0,
    modules: [],
    enabledModules: [],
    username: '지우',
    language: 'ko',
    didFirstSetup: true,
    aiModel: 'echo_model',
    subModel: 'echo_model',
    echoMessage: '작은 등대',
    echoDelay: 0,
    plugins: [],
    pluginCustomStorage: {},
    personas: [],
    zoomsize: 100,
    fixedChatTextarea: true
}
const errors = [],
    providerCalls = [],
    artCalls = []
const artUrl = 'https://fixture.invalid/qa/v5/generate-image'
if (flag('nai')) assert.ok(web, 'the simulated V5 endpoint is available only in disposable web mode')
const modelServer = createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
    if (req.method === 'OPTIONS') {
        res.writeHead(204).end()
        return
    }
    if (req.method !== 'POST' || req.url !== '/v1/completions') {
        res.writeHead(400).end()
        return
    }
    let body = ''
    for await (const chunk of req) body += chunk.toString()
    const input = JSON.parse(body)
    providerCalls.push(input)
    const answer = input.prompt.includes('Proofread a roleplay')
        ? {
              changes: [
                  { type: 'name', paragraph: 1, before: '한서연', after: '한서윤', reason: '등록된 표기와 달라요.' }
              ]
          }
        : {
              facts: [
                  {
                      id: 1,
                      quote: '저 탑에',
                      kind: 'place',
                      title: '바닷가의 탑',
                      summary: '탑에 가 보았는지 물었다.',
                      status: 'question'
                  }
              ]
          }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ choices: [{ text: JSON.stringify(answer) }] }))
})
let context, server, browser, page
const shot = async (key) => {
    if (process.env.RP_SHOTS)
        await page.screenshot({
            path: path.join(process.env.RP_SHOTS, label + '-' + key + '.png'),
            animations: 'disabled'
        })
}
async function boot() {
    if (flag('auto')) {
        modelServer.listen(port + 2, '127.0.0.1')
        await once(modelServer, 'listening')
    }
    if (!web) {
        server = await startServer({ port, data, appRoot: path.resolve(opt('app', '.')) })
        const jwt = await shellLogin(port, server.shellToken)
        await writeDb(port, jwt, Buffer.concat([RISUSAVE_MAGIC, packr().pack(db)]))
    }
    browser = wk ? await webkit.launch() : await chromium.launch({ channel: 'chrome' })
    context = await browser.newContext({
        viewport: phone ? { width: 390, height: 844 } : { width: 1416, height: 800 },
        locale: 'ko-KR',
        reducedMotion: 'reduce',
        hasTouch: phone,
        isMobile: phone,
        serviceWorkers: 'block'
    })
    await context.addInitScript({
        content:
            (web ? '' : shellInjection(server.shellToken)) +
            ';localStorage.setItem("risupost-ui-mode","' +
            (flag('classic') ? 'classic' : 'new') +
            '")'
    })
    page = await context.newPage()
    const mime = {
        js: 'text/javascript',
        mjs: 'text/javascript',
        json: 'application/json',
        html: 'text/html',
        css: 'text/css',
        svg: 'image/svg+xml',
        wasm: 'application/wasm',
        woff2: 'font/woff2',
        png: 'image/png'
    }
    const root = path.resolve(opt('web-dist', 'dist-web-test'))
    await page.route('**/*', async (route) => {
        const u = new URL(route.request().url())
        if (flag('auto') && u.origin === 'http://127.0.0.1:' + (port + 2)) return route.continue()
        if (flag('nai') && u.href === artUrl) {
            const req = route.request()
            const headers = {
                'Access-Control-Allow-Origin': origin,
                'Access-Control-Allow-Headers': 'Content-Type, Authorization',
                'Access-Control-Allow-Methods': 'POST, OPTIONS'
            }
            if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
            artCalls.push({ body: req.postDataJSON(), auth: req.headers().authorization })
            const { zipSync } = await import('fflate')
            return route.fulfill({
                status: 200,
                headers,
                contentType: 'application/zip',
                body: Buffer.from(zipSync({ 'image_0.png': Buffer.from(await sampleArt(), 'base64') }))
            })
        }
        if (u.origin !== origin) return route.abort()
        if (!web) return route.continue()
        const f = path.resolve(root, decodeURIComponent(u.pathname.slice(base.length)) || 'index.html')
        if (!u.pathname.startsWith(base) || !f.startsWith(root + path.sep)) return route.abort()
        try {
            return await route.fulfill({
                body: await readFile(f),
                contentType: mime[path.extname(f).slice(1)] || 'application/octet-stream'
            })
        } catch {
            return route.fulfill({ status: 404 })
        }
    })
    page.on('pageerror', (e) => {
        errors.push(e.message)
        console.log('renderer', String(e.stack || e).slice(0, 700))
    })
    page.on('console', (m) => {
        if (m.type() === 'error' && !/Failed to load resource/i.test(m.text()))
            console.log('console', m.text().slice(0, 210))
    })
    page.setDefaultTimeout(15000)
    await page.goto(origin + base, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => window.__risupostTest?.DBState?.db?.language)
    if (flag('settings') && !web) return
    if (web) {
        await page.getByTestId('web-start').waitFor()
        await page.evaluate(() => {
            window.__risupostTest.DBState.db.language = 'ko'
        })
        await page.getByText('리스에서 대화 골라 가져오기', { exact: true }).click()
        await transfer(db)
    } else {
        if (flag('undo')) {
            await openMove()
            await transfer(db)
            return
        }
        if (phone) await page.getByRole('button', { name: '이어서 대화' }).click()
        else await page.getByText(name, { exact: true }).filter({ visible: true }).first().click()
    }
    await page.locator('[data-composer] textarea.text-input-area:visible').first().waitFor()
    await page.getByText('창밖에 빗방울이 맺혔다.', { exact: false }).last().waitFor()
    await page.evaluate(() => {
        const db = window.__risupostTest.DBState.db
        db.aiModel = db.subModel = 'echo_model'
        db.echoDelay = 0
    })
    await shot('chat')
}
async function sampleArt() {
    return await page.evaluate(() => {
        const image = document.createElement('canvas')
        image.width = 480
        image.height = 720
        const p = image.getContext('2d')
        const fill = p.createLinearGradient(0, 0, 320, 720)
        fill.addColorStop(0, '#344d68')
        fill.addColorStop(1, '#efbda7')
        p.fillStyle = fill
        p.fillRect(0, 0, 480, 720)
        p.fillStyle = 'white'
        p.beginPath()
        p.arc(242, 247, 70, 0, 2 * Math.PI)
        p.fill()
        return image.toDataURL().split(',')[1]
    })
}
async function checkDraw(studio, whole) {
    await page.evaluate((NAIImgUrl) => {
        const db = window.__risupostTest.DBState.db
        Object.assign(db, {
            sdProvider: 'novelai',
            NAIApiKey: 'fixture-only',
            NAIImgUrl,
            NAIImgModel: 'nai-diffusion-5-full',
            NAII2I: true,
            NAIImgConfig: {
                ...db.NAIImgConfig,
                width: 832,
                height: 1216,
                sampler: 'k_euler_ancestral',
                steps: 24,
                scale: 5
            }
        })
    }, artUrl)
    const before = artCalls.length
    await studio.getByRole('button', { name: 'V5 그리기' }).click()
    const modal = page.locator('.source')
    if (whole) await modal.getByRole('button', { name: /한 쪽 통째로/ }).click()
    const fields = modal.getByLabel('그림 지시문')
    await visible(fields.first())
    const shots = [
        'A lighthouse keeper at the pier, holding a folded letter.',
        'Wind blows over the station clock.',
        'Rain falling on a train window.'
    ]
    if (whole) assert.equal(await fields.count(), 3)
    for (let i = 0; i < (await fields.count()); i++) await fields.nth(i).fill(shots[i])
    await shot(whole ? 'v5-page' : 'v5-panel')
    assert.equal(artCalls.length, before)
    await modal.getByRole('button', { name: whole ? /쪽 그리기 · 1장/ : /번 컷 그리기 · 1장/ }).click()
    const use = modal.getByRole('button', { name: whole ? '쪽 배치에 맞춰 자르기' : '이 컷에 사용' })
    await visible(use)
    assert.equal(artCalls.length, before + 1)
    const { body, auth } = artCalls.at(-1)
    assert.equal(auth, 'Bearer fixture-only')
    assert.equal(body.model, 'nai-diffusion-5-full')
    assert.equal(body.parameters.n_samples, 1)
    assert.equal(body.action, 'generate')
    assert.equal(body.parameters.image, undefined)
    assert.equal(body.parameters.params_version, 4)
    assert.ok(!JSON.stringify(body).includes('서윤은 종이를') && !JSON.stringify(body).includes('선장님이 남긴'))
    assert.match(body.input, /Japanese manga/)
    assert.ok(body.input.includes(shots[0]))
    if (whole) {
        assert.match(body.input, /Panel 3/)
        assert.match(body.input, /right to left/)
        assert.ok(body.input.includes(shots[2]))
    }
    await use.click()
    await visible(studio.getByRole('button', { name: '이 컷에서 그림 빼기' }))
    console.log(whole ? 'V5 page composition and consent verified' : 'V5 panel prompt and consent verified')
}
async function transfer(input) {
    if (flag('partial')) {
        input = structuredClone(input)
        const sibling = structuredClone(input.characters[0].chats[0])
        sibling.id = 'different-chat'
        sibling.name = '나중에 지울 대화'
        sibling.message = [{ chatId: 'different-msg', role: 'char', data: '이 대화는 그대로 둡니다.' }]
        input.characters[0].chats.push(sibling)
    }
    const area = page.getByTestId('transfer-page')
    await area.waitFor()
    if (flag('sqlite')) {
        const { DatabaseSync } = await import('node:sqlite')
        const folder = path.join(data, 'pocket-source')
        await mkdir(folder, { recursive: true })
        const file = path.join(folder, 'risuai.db')
        const sql = new DatabaseSync(file)
        try {
            sql.exec('PRAGMA journal_mode=WAL; CREATE TABLE kv(key TEXT PRIMARY KEY, value BLOB)')
            const save = sql.prepare('INSERT INTO kv VALUES(?,?)')
            const asset = 'assets/profile.png'
            const png = await sampleArt()
            const data = structuredClone(input)
            data.characters[0].image = asset
            save.run('database/database.bin', Buffer.concat([RISUSAVE_MAGIC, packr().pack(data)]))
            save.run(asset, Buffer.from(png, 'base64'))
            save.run('assets/unused.png', Buffer.alloc(1024 * 1024))
        } finally {
            sql.close()
        }
        const original = await readFile(file)
        await area.locator('..').locator('input[webkitdirectory]').first().setInputFiles(folder)
        await area
            .getByText(/PocketRisu/)
            .first()
            .waitFor()
        assert.deepEqual(await readFile(file), original)
    } else
        await area
            .locator('..')
            .locator('input[type=file]:not([webkitdirectory])')
            .first()
            .setInputFiles({
                name: 'source.json',
                mimeType: 'application/json',
                buffer: Buffer.from(JSON.stringify(input))
            })
    await area.getByRole('button', { name: '전체 선택', exact: true }).click()
    await shot('scope')
    await area.getByRole('button', { name: '선택 확인' }).click()
    await area.getByRole('button', { name: '선택한 항목 가져오기' }).click()
    await area.getByRole('button', { name: '마지막 대화 열기' }).waitFor()
    await shot('imported')
    if (flag('sqlite')) {
        const path = await page.evaluate(() => window.__risupostTest.DBState.db.characters.at(-1).image)
        assert.match(path, /^assets\/[a-f0-9]{64}\.png$/)
        console.log('Read-only SQLite and profile image verified')
    }
    await area.getByRole('button', { name: '마지막 대화 열기' }).click()
}
async function verifySettings() {
    const ui = page.locator('.rs-setting-cont[data-settings-layout]')
    const change = ui.locator('[data-settings-layout-switch]')
    const previous = ui.locator('.previous-directory')
    const more = previous.locator('button[aria-expanded]')
    const story = ui.locator('.story-ui.options')
    const key = 'risupost.settings.layout'
    const layout = () => page.evaluate((k) => localStorage.getItem(k), key)
    const open = async (index = -1) => {
        await page.evaluate(async (i) => {
            const { stores } = await window.__risupostTest.golden()
            stores.SettingsMenuIndex.set(i)
            stores.settingsOpen.set(true)
        }, index)
    }
    const testButton = async (label) => {
        await visible(change)
        assert.equal((await change.innerText()).replace(/\s+/g, ' ').trim(), label)
        assert.ok(await change.evaluate((b) => b.clientWidth >= b.scrollWidth && b.clientHeight >= b.scrollHeight))
    }
    const fromNew = '예전 레이아웃으로 돌아가기'
    const fromOld = '새 설정 레이아웃으로 전환'
    await open()
    await visible(ui.locator('.directory'))
    await testButton(fromNew)
    if (!phone) await visible(ui.locator('.overview'))
    await shot('directory')
    await change.click()
    await visible(previous)
    await testButton(fromOld)
    assert.equal(await layout(), 'previous')
    if (!phone) await visible(previous.locator('button[aria-current=page]'))
    assert.equal(await more.getAttribute('aria-expanded'), 'false')
    await shot('previous')
    await more.click()
    assert.equal(await more.getAttribute('aria-expanded'), 'true')
    await previous.getByText('읽기와 이야기 도구', { exact: true }).click()
    await visible(story)
    if (!phone) {
        const stage = story.locator('select').first()
        await stage.selectOption('4')
        const original = await stage.elementHandle()
        await change.click()
        await visible(ui.locator('.crumb'))
        assert.equal(await stage.inputValue(), '4')
        assert.ok(await original.evaluate((e) => e.isConnected))
        await ui.locator('.crumb .pin').click()
        await change.click()
        assert.ok(await original.evaluate((e) => e.isConnected))
        await visible(previous)
    } else {
        await open()
        await visible(previous)
    }
    await previous.getByText('원클릭 이사', { exact: true }).click()
    await visible(page.getByTestId('transfer-page'))
    if (phone) await open()
    await previous.locator('button').first().click()
    const search = page.locator('input[placeholder*="설정 검색"]:visible').last()
    await search.fill('문단')
    await page.keyboard.press('Escape')
    await search.waitFor({ state: 'hidden' })
    await page.evaluate(() => window.__risupostTest.flushSaves())
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => window.__risupostTest?.DBState?.db?.language === 'ko')
    await open()
    await visible(previous)
    await testButton(fromOld)
    assert.equal(await more.getAttribute('aria-expanded'), 'true')
    await more.click()
    assert.equal(await more.getAttribute('aria-expanded'), 'false')
    await open(6)
    if (phone) await open()
    else await visible(previous.locator('button[aria-current=page]'))
    if (!phone) assert.equal(await more.getAttribute('aria-expanded'), 'true')
    await change.click()
    await visible(ui.locator('.directory'))
    await testButton(fromNew)
    assert.equal(await layout(), 'organized')
    assert.equal(
        await page.evaluate(() => localStorage.getItem('risupost-ui-mode')),
        flag('classic') ? 'classic' : 'new'
    )
    if (!phone) {
        await open(28)
        await visible(story)
        assert.equal(await ui.locator('.crumb .pin').getAttribute('aria-pressed'), 'true')
        assert.equal(await story.locator('select').first().inputValue(), '4')
    }
    console.log(
        'Verified settings switch, search, transfer, mode persistence, and active page',
        flag('classic') ? 'classic' : 'new'
    )
}
async function openMove() {
    await page.locator('button[aria-label="설정"]:visible').first().click()
    await page.locator('.directory').getByText('원클릭 이사', { exact: true }).last().click()
    await visible(page.getByTestId('transfer-page'))
}
async function checkUndo() {
    const count = web ? 1 : 2,
        partial = flag('partial'),
        remaining = partial ? count : count - 1
    await page.waitForFunction((count) => window.__risupostTest.DBState.db.characters.length === count, count)
    const original = await page.evaluate(() =>
        JSON.parse(JSON.stringify(window.__risupostTest.DBState.db.characters.at(-1)))
    )
    if (partial) {
        assert.equal(original.chats.length, 2)
        await paragraph()
        await visible(page.getByText('문단을 수정했어요.', { exact: true }))
    }
    assert.ok(await page.evaluate(() => window.__risupostTest.flushSaves()), 'save before reopening')
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForFunction((count) => window.__risupostTest?.DBState?.db?.characters?.length === count, count)
    await page.evaluate(() => (window.__risupostTest.DBState.db.language = 'ko'))
    await openMove()
    const area = page.getByTestId('transfer-page')
    await area.locator('details summary').first().click()
    await area.getByText('이번 이사 되돌리기').first().click()
    if (partial) await visible(page.getByText(/유지할 항목/))
    await shot('undo-preview')
    await page
        .getByRole('button', { name: /^(예|네|확인|Yes)$/ })
        .last()
        .click()
    try {
        await visible(
            area.getByText(
                partial ? '수정한 내용과 연결된 항목은 남기고 되돌렸어요.' : '이번에 추가한 항목을 되돌렸어요.'
            )
        )
    } catch (e) {
        const now = await page.evaluate(() =>
            JSON.parse(JSON.stringify(window.__risupostTest.DBState.db.characters.at(-1)))
        )
        if (now?.chaId === original.chaId) {
            const diff = (a, b) =>
                [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
                    (k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])
                )
            console.log('Changed fields', diff(original, now), diff(original.chats[0], now.chats[0]))
        }
        throw e
    }
    assert.equal(await page.evaluate(() => window.__risupostTest.DBState.db.characters.length), remaining)
    assert.ok(await page.evaluate(() => window.__risupostTest.flushSaves()), 'save before reopening')
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => window.__risupostTest?.DBState?.db?.language)
    await page.waitForFunction((count) => window.__risupostTest.DBState.db.characters.length === count, remaining)
    if (!web) assert.equal(await page.evaluate(() => window.__risupostTest.DBState.db.characters[0].chaId), 'seoyun')
    if (partial) {
        // At startup a saved chat can be a lazy placeholder. Open it through
        // the character list, just as a user would, before inspecting the text.
        if (!(await page.locator('[data-composer] textarea.text-input-area:visible').count())) {
            await page
                .locator('[data-cha-id="' + original.chaId + '"]:visible')
                .first()
                .click()
        }
        await visible(page.getByText('창밖에 빗방울이 맺혔다.', { exact: false }).last())
        const data = await page.evaluate(() =>
            window.__risupostTest.DBState.db.characters.at(-1).chats.map((c) => [c.name, c.message[6]?.data])
        )
        assert.deepEqual(
            data.map((c) => c[0]),
            [original.chats[0].name]
        )
        assert.ok(
            data[0][1] === long.replace(para(89), '교체한 문단 하나.'),
            'the edited paragraph must survive rollback and restart'
        )
    }
    console.log(partial ? 'Partial rollback keeps edited room and its owner' : 'Verified durable selective rollback')
}
const hub = async (mode) => {
    await page.locator('[title="읽기와 이야기 도구"]:visible').first().click()
    await page.locator('[data-story=reader]').waitFor()
    if (mode) await page.locator('[data-story=' + mode + ']').click()
}
const close = async () => {
    await page.keyboard.press('Escape')
    await page.locator('.story-frame').waitFor({ state: 'detached' })
}
const visible = async (locator) => locator.first().waitFor({ state: 'visible' })
async function beginParagraph() {
    const line = page.getByText(para(89), { exact: true }).first()
    await line.scrollIntoViewIfNeeded()
    if (phone) await line.tap()
    else await line.hover()
    await page.locator('.rp-pencil').click()
    const area = page.locator('.rp-line-edit textarea')
    assert.equal(await area.inputValue(), para(89))
    return area
}
async function paragraph() {
    const area = await beginParagraph()
    await area.fill('교체한 문단 하나.')
    await shot('paragraph')
    await page.locator('.rp-line-edit .st-primary').click()
    await page.getByText('교체한 문단 하나.', { exact: true }).first().waitFor()
    const changed = await page.evaluate(
        () => window.__risupostTest.DBState.db.characters.at(-1).chats[0].message[6].data
    )
    assert.equal(changed, long.replace(para(89), '교체한 문단 하나.'))
    console.log('8k words, exact range verified')
}
async function reopenLatest() {
    await page.waitForFunction(() => window.__risupostTest?.DBState.db.characters.length > 0)
    const open = page.getByRole('button', { name: '이어서 대화' })
    await visible(open.or(page.locator('[data-composer]')))
    if (await open.isVisible()) await open.click()
    return beginParagraph()
}
async function verifyRecovery() {
    assert.ok(!web, 'simulate an interrupted server write in the disposable local server')
    const match = '**/api/chat-content/**'
    assert.ok(await page.evaluate(() => window.__risupostTest.flushSaves()))
    const initial = await beginParagraph()
    await initial.fill('저장 전에 새로고침')
    await page.reload({ waitUntil: 'domcontentloaded' })
    let area = await reopenLatest()
    await visible(page.getByText('아직 저장 안 됨', { exact: true }))
    assert.equal(
        await page.evaluate(() => window.__risupostTest.DBState.db.characters[0].chats[0].message[6].data),
        long
    )
    await area.fill('다른 문장')
    await page.locator('.rp-line-edit .st-primary').click()
    await visible(page.getByRole('button', { name: '임시본 교체하고 저장' }))
    await page.keyboard.press('Escape')
    await area.fill(para(89))
    await page.getByRole('button', { name: '임시본 이어 쓰기' }).click()
    assert.equal(await area.inputValue(), '저장 전에 새로고침')
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: '버리기', exact: true }).click()
    await page.waitForFunction(() => !sessionStorage.getItem('risupost.paragraph-drafts.2'))
    await page.locator('.rp-line-edit').waitFor({ state: 'detached' })
    console.log('Unsaved paragraph reload, replacement prompt, restore and discard verified')
    let release
    const blocked = new Promise((resolve) => {
        release = resolve
    })
    const pending = page.waitForRequest((req) => req.url().includes('/api/chat-content/') && req.method() !== 'GET')
    // Delay the upload past navigation. The server never receives the edit.
    await page.route(match, async (route) => {
        if (route.request().method() === 'GET') return route.continue()
        await blocked
        await route.abort().catch(() => {})
    })
    try {
        await Promise.all([pending, paragraph()])
        await page.reload({ waitUntil: 'commit' })
    } finally {
        release()
        await page.unroute(match)
    }
    await reopenLatest()
    await visible(page.getByText('저장 미확인', { exact: true }))
    await page.getByRole('button', { name: '임시본 이어 쓰기' }).click()
    assert.equal(await page.locator('.rp-line-edit textarea').inputValue(), '교체한 문단 하나.')
    await page.locator('.rp-line-edit .st-primary').click()
    await visible(page.getByText('교체한 문단 하나.', { exact: true }))
    assert.ok(await page.evaluate(() => window.__risupostTest.flushSaves()))
    await page.waitForFunction(() => !sessionStorage.getItem('risupost.paragraph-drafts.2'))
    assert.equal(
        await page.evaluate(() => window.__risupostTest.DBState.db.characters[0].chats[0].message[6].data),
        long.replace(para(89), '교체한 문단 하나.')
    )
    console.log('Interrupted write, recovered paragraph, durable save and cleanup verified')
}

async function example(output) {
    await page.evaluate((data) => (window.__risupostTest.DBState.db.echoMessage = JSON.stringify(data)), output)
}
async function records() {
    const frame = page.locator('.story-frame')
    await frame.getByText('직접 등록', { exact: true }).click()
    const form = frame.locator('form')
    await form.getByLabel('문서 이름').fill('선장의 편지')
    await form.getByLabel('분류').selectOption('event')
    await form.getByLabel('요점').fill('서윤이 메모를 확인했다.')
    await form.getByLabel('누가', { exact: true }).fill(name)
    await form.getByLabel('무엇을').fill('편지를 받음')
    await form.getByLabel('누구에게').fill('선장')
    await form.locator('input[type=search]').fill('선장님이')
    await form.getByText('이 기록 저장').click()
    await visible(frame.locator('.doc'))
    await frame.getByText('관계도', { exact: true }).click()
    await frame.locator('.node').nth(1).waitFor()
    await shot('graph')
    await frame.getByText('사건 연표', { exact: true }).click()
    await visible(frame.locator('.event'))
    await shot('timeline')
    await frame.getByLabel('기준 시점').selectOption('5')
    assert.equal(await frame.locator('.event').count(), 0)
    assert.ok(!(await frame.innerText()).includes('선장의 편지'))
    await frame.getByLabel('기준 시점').selectOption('8')
    await visible(frame.locator('.event'))
}
async function automatic() {
    const original = '한서연은 쪽지를 내려놓았다.',
        fixed = '한서윤은 쪽지를 내려놓았다.'
    await page.evaluate(
        ({ original, port }) =>
            Object.assign(window.__risupostTest.DBState.db, {
                echoMessage: original,
                subModel: 'ooba',
                textgenWebUIBlockingURL: 'http://127.0.0.1:' + (port + 2),
                instructChatTemplate: 'jinja',
                JinjaTemplate: '{% for message in messages %}{{ message.content }}{% endfor %}',
                reverseProxyOobaArgs: {},
                playMessage: false
            }) && true,
        { original, port }
    )
    const frame = page.locator('.story-frame')
    const button = (name, l = frame) => l.getByRole('button', { name, exact: true })
    await hub('repair')
    await button('자동 검사와 기준').click()
    await frame.getByLabel('자동 검사는 오류 후보가 있는 문단만').check()
    await button('표기 추가').click()
    await frame.getByLabel('틀린 표기').fill('한서연')
    await frame.getByLabel('사용할 표기').fill('한서윤')
    await frame.getByLabel('자동 허용', { exact: true }).check()
    const auto = frame.locator('.auto')
    await button('설정', auto).click()
    await button('자동 교정', auto).click()
    await auto.getByLabel('위키와 교정 합계 한도').selectOption('2')
    await button('이 기기에서 이 채팅만 허용', auto).click()
    await visible(auto.getByText('자동 교정', { exact: true }))
    await shot('authorized')
    await close()
    assert.equal(providerCalls.length, 0)
    await hub('brief')
    await frame.locator('input[type=number]').fill('1')
    await button('여기까지 읽음').click()
    await close()
    await hub('wiki')
    await button('정리').click()
    await button('설정', auto).click()
    await button('이 기기에서 이 채팅만 허용', auto).click()
    await visible(auto.getByText('켜짐', { exact: true }))
    await close()
    assert.equal(providerCalls.length, 0)
    await hub('vn')
    await page.locator('.novel .vn-scene').waitFor()
    await page.locator('.vn-tools [aria-label="더 보기"]').click()
    await button('처음부터').click()
    for (let i = 0; i < 25; i++) {
        if ((await frame.locator('.vn-next').innerText()) === '답장') break
        await frame.locator('.vn-next').click()
    }
    await frame.locator('.vn-next').click()
    const deadline = Date.now() + 4500
    while (!providerCalls.length && Date.now() < deadline) await page.waitForTimeout(50)
    assert.equal(providerCalls.length, 1)
    const wiki = providerCalls[0].prompt
    assert.ok(
        wiki.includes('Create a factual story index') && wiki.includes('저 탑에') && wiki.includes('빗방울이 맺혔다.')
    )
    assert.ok(!wiki.includes('모래사장') && !wiki.includes('그 다음에는') && !wiki.includes('문밖은'))
    console.log('Only 8 new confirmed turns sent to the wiki')
    await frame.getByLabel('답장', { exact: true }).fill('서윤은 어디에 있지?')
    await shot('reply')
    await button('보내기').click()
    await page.waitForFunction(() => window.__risupostTest.DBState.db.characters[0].chats[0].message.length === 13)
    await visible(frame.locator('.vn-speech p').getByText(fixed, { exact: false }))
    assert.equal(providerCalls.filter((c) => c.prompt.includes('Proofread a roleplay')).length, 1)
    const sent = providerCalls.find((c) => c.prompt.includes('Proofread a roleplay')).prompt
    assert.ok(sent.includes(original) && !sent.includes('모래사장') && !sent.includes('서윤은 어디에 있지'))
    console.log('VN sent a reply, approved name fixed once')
    await close()
    await hub('repair')
    await button('자동 교정 전으로 복원').click()
    await button('복원').click()
    const message = await page.evaluate(
        () => window.__risupostTest.DBState.db.characters[0].chats[0].message.at(-1).data
    )
    assert.equal(message, original)
    await close()
    console.log('Original restored')
    await hub('wiki')
    await visible(frame.getByText('바닷가의 탑', { exact: true }).first())
    assert.equal(providerCalls.length, 2)
    await close()
    const clean = '저녁 햇빛이 모래 위에 떨어졌다.'
    await page.evaluate((text) => {
        window.__risupostTest.DBState.db.echoMessage = text
    }, clean)
    await hub('vn')
    for (let i = 0; i < 24; i++) {
        if ((await frame.locator('.vn-next').innerText()) === '답장') break
        await frame.locator('.vn-next').click()
    }
    await frame.locator('.vn-next').click()
    await frame.getByLabel('답장', { exact: true }).fill('그 다음은?')
    await button('보내기').click()
    await visible(frame.locator('.vn-speech p').getByText(clean, { exact: false }))
    await close()
    await visible(page.getByText(/기기에서만 확인했어요/))
    assert.equal(providerCalls.length, 2)
    console.log('No candidates, zero submodel requests')
    const usage = await page.evaluate(() =>
        JSON.parse(JSON.stringify(window.__risupostTest.DBState.db.characters[0].chats[0].storyUsage))
    )
    assert.equal(usage.seen.length, 2)
    assert.ok(usage.seen.every((k) => /^(wiki|repair)\/[a-f0-9]{16}$/.test(k)))
    await page.evaluate((s) => {
        window.__risupostTest.DBState.db.echoMessage = s
    }, original)
    await hub('vn')
    for (let i = 0; i < 24; i++) {
        if ((await frame.locator('.vn-next').innerText()) === '답장') break
        await frame.locator('.vn-next').click()
    }
    await frame.locator('.vn-next').click()
    await frame.getByLabel('답장', { exact: true }).fill('계속하자.')
    await button('보내기').click()
    await visible(frame.locator('.vn-speech p').getByText(original, { exact: false }))
    await close()
    await visible(page.getByText(/오늘의 자동 요청 한도/))
    assert.equal(providerCalls.length, 2)
    console.log('Combined cap and synced event identifiers verified')
}
async function matrix() {
    const frame = page.locator('.story-frame')
    const btn = (name) => frame.getByRole('button', { name, exact: true })
    await hub('reader')
    await visible(page.locator('.reader .page [data-passage]'))
    await btn('읽기 모양').click()
    await frame.locator('.pick').nth(1).click()
    await btn('글자 크기 +').click()
    await frame.getByLabel('모양 이름').fill('퇴근길')
    await btn('새 모양으로 저장').click()
    await btn('모양 관리 퇴근길').click()
    await btn('복제').click()
    await btn('모양 관리 퇴근길 2').click()
    await frame.getByLabel('새 이름').fill('잠들기 전')
    await btn('이름 변경').click()
    await btn('잠들기 전').click()
    await frame.getByText('글과 삽화', { exact: true }).click()
    await frame.getByLabel('세로쓰기').check()
    await frame.getByLabel('첫 줄 들여쓰기').selectOption('0.5')
    await btn('모양 관리 잠들기 전').click()
    await btn('지금 모양으로 변경').click()
    await page.keyboard.press('Escape')
    await visible(frame.locator('.vertical .page .prose-line'))
    await page.waitForTimeout(120)
    await frame.locator('.surface[aria-busy=false]').waitFor()
    assert.equal(
        await frame
            .locator('.page .prose-line')
            .first()
            .evaluate((e) => getComputedStyle(e).writingMode),
        'vertical-rl'
    )
    assert.equal(
        await frame
            .locator('.page .prose-line')
            .first()
            .evaluate((e) => getComputedStyle(e).textIndent),
        '11px'
    )
    await shot('vertical')
    await btn('다음').click()
    await btn('이전 쪽').click()
    await btn('읽기 모양').click()
    await frame.locator('.pick').first().click()
    await page.keyboard.press('Escape')
    await visible(frame.locator('.reader:not(.vertical) .page'))
    await close()
    await hub('reader')
    await btn('읽기 모양').click()
    await btn('잠들기 전').click()
    await page.keyboard.press('Escape')
    await visible(frame.locator('.vertical .page'))
    console.log('book custom presets and vertical pages')
    await close()
    await hub('vn')
    await frame.locator('.vn-tools [aria-label="더 보기"]').click()
    await btn('처음부터').click()
    const errors = []
    for (const [width, height] of [
        [1280, 720],
        [320, 568],
        [844, 390],
        [390, 844]
    ]) {
        await page.setViewportSize({ width, height })
        for (let i = 0; i < 10; i++) {
            await frame.locator('.vn-nav [aria-label="모양"]').click()
            await frame.locator('.vn-presets button').nth(i).click()
            await btn('이 채팅에 적용').click()
            await visible(frame.locator('.novel[data-stage="' + (i + 1) + '"] .vn-speech p'))
            await page.waitForTimeout(60)
            const invalid = await frame.locator('.novel').evaluate((node) => {
                const viewport = node.getBoundingClientRect()
                const speech = node.querySelector('.vn-speech p')
                const checks = []
                if (!speech.innerText.includes('모래사장') || speech.innerText.includes('한서윤:'))
                    checks.push('dialogue')
                for (const e of [speech, ...node.querySelectorAll('.vn-nav button,.vn-tools button,.vn-next')]) {
                    const r = e.getBoundingClientRect()
                    if (e !== speech && (!r.width || !r.height || getComputedStyle(e).visibility === 'hidden')) continue
                    if (
                        !r.width ||
                        !r.height ||
                        r.left < viewport.left - 2 ||
                        r.top < viewport.top - 2 ||
                        r.bottom > viewport.bottom + 2 ||
                        r.right > viewport.right + 2
                    )
                        checks.push([
                            e.getAttribute('aria-label') || e.className,
                            [r.x, r.y, r.width, r.height].map(Math.round)
                        ])
                }
                return checks
            })
            if (width === 390 || width === 1280 || invalid.length) await shot('stage-' + width + '-' + (i + 1))
            if (invalid.length) errors.push([width, i + 1, ...invalid])
        }
        console.log(width + ' x ' + height + ' all 10 stages')
    }
    await close()
    assert.deepEqual(errors, [])
}
async function verifyReturn() {
    // Save a real read marker and simulate a week away inside the disposable profile.
    const frame = page.locator('.story-frame')
    await hub('brief')
    await frame.getByRole('button', { name: /마지막 글까지 읽음/ }).click()
    await visible(frame.getByRole('group', { name: '읽은 범위 확인' }))
    await frame.getByRole('button', { name: '취소', exact: true }).first().click()
    await frame.locator('input[type=number]').fill('6')
    await frame.getByRole('button', { name: '여기까지 읽음', exact: true }).click()
    await visible(frame.locator('.excerpts'))
    assert.ok(!(await frame.innerText()).includes('선장님이 남긴'))
    await close()
    await page.evaluate(async () => {
        const character = window.__risupostTest.DBState.db.characters.at(-1)
        const key = 'shelf/' + JSON.stringify([character.chaId, character.chats[0].id])
        await new Promise((resolve, reject) => {
            const open = indexedDB.open('risupost-stories')
            open.onerror = () => reject(open.error)
            open.onsuccess = () => {
                const db = open.result
                const tx = db.transaction('rooms', 'readwrite')
                const store = tx.objectStore('rooms')
                const request = store.get(key)
                request.onsuccess = () => {
                    const record = JSON.parse(request.result)
                    if (!record.mark?.through) {
                        tx.abort()
                        return
                    }
                    record.visitedAt = Date.now() - 8 * 86400000
                    record.dismissed = 0
                    store.put(JSON.stringify(record), key)
                }
                tx.oncomplete = () => {
                    db.close()
                    resolve()
                }
                tx.onabort = () => reject(new Error('Read mark was not saved'))
            }
        })
    })
    await page.addInitScript(() => {
        window.flashes = []
        const check = () => {
            if (window.revealed) return
            const row = document.querySelector('[data-chat-index="8"]')
            const box = row?.closest('.default-chat-screen')
            const preview = document.querySelector('.nu-continue-snippet')
            if (preview?.textContent.includes('선장님이 남긴')) window.flashes.push('home')
            if (
                box &&
                !box.inert &&
                getComputedStyle(box).opacity !== '0' &&
                row.getBoundingClientRect().height > 0 &&
                row.getBoundingClientRect().top < innerHeight &&
                row.getBoundingClientRect().bottom > 0
            )
                window.flashes.push('chat')
            requestAnimationFrame(check)
        }
        requestAnimationFrame(check)
    })
    assert.ok(await page.evaluate(() => window.__risupostTest.flushSaves()), 'save before reopening')
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => window.__risupostTest?.DBState.db.characters.length > 0)
    await page.evaluate(() => (window.__risupostTest.DBState.db.language = 'ko'))
    const resume = page.getByRole('button', { name: '이어서 대화' })
    const banner = page.getByRole('button', { name: /8일 만에 돌아왔어요/ })
    await visible(resume.or(banner))
    if (await resume.isVisible()) await resume.click()
    await visible(banner)
    await visible(page.getByText('이어서 채팅 보기', { exact: true }))
    await shot('return')
    await banner.click()
    await visible(frame.locator('.excerpts'))
    assert.ok(!(await frame.innerText()).includes('선장님이 남긴'))
    await close()
    await visible(page.locator('.rp-read-limit'))
    assert.deepEqual(await page.evaluate(() => window.flashes), [])
    await page.evaluate(() => (window.revealed = true))
    await page.locator('.rp-read-limit').click()
    await page.locator('[data-chat-index="6"]').first().waitFor()
    await page.getByText('창밖에 빗방울이 맺혔다.', { exact: false }).last().waitFor()
    assert.equal(await banner.count(), 0)
    assert.equal(providerCalls.length, 0)
    console.log('8-day absence: protected home, first paint, recap and explicit continuation')
}

async function scenes() {
    await hub('')
    await shot('hub')
    await page.locator('[data-story=reader]').click()
    await visible(page.locator('.reader .page [data-passage]'))
    await shot('reader')
    await page.locator('.reader [aria-label="읽기 모양"]').click()
    await visible(page.locator('.reader .pick'))
    await page.locator('.reader .pick').nth(1).click()
    await shot('looks')
    await page.keyboard.press('Escape')
    await visible(page.locator('.reader .page [data-passage]'))
    await close()
    console.log('reader')
    await hub('vn')
    await visible(page.locator('.novel .vn-scene'))
    await shot('vn')
    await page.locator('.vn-nav [aria-label="모양"]').click()
    await shot('design')
    await page.keyboard.press('Escape')
    await close()
    console.log('visual novel')
    for (const mode of ['brief', 'wiki', 'repair', 'comic']) {
        await hub(mode)
        await visible(page.locator('.story-frame.is-desk .st-scroll'))
        await page.waitForTimeout(220)
        await shot(mode)
        if (mode === 'brief') {
            await page.getByRole('button', { name: /마지막 글까지 읽음/ }).click()
            await page.getByRole('button', { name: '끝까지 읽었어요', exact: true }).click()
            await visible(page.locator('.excerpts'))
            await page.getByRole('button', { name: '보조 모델로 1회 요약' }).click()
            await visible(page.getByText('요약 요청', { exact: true }))
            await shot('recap')
            await example({
                items: [
                    {
                        id: 3,
                        kind: 'statement',
                        summary: '메모를 남긴 사람은 선장이라고 서윤이 말했다.',
                        quote: '선장님이 남긴 거야.'
                    }
                ]
            })
            await page.getByText('요약 요청', { exact: true }).click()
            await visible(page.getByText('저장된 모델 요약', { exact: true }))
            await shot('summary')
        }
        if (mode === 'wiki') await records()
        if (mode === 'repair') {
            const changes = [
                { type: 'language', paragraph: 3, before: '빗방울', after: '물방울', reason: '연습용 제안' }
            ]
            if (flag('pick'))
                changes.push(
                    { type: 'language', paragraph: 1, before: '종이를', after: '낡은 종이를', reason: '테스트 제안' },
                    { type: 'language', paragraph: 2, before: '선장님이', after: '선장이', reason: '그대로 둘 제안' }
                )
            await example({ changes })
            await page.getByRole('button', { name: /이번만 검사/ }).click()
            await visible(page.locator('.change .diff'))
            await shot('proposal')
            if (flag('pick')) {
                await page.locator('.change').filter({ hasText: '그대로 둘 제안' }).getByText('그대로 두기').click()
                await page.locator('.change').filter({ hasText: '그대로 둘 제안' }).waitFor({ state: 'detached' })
                await close()
                await hub('repair')
                await visible(page.getByText('제안 다시 보기'))
                await page.getByLabel('선택 빗방울').check()
                await page.getByLabel('선택 종이를').check()
                await page.getByText('선택한 2곳 적용').click()
                await page.waitForFunction(() =>
                    window.__risupostTest.DBState.db.characters[0].chats[0].message[8].data.includes('낡은 종이를')
                )
                assert.ok(
                    await page.evaluate(() =>
                        window.__risupostTest.DBState.db.characters[0].chats[0].message[8].data.includes('선장님이')
                    )
                )
            } else await page.getByText('이 구절만 적용').click()
            await visible(page.getByText('교정안을 적용했어요.'))
            if (flag('pick')) {
                const undo = page.getByRole('button', { name: '방금 수정 되돌리기' })
                await undo.click()
                await page.waitForFunction(() =>
                    window.__risupostTest.DBState.db.characters[0].chats[0].message[8].data.endsWith(
                        '창밖에 빗방울이 맺혔다.'
                    )
                )
                await visible(page.getByText('이 구절만 적용').last())
                await page.getByText('이 구절만 적용').last().click()
            }
            await page.waitForFunction(() =>
                window.__risupostTest.DBState.db.characters[0].chats[0].message[8].data.endsWith(
                    '창밖에 물방울이 맺혔다.'
                )
            )
        }
        if (mode === 'comic') {
            await page.locator('.comic input[type=number]').first().fill('9')
            await page.getByText('일본식 망가', { exact: true }).click()
            await page.getByText('기기에서 콘티 만들기', { exact: true }).click()
            await visible(page.locator('.story-frame canvas,.story-frame .cut-select'))
            await shot('editor')
            const studio = page.locator('.studio')
            await visible(studio)
            if (flag('nai')) {
                await checkDraw(studio, false)
                await checkDraw(studio, true)
            } else if (flag('art')) {
                const png = Buffer.from(await sampleArt(), 'base64')
                await studio.getByRole('button', { name: '보관함', exact: true }).click()
                await page
                    .locator('.story-frame input[type=file]')
                    .first()
                    .setInputFiles({ name: 'moon.png', mimeType: 'image/png', buffer: png })
                await visible(studio.getByRole('button', { name: '이 컷에서 그림 빼기' }))
                await studio.getByRole('button', { name: '다음 컷' }).click()
            }
            for (let i = flag('nai') ? 3 : flag('art') ? 1 : 0; i < 3; i++) {
                await studio.getByLabel('글 컷으로 확정').check()
                if (i !== 2) await studio.getByRole('button', { name: '다음 컷' }).click()
            }
            await page.getByRole('button', { name: '읽기 · 저장' }).click()
            await visible(page.locator('.reading canvas'))
            await page.locator('.controls .st-primary').click()
            await page.getByRole('button', { name: '검수하고 완성본 저장' }).click()
            await visible(page.getByText('완성본을 이 기기에 저장했어요.'))
            await page.locator('.reading').getByText('조판 중…').first().waitFor({ state: 'hidden' })
            await shot('print')
            if (web && !wk) {
                const [download] = await Promise.all([
                    page.waitForEvent('download'),
                    page.getByRole('button', { name: /한 화 전체/ }).click()
                ])
                assert.match(download.suggestedFilename(), /\.zip$/i)
                const bytes = await readFile(await download.path())
                assert.equal(bytes.subarray(0, 2).toString(), 'PK')
                assert.ok(bytes.length > 2000)
                const { unzipSync } = await import('fflate')
                const archive = Object.entries(unzipSync(bytes))
                assert.equal(archive.length, 1)
                const [file, raw] = archive[0]
                assert.match(file, /_001\.png$/)
                const png = Buffer.from(raw)
                assert.equal(png.subarray(1, 4).toString(), 'PNG')
                assert.equal(png.readUInt32BE(16), 1440)
                assert.equal(png.readUInt32BE(20), 2048)
                assert.ok(!png.includes('서윤은 종이를') && !png.includes('risupost.'))
                console.log('Manga ZIP contents verified')
            }
            await page.locator('.controls').getByRole('button', { name: '편집' }).click()
            await visible(studio)
            await page.keyboard.press('Escape')
            await visible(page.locator('.library-card'))
            await page.locator('.library-card').getByText('웹툰 사본').click()
            await visible(studio)
            await page.getByRole('button', { name: '읽기 · 저장' }).click()
            await visible(page.locator('.reading canvas'))
            await shot('strip')
            await page.keyboard.press('Escape')
            await visible(studio)
            await page.keyboard.press('Escape')
            await page.locator('.library-card').nth(1).waitFor()
        }
        await close()
        console.log(mode)
    }
    await hub('')
    await page.locator('[aria-label="이야기 설정"]').click()
    await visible(page.locator('.story-ui.options'))
    await shot('settings')
    await page.locator('.crumb .pin').click()
    await page.locator('.crumb button').first().click()
    await visible(page.locator('.directory'))
    if (!phone) await visible(page.locator('.overview .quick'))
    await shot('directory')
    await page.locator(phone ? '.directory button.lookup' : '.overview button.lookup').click()
    await page.locator('input[placeholder*="설정 검색"]:visible').last().fill('문단')
    await page.waitForTimeout(180)
    await shot('search')
}
try {
    await boot()
    if (flag('settings')) await verifySettings()
    else if (flag('recovery')) await verifyRecovery()
    else if (flag('return')) await verifyReturn()
    else if (flag('matrix')) await matrix()
    else if (flag('auto')) await automatic()
    else if (flag('undo')) await checkUndo()
    else {
        if (!flag('skip-edit')) await paragraph()
        await scenes()
    }
    assert.deepEqual(errors, [])
    console.log(label, 'passed')
} catch (e) {
    if (page && !page.isClosed()) {
        await shot('error').catch(() => {})
        const text = await page
            .locator('body')
            .innerText()
            .catch(() => '')
        console.log('Visible text', text.slice(0, 160), text.slice(-520))
    }
    throw e
} finally {
    if (flag('auto')) {
        console.log(
            'Calls',
            providerCalls.length,
            providerCalls.map((c) => c.prompt.slice(180, 224))
        )
        modelServer.closeAllConnections()
        modelServer.close()
    }
    await context?.close()
    await browser?.close()
    await server?.stop()
    if (data.startsWith(prefix)) await rm(data, { recursive: true, force: true, maxRetries: 3 })
}
