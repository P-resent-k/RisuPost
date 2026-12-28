import { readFileSync } from 'node:fs'
import { afterEach, expect, test, vi } from 'vitest'
import { dropPanpkaRcbs } from '@panpka/rapidcbs'
import { DisplayWorker, displayInputs, type Job } from '../rapid/display'
import { createRuntime } from '../rapid/compiled'
import { runDisplayJob } from '../rapid/snapshot'
import { createHistoryScan } from '../cbsSyntax'

const wasm = readFileSync('src/ts/parser/rapid/rcbs2.wasm')
const source = '{{#each::keep ' + JSON.stringify(Array.from({ length: 150 }, (_, i) => i)) +
    ' as i}}{{char}}:{{user}}/{{getvar::hp}}/{{getglobalvar::zone}}/{{slot::i}}|{{/each}}'
const read = (kind: string, key: string) => ({
    'charName:': 'Alice', 'userName:': 'Bob', 'chat:hp': '15', 'global:zone': '서울',
})[kind + ':' + key]

class FakeWorker {
    static created: FakeWorker[] = []
    job: Job
    onmessage: (event: any) => void
    onerror: () => void
    terminate = vi.fn()
    constructor() { FakeWorker.created.push(this) }
    postMessage(job: Job) { this.job = job }
    reply(output: string, id = this.job.id) { this.onmessage({ data: { id, output } }) }
}

afterEach(() => {
    dropPanpkaRcbs()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    FakeWorker.created = []
})

test('the real worker engine renders from an explicit snapshot and rejects missing, live or volatile reads', async () => {
    const reads = displayInputs(source, read)
    expect(reads).toHaveLength(4)
    const job = { id: 1, text: source, reads, wasm }
    const target = Array.from({ length: 150 }, (_, i) => 'Alice:Bob/15/서울/' + i + '|').join('')
    expect(await runDisplayJob(job)).toBe(target)
    for (const text of ['{{history::role}}', '{{getvar::unseen}}', '{{time}}', '{{random::x::y}}', '{{lorebook}}']) {
        expect(await runDisplayJob({ ...job, text })).toBeNull()
    }
    expect(displayInputs(source + '{{setvar::hp::0}}', read)).toBeUndefined()
    expect(displayInputs(source + '{{roll::1d6}}', read)).toBeUndefined()
    expect(displayInputs(source, () => 'x'.repeat(400_000))).toBeUndefined()
})

test('a newer display cancels running work and discards late replies without losing queued work', async () => {
    vi.stubGlobal('Worker', FakeWorker)
    const lane = new DisplayWorker(wasm)
    const first = new AbortController(), skipped = new AbortController()
    const a = lane.run('A', [], first.signal)
    const b = lane.run('B', [], skipped.signal)
    const c = lane.run('C', [])
    const [old] = FakeWorker.created
    skipped.abort()
    expect(await b).toBeNull()
    first.abort()
    expect(await a).toBeNull()
    expect(old.terminate).toHaveBeenCalledOnce()
    old.reply('stale')
    const fresh = FakeWorker.created[1]
    expect(fresh.job.text).toBe('C')
    expect(fresh.job.wasm).toBe(wasm)
    fresh.reply('wrong-id', -1)
    fresh.reply('right')
    expect(await c).toBe('right')
    const d = lane.run('D', [])
    expect(fresh.job.wasm).toBeUndefined()
    lane.clear()
    expect(await d).toBeNull()
    expect(fresh.terminate).toHaveBeenCalledOnce()
})

test('worker unavailability, queues, stalls, memory pressure and idle eviction stay bounded', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('Worker', undefined)
    const lane = new DisplayWorker(wasm, 100)
    expect(lane.run('inline', [])).toBeUndefined()
    vi.stubGlobal('Worker', FakeWorker)
    const jobs = Array.from({ length: 5 }, () => lane.run(source, []))
    expect(lane.run('overflow', [])).toBeUndefined()
    await vi.advanceTimersByTimeAsync(10_001)
    expect(await Promise.all(jobs)).toEqual(Array(5).fill(null))
    expect(lane.run('cooldown', [])).toBeUndefined()
    await vi.advanceTimersByTimeAsync(30_001)
    const ok = lane.run('new', [])
    FakeWorker.created.at(-1)!.reply('ok')
    expect(await ok).toBe('ok')
    await vi.advanceTimersByTimeAsync(101)
    expect(FakeWorker.created.at(-1)!.terminate).toHaveBeenCalledOnce()
})

test('a failed worker is replaced and queued templates are eligible again after the cooldown', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('Worker', FakeWorker)
    const runtime = createRuntime({
        getText: (k: string) => read(k, ''),
        getChatVar: (k: string) => read('chat', k),
        getGlobalVar: (k: string) => read('global', k),
    } as any, false, wasm)
    const scope = {}
    const render = (text: string) => runtime.renderDisplay(text, {} as any, scope)
    const failed = render(source)
    const waiting = render(source + '!')
    const first = FakeWorker.created[0]
    first.onmessage({ data: { id: first.job.id, failed: true } })
    expect(await failed).toBeNull()
    expect(await waiting).toBeNull()
    expect(first.terminate).toHaveBeenCalledOnce()
    expect(render(source)).toBeUndefined()
    await vi.advanceTimersByTimeAsync(30_001)
    const next = render(source + '!')
    const fresh = FakeWorker.created[1]
    expect(fresh.job.wasm).toBe(wasm)
    fresh.reply('recovered')
    expect((await next)?.output).toBe('recovered')
    const unsupported = render(source)
    fresh.onmessage({ data: { id: fresh.job.id, output: null } })
    expect(await unsupported).toBeNull()
    expect(render(source)).toBeUndefined()
    runtime.clear()
})

test('a broken WASM binary cannot masquerade as an unsupported display expression', async () => {
    await expect(runDisplayJob({ wasm: new Uint8Array([1]), id: 1, text: source, reads: [] })).rejects.toThrow()
})

test('history skipping requires exact plain text and never suppresses a new dynamic action', () => {
    const scan = createHistoryScan()
    const message = { data: 'a'.repeat(17) }
    expect(scan.skip(message)).toBe(true)
    expect(scan.skip(message)).toBe(true)
    for (const text of ['{{addvar::hp::1}}', '{{img::{{getvar::face}}}}', '{{img::<user>}}', '{#if 1}ok#}', '{{time}}']) {
        message.data = text
        expect(scan.skip(message)).toBe(false)
        expect(scan.skip(message)).toBe(false)
    }
    message.data = '{{inlay::id-7}}'
    expect(scan.skip(message)).toBe(true)
    scan.clear()
    message.data = '<char>'
    expect(scan.skip(message)).toBe(false)
})
