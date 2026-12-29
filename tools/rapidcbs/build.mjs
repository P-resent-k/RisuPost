// SPDX-License-Identifier: GPL-3.0-or-later
// Rebuild the default engine. Normal app builds use the checked-in artifact.
// An existing upstream git mirror may be provided for offline builds.
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../..')
const upstream = process.env.RAPIDCBS_SOURCE || 'https://github.com/panpka/rapidcbs.git'
const rev = 'c366d2839b00ada0d413c44c108cab45a274e377'
const cache = join(root, 'node_modules/.cache')
mkdirSync(cache, { recursive: true })
const base = realpathSync(cache)
const dir = mkdtempSync(join(base, 'rapidcbs-build-'))
const target = join(base, 'rapidcbs-target')
const run = (program, args, env = process.env) => execFileSync(program, args, { cwd: dir, stdio: 'inherit', env })
try {
    run('git', ['-c', 'advice.detachedHead=false', 'clone', '-c', 'core.autocrlf=false',
        '--depth', '1', '--no-local', '--branch', 'v0.3.2', '--single-branch', '--', upstream, '.'])
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim()
    if (commit !== rev) throw Error('Unexpected RapidCBS revision ' + commit)
    run('git', ['apply', '--whitespace=error-all', join(here, 'engine.patch')])
    copyFileSync(join(here, 'indexed.rs'), join(dir, 'src/engine/indexed.rs'))
    const rustflags = ['-C', 'target-feature=+simd128', '--remap-path-prefix=' + dir + '=/rapidcbs',
        '--remap-path-prefix=' + homedir() + '=/home/builder']
    run('cargo', ['build', '--package', 'risu-sdk', '--target', 'wasm32-unknown-unknown',
        '--release', '--locked', '--target-dir', target],
        { ...process.env, CARGO_ENCODED_RUSTFLAGS: rustflags.join('\x1f') })
    const output = join(root, 'src/ts/parser/rapid/rcbs2.wasm')
    const artifact = join(target, 'wasm32-unknown-unknown/release/rcbs.wasm')
    const bytes = readFileSync(artifact)
    const names = new Set(WebAssembly.Module.exports(new WebAssembly.Module(bytes)).map(x => x.name))
    for (const name of ['memory', 'render', 'src_buf', 'ctx_buf', 'out_len', 'out_ptr']) {
        if (!names.has(name)) throw Error('Missing export ' + name)
    }
    if (process.argv.includes('--check')) {
        if (!bytes.equals(readFileSync(output))) throw Error('RapidCBS 2.0 binary does not match source and toolchain')
    } else {
        mkdirSync(dirname(output), { recursive: true })
        copyFileSync(artifact, output)
    }
    console.log('Verified ' + basename(output) + ' (' + bytes.length + ' bytes)')
} finally {
    if (dirname(realpathSync(dir)) === base && basename(dir).startsWith('rapidcbs-build-')) {
        rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
    }
}
