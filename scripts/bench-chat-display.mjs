// Isolate formatting, sanitizing and resolving paths from download and paint.
// Run with the same disposable, hooks-enabled apps as bench-chat-pipeline.mjs.
import assert from 'node:assert/strict'
import { openApp, sleep } from '../test/golden/harness/app.mjs'
import { buildFixtures } from '../test/golden/fixtures/gen.mjs'

const samples = Number(process.env.BENCH_SAMPLES || 30)
assert(Number.isSafeInteger(samples) && samples > 0)
const card = buildFixtures().find(f => f.name === 'v2-no-extensions.json')
const apps = []
const base = process.env.BENCH_BASE_APPROOT
const current = process.env.GOLDEN_APPROOT
const port = Number(process.env.GOLDEN_PORT || 6770)

async function launch(name, path) {
    process.env.GOLDEN_APPROOT = path
    process.env.GOLDEN_PORT = String(port + apps.length * 2)
    const app = await openApp('chat-display-' + name, { lowSpec: true })
    apps.push(app)
    app.name = name
    app.times = new Map()
    const { index } = await app.G((G, a) => G.importCard(a.name, a.b64), {
        name: card.name, b64: card.bytes.toString('base64'),
    })
    await app.G((G, index) => {
        if (!document.documentElement.classList.contains('rp-low-spec')) throw Error('Low-spec mode is off')
        const db = G.db()
        Object.assign(db, { hideAllImages: false, assetMaxDifference: 4, legacyMediaFindings: false, useRapidCbs: false })
        G.g.characters.changeChar(index)
        const char = db.characters[index]
        const files = Array.from({ length: 5000 }, (_, i) =>
            ['face_' + String(i).padStart(5, '0') + '_neutral.webp', 'assets/face-' + i + '.webp', 'webp'])
        // Use a separate plain preview, so even the value comparison for
        // non-reactive lists is inside the measured path. Never write files.
        const preview = { type: 'simple', chaId: 'asset-preview', customscript: [], additionalAssets: files, emotionImages: [] }
        const names = files.slice(0, 10).map(([key]) => '{{img::' + key.replace('neutral', 'neutra1') + '}}').join(' ')
        const { ParseMarkdown, trimMarkdown, releaseMarkdownDraft } = G.g.parser
        const render = async (text, id, stream, final = false) => {
            const html = await ParseMarkdown(text, char, 'notrim', id, {}, stream)
            return trimMarkdown(html, final ? undefined : stream)
        }
        G.displayBatch = async round => {
            const history = Array.from({ length: 100 }, (_, id) =>
                String(round * 100 + id).padStart(8, '0') + 'A'.repeat(3992))
            const stable = []
            for (const [id, text] of history.entries()) stable.push(await render(text, id))
            const stream = {}
            const prefix = String(round).padStart(8, '0')
            const answer = prefix + 'B'.repeat(20000 - prefix.length)
            const start = performance.now()
            const first = await render(answer.slice(0, 250), 100, stream)
            const firstDone = performance.now()
            let last = first
            for (let i = 2; i <= 80; i++) last = await render(answer.slice(0, i * 250), 100, stream)
            const end = performance.now()
            const completed = await render(answer, 100, releaseMarkdownDraft?.(stream, true), true)
            const final = performance.now()
            if (completed !== last || !completed.includes(answer)) throw Error('Final stream mismatch')
            for (let i = 0; i < 20; i++) {
                if (await render(history[i], i) !== stable[i]) throw Error('History mismatch')
            }
            const historyDone = performance.now()
            const assets = await ParseMarkdown(names, preview, 'normal', 0)
            const assetsDone = performance.now()
            const template = document.createElement('template')
            template.innerHTML = assets
            const paths = Array.from(template.content.querySelectorAll('img'), img => img.getAttribute('src'))
            const expected = await Promise.all(files.slice(0, 10).map(([, path]) => G.g.globalApi.getFileSrc(path)))
            if (JSON.stringify(paths) !== JSON.stringify(expected)) throw Error('Incorrect image paths: ' + JSON.stringify(paths))
            if (!first.includes(answer.slice(0, 250))) throw Error('First chunk missing')
            return {
                times: {
                    'first chunk': firstDone - start,
                    '80 chunks': end - start,
                    finish: final - end,
                    '20 earlier rows': historyDone - final,
                    '10 asset names': assetsDone - historyDone,
                },
                first, completed, paths,
            }
        }
    }, index)
    await sleep(500)
}

try {
    assert(current, 'Set GOLDEN_APPROOT to the candidate build')
    if (base) await launch('before', base)
    await launch('after', current)
    for (let i = 0; i < samples + 3; i++) {
        let expected
        for (const app of i % 2 ? apps.slice().reverse() : apps) {
            const { times, ...result } = await app.G((G, i) => G.displayBatch(i), i)
            expected ??= result
            assert.deepEqual(result, expected)
            if (i >= 3) for (const [key, value] of Object.entries(times)) {
                if (!app.times.has(key)) app.times.set(key, [])
                app.times.get(key).push(value)
            }
        }
    }
    const output = []
    for (const app of apps) {
        assert.equal(app.upstream.log.length, 0)
        assert.deepEqual(app.blocked.filter(u => !/^GET https:\/\/fonts\.googleapis\.com\/css2\?/.test(u)), [])
        assert.deepEqual(app.consoleErr.filter(e => e.startsWith('pageerror ')), [])
        for (const [key, series] of app.times) {
            series.sort((a, b) => a - b)
            output.push({ build: app.name, task: key, samples,
                medianMs: +((series[Math.floor(samples / 2)] + series[Math.floor((samples - 1) / 2)]) / 2).toFixed(2),
                p95Ms: +series[Math.ceil(samples * 0.95) - 1].toFixed(2) })
        }
    }
    console.table(output)
} finally {
    await Promise.allSettled(apps.map(app => app.close()))
}
