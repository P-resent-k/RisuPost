// Compare the two WASM implementations on synthetic, deterministic inputs.
// Run from the repository root with node scripts/bench-rapidcbs.mjs.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { initPanpkaRcbs, dropPanpkaRcbs, rcbsChatParser } from '@panpka/rapidcbs'

const indices = Array.from({ length: 1_000 }, (_, i) => i)
const list = JSON.stringify(indices)
const inventory = JSON.stringify(indices.map(n => 'item-' + n))
const prices = JSON.stringify(Object.fromEntries(indices.map(n => ['k' + n, n + 1])))
const fixtures = [
    ['length-once', '{{arraylength::{{getvar::items}}}}', 100],
    ['array-once', '{{arrayelement::{{getvar::items}}::501}}', 100],
    ['dictionary-once', '{{dictelement::{{getvar::prices}}::k501}}', 100],
    ['array', '{{#each::keep ' + list + ' as i}}{{arrayelement::{{getvar::items}}::{{slot::i}}}}|{{/each}}'],
    ['dictionary', '{{#each::keep ' + list + ' as i}}{{dictelement::{{getvar::prices}}::k{{slot::i}}}}|{{/each}}'],
    ['host', '{{#each::keep ' + list + ' as i}}{{char}}:{{user}}:{{getglobalvar::world}}|{{/each}}'],
    ['assets', '{{assetlist}}'.repeat(10)],
]
const samples = ['node_modules/@panpka/rapidcbs/dist/rcbs.wasm', 'src/ts/parser/rapid/rcbs2.wasm']
const results = []
const prior = new Map()
for (const [idx, file] of samples.entries()) {
    let calls = 0
    const vars = new Map([['items', inventory], ['prices', prices]])
    await initPanpkaRcbs(readFileSync(file), {
        getText: key => { calls++; return key === 'charName' ? 'Alice' : 'Bob' },
        getChatVar: key => { calls++; return vars.get(key) },
        getGlobalVar: () => { calls++; return 'town' },
        getBool: () => { calls++; return false },
        getListLen: () => { calls++; return 1_000 },
        getListItem: (_, i) => { calls++; return 'image' + i },
    })
    for (const [name, input, batch = 1] of fixtures) {
        const run = () => rcbsChatParser(input, { compat: 'compat' })
        calls = 0
        const output = run()
        const reads = calls
        if (idx === 0) prior.set(name, output)
        else assert.equal(output, prior.get(name), name)
        if (name === 'array') assert.equal(output, indices.map(i => 'item-' + i + '|').join(''))
        if (name === 'dictionary') assert.equal(output, indices.map(i => (i + 1) + '|').join(''))
        if (name === 'host') assert.equal(output, 'Alice:Bob:town|'.repeat(indices.length))
        for (let warm = 0; warm < 3; warm++) run()
        const times = []
        for (let i = 0; i < 15; i++) {
            const start = performance.now()
            let next
            for (let j = 0; j < batch; j++) next = run()
            times.push((performance.now() - start) / batch)
            assert.equal(next, output)
        }
        times.sort((a, b) => a - b)
        results.push({ engine: idx ? '2.0' : '0.3.2', fixture: name, reads, medianMs: +times[7].toFixed(3) })
    }
    assert(dropPanpkaRcbs())
}
console.table(results)
