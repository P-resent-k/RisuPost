// Exercises the selective import path against a disposable server and
// loopback account service. Does not read user data, tokens or real accounts.
import { createServer } from 'node:http'
import { strict as assert } from 'node:assert'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { args, startServer, shellLogin, packr, RISUSAVE_MAGIC } from './bench-lib.mjs'

const { opt } = args()
const port = Number(opt('port', 17873))
const temp = await mkdtemp(join(tmpdir(), 'risupost-account-test-'))
const key = 'database/database.bin'
const bytes = Buffer.concat([RISUSAVE_MAGIC, packr().pack({ characters: [] })])
const received = []
const account = createServer((req, res) => {
    received.push({
        path: req.url,
        method: req.method,
        key: req.headers['x-risu-key'],
        auth: req.headers['x-risu-auth']
    })
    if (req.headers['x-risu-auth'] !== 'test-session') {
        res.writeHead(403)
        res.end()
        return
    }
    if (req.headers['x-risu-key'] === 'assets/missing.png') {
        res.writeHead(204)
        res.end()
        return
    }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream' })
    res.end(bytes)
})
let app
try {
    account.listen(0, '127.0.0.1')
    await once(account, 'listening')
    app = await startServer({
        port,
        data: temp,
        appRoot: resolve(opt('app', '.')),
        extraEnv: {
            POCKETRISU_RISU_ACCOUNT_URL: 'http://127.0.0.1:' + account.address().port,
            POCKETRISU_RISU_ACCOUNT_GAP_MS: '10'
        }
    })
    const auth = await shellLogin(port, app.shellToken)
    const call = (key, token = 'test-session') =>
        fetch('http://127.0.0.1:' + port + '/api/risu-account/transfer', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'risu-auth': auth },
            body: JSON.stringify({ token, key })
        })
    const db = await call(key)
    if (!db.ok) throw Error('Read failed ' + db.status + ' ' + (await db.text()).slice(0, 180))
    assert.equal(db.headers.get('cache-control'), 'no-store')
    assert.deepEqual(Buffer.from(await db.arrayBuffer()), bytes)
    assert.equal(received[0].method, 'GET')
    assert.equal(received[0].key, key)
    assert.match(received[0].path, new RegExp('^/api/account/read/' + Buffer.from(key).toString('hex') + '(?:%7C|[|])'))
    assert.equal((await call('assets/missing.png')).status, 204)
    assert.equal((await call('assets/' + '0'.repeat(64) + '.webp')).status, 422)
    const remote = await call('remotes/selected.local.bin')
    assert.equal(remote.status, 200)
    assert.deepEqual(Buffer.from(await remote.arrayBuffer()), bytes)
    assert.equal(received.length, 4)
    assert.equal((await call('plugins/plugin.js')).status, 400)
    assert.equal(received.length, 4)
    assert.equal((await call(key, 'expired-session')).ok, false)
    assert.deepEqual(
        received.map((r) => r.auth),
        ['test-session', 'test-session', 'test-session', 'test-session', 'expired-session']
    )
    console.log('Loopback selective account reads, missing file, hash check and expired session passed')
} finally {
    account.closeAllConnections()
    account.close()
    await app?.stop()
    await rm(temp, { recursive: true, force: true, maxRetries: 3 })
}
