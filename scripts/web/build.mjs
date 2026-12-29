// Build only a public, static app. No native tokens, server data, test
// bridges, repository artifacts or source maps enter the Pages directory.
import { build } from 'vite'
import { gzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { readdir, readFile, writeFile, unlink, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { collectBundleChunkSets, isCoreOfflineAsset } from './bundle-policy.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
process.chdir(root)
const base = '/RisuPost/app/'
const test = process.argv.includes('--test')
const out = path.join(root, test ? 'dist-web-test' : 'dist-web')
process.env.VITE_RISUPOST_STANDALONE = '1'
process.env.VITE_RISUPOST_TEST_HOOKS = test ? '1' : '0'
process.env.RISUPOST_BUNDLE_YUMI = '0'
process.env.TAURI_ENV_DEBUG = 'false'
const result = await build({ base, envDir: false, build: { outDir: out, emptyOutDir: true, sourcemap: false } })
const output = (Array.isArray(result) ? result : [result]).flatMap(r => r.output)
const { mandatory, lazyLangFiles } = collectBundleChunkSets(output)
const manifest = JSON.parse(await readFile(path.join(out, 'manifest.json'), 'utf8'))
delete manifest.file_handlers
Object.assign(manifest, { scope: './', id: './', start_url: './', name: 'RisuPost', display: 'standalone' })
await writeFile(path.join(out, 'manifest.json'), JSON.stringify(manifest))
await unlink(path.join(out, 'sw.js'))
const digest = data => createHash('sha256').update(data).digest('hex')
const assets = {}
const core = []
const fragments = []
const lengths = {}
let total = 0, offline = 0, mandatoryJs = 0, mandatoryJsGzip = 0, lazyLangBytes = 0, lazyLangGzip = 0
for (const rel of (await readdir(out, { recursive: true })).sort()) {
    const file = path.join(out, rel)
    const name = rel.replaceAll('\\','/')
    const info = await stat(file)
    if (!info.isFile()) continue
    if (name.endsWith('.map') || name.startsWith('.') || /(?:^|\/)(?:save|\.env|\.git|RisuPost_Data)(?:\/|$)/i.test(name) ||
        !test && /\btestHooks-/.test(name)) throw Error('Unexpected output ' + name)
    if (info.size > 95_000_000) throw Error('Large artifact ' + name)
    const bytes = await readFile(file)
    if (!test && name.endsWith('.js') && bytes.includes('__risupostTest')) throw Error('Test hook in ' + name)
    assets[name] = digest(bytes)
    total += bytes.length
    if (mandatory.has(name)) {
        mandatoryJs += bytes.length
        mandatoryJsGzip += gzipSync(bytes).length
    } else if (lazyLangFiles.has(name)) {
        lazyLangBytes += bytes.length
        lazyLangGzip += gzipSync(bytes).length
    }
    // Keep the app, the default CBS engine and its display worker available
    // on the first offline launch.
    // Tokenizers, ML runtimes and advanced editors are cached on first use.
    // On-demand language packs stay out of `mandatory` (deferred at boot)
    // while remaining in `core` so offline relaunch and language switching work.
    if (isCoreOfflineAsset(name, mandatory, lazyLangFiles)) {
        core.push(name)
        offline += bytes.length
        // Avoid hundreds of round trips for tiny chunks on mobile. The
        // browser still requests normal modules. The worker can fill their
        // cache entries from one compressed archive on its first install.
        if (bytes.length <= 65536 && /\.(js|css|woff2)$/.test(name)) {
            fragments.push(bytes)
            lengths[name] = bytes.length
        }
    }
}
const engine = core.find(name => /^assets\/rapidEngine-[\w-]+\.js$/.test(name))
if (!engine || !(await readFile(path.join(out, 'index.html'), 'utf8')).includes(`name="risupost-rapid-engine" content="${engine}"`)) {
    throw Error('Missing CBS engine loader or recovery URL in offline install')
}
if (!core.some(name => /^assets\/rcbs2-[\w-]+\.wasm$/.test(name)) ||
    !core.some(name => /^assets\/display\.worker-[\w-]+\.js$/.test(name))) {
    throw Error('Missing default PostCBS engine or display worker in offline install')
}
const packed = gzipSync(Buffer.concat(fragments), { level: 9 })
const fingerprint = digest(packed)
const pack = { name: 'offline-' + fingerprint.slice(0, 18) + '.bin', lengths }
assets[pack.name] = fingerprint
await writeFile(path.join(out, pack.name), packed)
total += packed.byteLength
const template = await readFile(new URL('./service-worker.js', import.meta.url), 'utf8')
const version = digest(template + JSON.stringify(assets) + JSON.stringify(core)).slice(0,20)
await writeFile(path.join(out, 'app-worker.js'),
    'const version = ' + JSON.stringify(version) + ', files = ' + JSON.stringify(assets) + ', core = ' + JSON.stringify(core) + ';\nconst pack = ' + JSON.stringify(pack) + ';\n' + template)
console.log('RisuPost web', { path: out, version, test, total, offline, mandatoryCount: mandatory.size, mandatoryJs, mandatoryJsGzip, lazyLangCount: lazyLangFiles.size, lazyLangBytes, lazyLangGzip, count: Object.keys(assets).length, core: core.length, combined: fragments.length, packed: packed.length })
