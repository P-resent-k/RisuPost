// Uses two disposable Chromium profiles and the same throwaway Rust server
// configuration as test/golden. Set BENCH_BASE_APPROOT to a previous hooks
// build for alternating runs. Sends stop at the assembled prompt.
// --heap-only --retained-html adds two expensive heap snapshots. Count
// copies of rendered fixture paragraphs, including those still on screen.
import assert from 'node:assert/strict'
import { buildFixtures } from '../test/golden/fixtures/gen.mjs'
import { openApp, sleep } from '../test/golden/harness/app.mjs'

const samples = Number(process.env.BENCH_SAMPLES || 30)
const rounds = Number(process.env.BENCH_HEAP_ROUNDS || 3)
assert(Number.isSafeInteger(samples) && samples > 0)
assert(Number.isSafeInteger(rounds) && rounds >= 0)
const card = buildFixtures().find(f => f.name === 'v2-no-extensions.json')
const base = process.env.BENCH_BASE_APPROOT
const root = process.env.GOLDEN_APPROOT
const port = Number(process.env.GOLDEN_PORT || 6770)
const mobile = process.argv.includes('--mobile-cache')
const apps = []
const timings = []
const memory = []

async function launch(name, dir) {
    process.env.GOLDEN_APPROOT = dir
    process.env.GOLDEN_PORT = String(port + apps.length * 2)
    // UA only changes app behaviour such as cache sizes. This is still
    // desktop Chromium and does not predict actual mobile CPU performance.
    const app = await openApp('chat-pipeline-' + name, mobile ? {
        userAgent: 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/125.0.0.0 Mobile Safari/537.36',
    } : {})
    apps.push(app)
    app.name = name
    const { index } = await app.G((G, a) => G.importCard(a.name, a.b64), {
        name: card.name, b64: card.bytes.toString('base64'),
    })
    await app.G(async (G, index) => {
        const { generation } = await G.T.contextMenuTest()
        const db = G.db()
        Object.assign(db, { useTokenizerCaching: true, useRapidCbs: false,
            aiModel: 'gpt4', defaultModelBinding: undefined, maxContext: 8192, maxResponse: 512 })
        const char = db.characters[index]
        const chat = G.plain(char.chats[0])
        G.g.characters.changeChar(index)
        G.prepare = (count, rooms) => {
            const line = '한낮의 마을 광장에 사람들이 모였다. The quiet rain fell over the garden. '.repeat(10).slice(0, 506)
            char.chatPage = 0
            char.chats = Array.from({ length: rooms }, (_, i) => ({
                ...chat, id: 'room-' + i, name: 'Room ' + i, modelBinding: undefined,
                message: Array.from({ length: count }, (_, j) => ({
                    chatId: 'm-' + i + '-' + j, data: String(i * count + j).padStart(6, '0') + line,
                    role: j % 2 ? 'user' : 'char', time: 1700000000000 + j,
                })),
            }))
        }
        G.preview = async (room, stop) => {
            char.chatPage = room
            const controller = new AbortController()
            const key = generation.chatGenKey(char.chats[room].id)
            // Trigger a real cancellation in the preparation stage even when
            // this machine finishes the entire send in one browser task.
            const unsubscribe = stop ? generation.generationStages.subscribe(stages => {
                if (stages.get(key) === 1) queueMicrotask(() => controller.abort())
            }) : undefined
            const start = performance.now()
            let ok
            try {
                ok = await G.g.process.sendChat(-1, { preview: true, fromUser: true, signal: controller.signal })
            } finally {
                // Preview callers own the generation entry, as in DevTool.svelte.
                unsubscribe?.()
                generation.endGeneration(key)
            }
            const elapsed = performance.now() - start
            if (stop) return !ok && controller.signal.aborted
            if (!ok || !G.g.process.previewFormated.length) throw Error('Missing assembled preview')
            const rows = G.g.process.previewFormated.map(({ role, name, content }) => ({ role, name, content }))
            const last = char.chats[room].message.at(-1).data
            if (!rows.some(row => row.content?.includes(last))) throw Error('Latest message missing')
            return { elapsed, rows }
        }
    }, index)
    app.cdp = await app.ctx.newCDPSession(app.page)
    await sleep(500)
}

