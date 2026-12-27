// Run against an isolated pair of real servers. Example:
// node bench-sync-live.mjs --bin /path/to/risupost-server --chars 150 --chats 16 --msgs 4 --rounds 10
// --peer can point to a different build; --rtt adds a delay per peer request.
// --lan routes loopback traffic through a temporary password-protected LAN listener.
// --restart checks every changed room on both disks after restarting the pair.
// --quick exercises the normal UI action. --source leaves the sender in its
// saved chat and waits for automatic delivery without a manual sync request.
// --legacy-standby checks that an old peer waits until both return home.
// --idle N also measures N unchanged passes after the initial union.
// Measure the HTTP body on the peer link after compression, excluding watches.
// A sample only counts if the receiving server returns the exact appended message.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { checkPort, DBHEX, median, REPO, sleep, startServer, writeDb } from '../../../scripts/bench-lib.mjs'
import { buildDb } from './bench-db-data.mjs'

const { encodeRisuSaveLegacy, decodeRisuSave } = createRequire(import.meta.url)('../../../test/compat/helpers/risusave.cjs')
const opts = (key, fallback) => {
    const i = process.argv.indexOf('--' + key)
    return i === -1 ? fallback : process.argv[i + 1]
}
const port = Number(opts('port', 17710))
const rounds = Number(opts('rounds', 10))
const delay = Number(opts('rtt', 0))
const trace = process.argv.includes('--trace')
const lan = process.argv.includes('--lan')
const quick = process.argv.includes('--quick')
const source = process.argv.includes('--source')
const legacyStandby = process.argv.includes('--legacy-standby')
const syncPath = quick ? 'run?quick=1' : 'run'
const bin = path.resolve(opts('bin', ''))
const peer = path.resolve(opts('peer', bin))
for (const exe of [bin, peer]) assert.ok(fs.statSync(exe).isFile(), 'specify --bin')
assert.ok(Number.isInteger(port) && port > 1024 && port <= 65520)
for (const offset of [0, 1, 2, 7, 8]) checkPort(port + offset)
assert.ok(Number.isInteger(rounds) && rounds > 0 && delay >= 0)
const root = fs.mkdtempSync(path.join(path.resolve(opts('tmp', os.tmpdir())), 'risupost-live-'))
const servers = []
const pw = crypto.randomBytes(16).toString('hex')
const password = crypto.createHash('sha256').update(pw).digest('hex')
const loopback = '127.0.0.1'
const base = p => 'http://' + loopback + ':' + p
const time = () => performance.now()
const ms = value => Number(value.toFixed(2))
let traffic = {}
let destination = port
const proxy = http.createServer(async (req, res) => {
    const key = req.url.split('?')[0].replace('/api/sync/', '')
    const metrics = !key.startsWith('watch/') && (traffic[key] ??= { requests: 0, bytes: 0 })
    if (metrics) metrics.requests++
    if (delay && metrics) await sleep(delay)
    if (res.destroyed) return
    // A real LAN listener advertises its other addresses. Keep this
    // synthetic pair on loopback so reconnects cannot bypass the monitor.
    // Mark the hop as forwarded to exercise the normal non-loopback
    // compression, including gzip for index and chat responses.
    const pin = lan && (key === 'pair' || key === 'version')
    const headers = lan ? { ...req.headers, forwarded: 'for=127.0.0.1' } : req.headers
    if (pin) headers['accept-encoding'] = 'identity'
    const forward = http.request({ host: loopback, port: destination, method: req.method, path: req.url, headers }, reply => {
        if (metrics && reply.statusCode >= 400) (metrics.errors ??= []).push(reply.statusCode)
        if (metrics && reply.headers['content-encoding']) metrics.encoding = reply.headers['content-encoding']
        reply.on('error', () => res.destroy())
        if (pin && reply.statusCode === 200) {
            const chunks = []
            reply.on('data', chunk => chunks.push(chunk))
            reply.on('end', () => {
                try {
                    const data = JSON.parse(Buffer.concat(chunks).toString())
                    if (Array.isArray(data.addresses)) data.addresses = []
                    const bytes = Buffer.from(JSON.stringify(data))
                    metrics.bytes += bytes.length
                    const outgoing = { ...reply.headers, 'content-length': String(bytes.length) }
                    delete outgoing['transfer-encoding']
                    res.writeHead(reply.statusCode, outgoing)
                    res.end(bytes)
                } catch { res.destroy() }
            })
            return
        }
        res.writeHead(reply.statusCode, reply.headers)
        if (metrics) reply.on('data', b => { metrics.bytes += b.length })
        reply.pipe(res)
    })
    forward.on('error', () => res.destroy())
    res.on('close', () => forward.destroy())
    if (metrics) req.on('data', b => { metrics.bytes += b.length })
    req.pipe(forward)
})

