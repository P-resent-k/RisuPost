// Optional end-to-end parser timings in the isolated Chromium app. Uses
// the same throwaway data, loopback allowlist and build as test/golden.
import assert from 'node:assert/strict'
import { buildFixtures } from '../test/golden/fixtures/gen.mjs'
import { openApp } from '../test/golden/harness/app.mjs'

const app = await openApp('rapidcbs-bench')
try {
    const card = buildFixtures().find(f => f.name === 'v2-no-extensions.json')
    const { index } = await app.G((G, a) => G.importCard(a.name, a.b64), {
        name: card.name, b64: card.bytes.toString('base64'),
    })
    await app.G((G, index) => G.g.characters.changeChar(index), index)
    const results = await app.G(async G => {
        const hooks = globalThis.__risupostTest
        const { rapid } = await hooks.performanceModules()
        const db = G.db()
        const character = db.characters[hooks.selectedChar()]
        const chat = character.chats[character.chatPage]
        const slots = Array.from({ length: 1000 }, (_, i) => i)
        chat.message = slots.map(i => ({ role: i % 2 ? 'user' : 'char', data: 'a short line ' + i }))
        chat.scriptstate = { $hp: '51', $items: JSON.stringify(slots.map(i => 'item' + i)) }
        for (let i = 0; i < 40; i++) chat.scriptstate['$field' + i] = 'value' + i
        const status = slots.slice(0, 40).map(i => '<section>' + 'x'.repeat(470) +
            '{{getvar::field' + i + '}}</section>').join('') + '|{{getvar::hp}}'
        const inventory = '{{#each::keep ' + JSON.stringify(slots) +
            ' as n}}{{arrayelement::{{getvar::items}}::{{slot::n}}}}|{{/each}}'
        const fixtures = [
            ['status-20KB', status, 40, false],
            ['status-1-change', status, 40, true],
            ['inventory-repeat', inventory, 1, false],
            ['history-1000', '{{arraylength::{{history::role}}}}', 5, false],
        ]
        const { generation } = await hooks.contextMenuTest()
        const results = []
        const outputs = new Map()
        // Include source lookup, live host reads and output construction, but
        // exclude the one-time engine download, app startup and model latency.
        for (const mode of ['rapid', 'rapid2']) {
            if (!await rapid.selectRapidCbs(db, mode)) throw Error('Could not load ' + mode)
            for (const [name, input, baseBatch, mutable] of fixtures) {
                // A cached inventory lookup takes less than a single browser
                // clock tick. Batch that case and report per-parse timings.
                const batch = name === 'inventory-repeat' && mode === 'rapid2' ? 1000 : baseBatch
                const parse = () => G.g.parser.risuChatParser(input, { chara: character })
                chat.scriptstate.$hp = '51'
                const first = parse()
                if (name === 'inventory-repeat' && first !== slots.map(n => 'item' + n + '|').join('')) {
                    throw Error('Incorrect inventory')
                }
                if (name === 'history-1000' && first !== '1000') throw Error('Incorrect history length')
                if (mode === 'rapid') outputs.set(name, first)
                if (first !== outputs.get(name)) throw Error('Output mismatch for ' + name)
                const ms = []
                for (let n = 0; n < 105; n++) {
                    const t = performance.now()
                    let value
                    for (let j = 0; j < batch; j++) {
                        if (mutable) chat.scriptstate.$hp = String(10 + j)
                        value = parse()
                    }
                    const elapsed = (performance.now() - t) / batch
                    if (n >= 5) ms.push(elapsed)
                    const expected = mutable ? first.slice(0, -2) + (9 + batch) : first
                    if (value !== expected) throw Error('Stale result for ' + name)
                }
                ms.sort((a, b) => a - b)
                results.push({ mode, name, batch, medianMs: +((ms[49] + ms[50]) / 2).toFixed(5),
                    p95Ms: +ms[94].toFixed(5) })
            }
        }
        // Time a complete preparation, through the final context-budget
        // pass, with the inventory in a system prompt. No model API call.
        Object.assign(db, { useTokenizerCaching: true, aiModel: 'gpt4', defaultModelBinding: undefined,
            maxContext: 16384, maxResponse: 512, promptTemplate: undefined, promptPreprocess: false })
        chat.modelBinding = undefined
        chat.message = chat.message.slice(-100)
        character.systemPrompt = 'Inventory: ' + inventory
        const payload = 'Inventory: ' + outputs.get('inventory-repeat')
        let expected
        for (const mode of ['rapid', 'rapid2']) {
            if (!await rapid.selectRapidCbs(db, mode)) throw Error('Could not load ' + mode)
            const ms = []
            for (let n = 0; n < 105; n++) {
                const t = performance.now()
                let ok
                try {
                    ok = await G.g.process.sendChat(-1, { preview: true, fromUser: true })
                } finally {
                    generation.endGeneration(generation.chatGenKey(chat.id))
                }
                if (n >= 5) ms.push(performance.now() - t)
                const rows = G.g.process.previewFormated.map(({ role, content, name }) => ({ role, content, name }))
                if (!ok || !rows.some(row => row.content?.includes(payload))) throw Error('Missing inventory prompt')
                const stable = JSON.stringify(rows)
                expected ??= stable
                if (stable !== expected) throw Error('Assembled prompt changed')
            }
            ms.sort((a, b) => a - b)
            results.push({ mode, name: 'send-inventory', batch: 1, medianMs: +((ms[49] + ms[50]) / 2).toFixed(2),
                p95Ms: +ms[94].toFixed(2) })
        }
        await rapid.selectRapidCbs(db, 'js')
        return results
    })
    assert.equal(results.length, 10)
    assert.equal(app.upstream.log.length, 0)
    console.table(results)
} finally {
    await app.close()
}