async function countRenderedParagraphs(cdp) {
    const chunks = []
    const append = event => chunks.push(event.chunk)
    cdp.on('HeapProfiler.addHeapSnapshotChunk', append)
    try {
        await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false })
    } finally {
        cdp.off('HeapProfiler.addHeapSnapshotChunk', append)
    }
    // Keep the snapshot entirely in memory. Only the count leaves this function.
    const { snapshot, nodes, strings } = JSON.parse(chunks.join(''))
    const { node_fields: fields, node_types: types } = snapshot.meta
    const type = fields.indexOf('type')
    const name = fields.indexOf('name')
    const stringType = types[type].indexOf('string')
    let count = 0
    for (let i = 0; i < nodes.length; i += fields.length) {
        if (nodes[i + type] === stringType && /^<p>\d{6}한낮의 마을/.test(strings[nodes[i + name]])) count++
    }
    assert(count > 0, 'No rendered fixture paragraphs in heap snapshot')
    return count
}

async function measureHeap(app, switches, stops) {
    await app.G(async G => { await G.g.globalApi.flushSaves() })
    await sleep(500)
    await app.cdp.send('HeapProfiler.collectGarbage')
    await app.cdp.send('HeapProfiler.collectGarbage')
    const { usedSize } = await app.cdp.send('Runtime.getHeapUsage')
    const row = { build: app.name, switches, stops, jsHeapMiB: +(usedSize / 1048576).toFixed(2) }
    if (process.argv.includes('--retained-html') && (switches === 0 || switches === rounds * 20)) {
        row.paragraphs = await countRenderedParagraphs(app.cdp)
    }
    memory.push(row)
}

try {
    assert(root, 'Set GOLDEN_APPROOT to the candidate build')
    if (base) await launch('before', base)
    await launch('after', root)
    console.log(mobile ? 'Chromium with Android user agent' : 'Desktop Chromium')
    const sizes = mobile ? [100, 5000] : [100, 5000, 10000]
    for (const count of process.argv.includes('--heap-only') ? [] : sizes) {
        const times = new Map()
        for (const app of apps) {
            await app.G((G, count) => G.prepare(count, 1), count)
            times.set(app, [])
        }
        await sleep(600)
        let expected
        for (let i = 0; i < samples + 3; i++) {
            for (const app of i % 2 ? apps.slice().reverse() : apps) {
                const { elapsed, rows } = await app.G(G => G.preview(0, false))
                expected ??= rows
                assert.deepEqual(rows, expected)
                if (i >= 3) times.get(app).push(elapsed)
            }
        }
        for (const [app, list] of times) {
            list.sort((a, b) => a - b)
            const median = (list[Math.floor(samples / 2)] + list[Math.floor((samples - 1) / 2)]) / 2
            timings.push({ build: app.name, count, samples, rows: expected.length,
                medianMs: +median.toFixed(2), p95Ms: +list[Math.ceil(samples * 0.95) - 1].toFixed(2) })
        }
    }
    if (timings.length) console.table(timings)
    for (const app of apps) {
        await app.G(G => G.prepare(512, 4))
        let stops = 0
        for (let round = 0; round <= rounds; round++) {
            stops += await app.G(async G => {
                let stopped = 0
                for (let i = 1; i <= 20; i++) {
                    const cancel = i % 5 === 0
                    const result = await G.preview(i % 4, cancel)
                    if (cancel && result) stopped++
                }
                return stopped
            })
            // Warm all four rooms before sampling the steady state.
            assert.equal(stops, 4 * (round + 1))
            await measureHeap(app, round * 20, stops - 4)
        }
        assert.equal(app.upstream.log.length, 0)
        // The golden harness blocks the cosmetic stylesheet during boot.
        assert.deepEqual(app.blocked.filter(request => !/^GET https:\/\/fonts\.googleapis\.com\/css2\?/.test(request)), [])
        assert.deepEqual(app.consoleErr.filter(e => e.startsWith('pageerror ')), [])
    }
    console.table(memory)
} finally {
    await Promise.allSettled(apps.map(app => app.close()))
}