async function start(exe, p, name, restart = false) {
    const output = trace ? fs.openSync(path.join(root, name + '.log'), 'a') : undefined
    try {
        servers.push(await startServer({
            exe, port: p, data: path.join(root, name), appRoot: REPO, output,
            extraEnv: { POCKETRISU_DEVICE_NAME: name, POCKETRISU_SYNC_PRESENCE_TTL_MS: '86400000', ...(trace && { RISUPOST_LOG: 'debug' }) },
        }))
    } finally { if (trace) fs.closeSync(output) }
    let token
    async function request(url, data, headers = {}) {
        const binary = data instanceof Uint8Array
        const response = await fetch(base(p) + '/api/' + url, {
            method: data == null ? 'GET' : 'POST',
            headers: { ...(token && { 'risu-auth': token }), 'content-type': binary ? 'application/octet-stream' : 'application/json', ...headers },
            body: binary ? data : JSON.stringify(data), signal: AbortSignal.timeout(120000),
        })
        if (!response.ok) throw new Error(url + ' ' + response.status + ' ' + (await response.text()).slice(0, 250))
        return response
    }
    if (!restart) await (await request('set_password', { password })).text()
    token = (await (await request('login', { password })).json()).token
    assert.ok(token)
    const post = async (url, data) => (await request('sync/' + url, data)).json()
    let serial = 0
    const presence = async (screen = 'home', extra = {}) => (await request('sync/presence', { screen, serial: ++serial, ...extra }, { 'x-session-id': 'bench' })).json()
    const chat = async (n, value) => {
        const r = await request('chat-content/cha-' + n + '/0', value && encodeRisuSaveLegacy(value), { 'x-chat-id': 'chat-' + n + '-0' })
        return value ? r.text() : decodeRisuSave(Buffer.from(await r.arrayBuffer()))
    }
    const read = async () => (await request('read', undefined, { 'file-path': DBHEX })).arrayBuffer()
    if (!restart) {
        await post('settings', { mode: 'auto' })
        await presence()
    }
    return { token, post, chat, presence, read }
}

const total = field => Object.values(traffic).reduce((sum, v) => sum + v[field], 0)
async function run() {
    await new Promise((resolve, reject) => proxy.once('error', reject).listen(port + 2, loopback, resolve))
    const home = await start(peer, port, 'home')
    const phone = await start(bin, port + 1, 'phone')
    if (lan) {
        const listener = await home.post('lan', { enabled: true, port: 0 })
        assert.ok(listener.enabled && Number.isInteger(listener.port) && listener.port > 0)
        destination = listener.port
    }
    const db = buildDb()
    assert.ok(db.characters.length >= 2, 'at least two characters required')
    const bytes = encodeRisuSaveLegacy(db)
    await writeDb(port, home.token, bytes)
    const t0 = time()
    await phone.post('peers', { url: base(port + 2), password: pw, firstSync: 'adopt-remote' })
    await phone.post('run', {})
    const firstMs = ms(time() - t0)
    const last = db.characters.length - 1
    assert.equal((await phone.chat(last)).message.at(-1).data, db.characters[last].chats[0].message.at(-1).data)
    console.log(JSON.stringify({ lan, seedBytes: bytes.length, firstMs, firstBytes: total('bytes'), traffic }))
    await Promise.all([home.read(), phone.read()])
    await sleep(1500)
    const unchanged = []
    for (let i = 0; i < Number(opts('idle', 0)); i++) {
        traffic = {}
        const start = time()
        await phone.post(syncPath, {})
        unchanged.push({ ms: time() - start, requests: total('requests'), bodyBytes: total('bytes') })
    }
    if (unchanged.length) console.log(JSON.stringify({ idle: unchanged.length,
        medianMs: ms(median(unchanged.map(s => s.ms))), requests: median(unchanged.map(s => s.requests)), traffic }))
    const samples = []
    for (let i = 0; i < rounds; i++) {
        const [sender, receiver] = i % 2 ? [phone, home] : [home, phone]
        await Promise.all([home.presence('other'), phone.presence('other')])
        const n = i % last
        const chat = db.characters[n].chats[0]
        const data = 'sync-live-' + i
        const logs = trace ? ['home', 'phone'].map(n => path.join(root, n + '.log')) : []
        const marks = logs.map(log => fs.statSync(log).size)
        chat.message.push({ role: 'user', chatId: data, data, time: 1800000000000 + i })
        traffic = {}
        const written = time()
        await sender.chat(n, chat)
        const t = time()
        const reads = []
        let done = false
        // Keep one unrelated chat read in flight at most, including tail latency.
        const probe = async () => {
            do {
                const before = time()
                await receiver.chat(last)
                reads.push(ms(time() - before))
                await sleep(5)
            } while (!done)
        }
        const probing = probe()
        let report
        try {
            if (source) {
                await receiver.presence()
                const before = await sender.post('status')
                const offered = await sender.presence('other', { flushed: true, saved: true, sendOnly: true })
                assert.equal(offered.canSync, false, 'sender must not be writable')
                if (legacyStandby) {
                    await sleep(1200)
                    assert.notEqual((await receiver.chat(n)).message.at(-1).data, data)
                    await sender.presence()
                }
                while (time() - t < 12000) {
                    if ((await receiver.chat(n)).message.at(-1).data === data) break
                    await sleep(15)
                }
                const after = await sender.post('status')
                assert.equal(after.dataEpoch, before.dataEpoch, 'open chat must not be replaced')
                if (!legacyStandby) assert.equal(after.canSync, false)
            } else {
                await Promise.all([home.presence(), phone.presence()])
                report = await phone.post(syncPath, {})
            }
        } finally {
            done = true
        }
        const passMs = ms(time() - t)
        await probing
        const actual = (await receiver.chat(n)).message.at(-1).data
        if (actual !== data) {
            const source = (await sender.chat(n)).message.at(-1).data
            const status = await phone.post('status')
            console.error(JSON.stringify({ failedRound: i, ok: report?.ok, traffic, senderHasEdit: source === data, passMs,
                peers: status.peers.map(({ state, lastError }) => ({ state, lastError })) }))
            throw new Error('missed edit during pass ' + i)
        }
        const sample = { direction: i % 2 ? 'push' : 'pull', writeMs: ms(t - written), passMs, requests: total('requests'), bodyBytes: total('bytes'), maxReadMs: Math.max(...reads), traffic }
        if (trace) sample.laps = logs.map((log, i) => fs.readFileSync(log).subarray(marks[i]).toString().split(/\r?\n/)
            .filter(line => /\[(Sync|Read|Persist|Load)\]/.test(line)).map(line => line.replace(/^\[DEBUG\] /, '')))
        console.log(JSON.stringify(sample))
        samples.push(sample)
        if (source) await sleep(200) // let agreement/receipt finish before the reverse edit
    }
    if (process.argv.includes('--restart')) {
        if (lan) await home.post('lan', { enabled: false })
        await Promise.all(servers.map(s => s.stop()))
        // No ready screen or sync request on restart. Read each disk independently.
        for (const [exe, p, name] of [[peer, port, 'home'], [bin, port + 1, 'phone']]) {
            const device = await start(exe, p, name, true)
            for (let n = 0; n < Math.min(last, rounds); n++) {
                const actual = await device.chat(n)
                // The server omits undefined optional fields in a stored chat.
                // Compare every defined field and the complete message order.
                const expected = db.characters[n].chats[0].message.map(m =>
                    Object.fromEntries(Object.entries(m).filter(([, value]) => value !== undefined)))
                assert.deepEqual(actual.message, expected, name + ' persisted chat ' + n)
            }
            await servers.at(-1).stop()
        }
        console.log(JSON.stringify({ restarted: true, roomsVerifiedPerDevice: Math.min(last, rounds) }))
    }
    const summary = { rounds, rttMs: delay }
    for (const key of ['passMs', 'maxReadMs', 'bodyBytes', 'requests']) summary[key] = ms(median(samples.map(s => s[key])))
    console.log(JSON.stringify({ medians: summary, slowestReadMs: Math.max(...samples.map(s => s.maxReadMs)) }))
}

try {
    await run()
} catch (e) {
    console.error(e)
    process.exitCode = 1
} finally {
    proxy.close()
    proxy.closeAllConnections()
    await Promise.all(servers.map(s => s.stop()))
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
}
// startServer.stop races a shutdown deadline which can outlive both children.
process.exit(process.exitCode || 0)
