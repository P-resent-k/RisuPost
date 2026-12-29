// Offline counterpart of downloadThemePreset('risutheme') in src/ts/storage/presets.ts.
// v1 is a public exchange format. Theme files must contain display data only.
import { readFileSync } from 'node:fs'
import { webcrypto } from 'node:crypto'
import { pack } from 'msgpackr'
import { compressSync } from 'fflate'

const encodeMap = readFileSync(new URL('../src/ts/rpack/rpack_map.bin', import.meta.url)).subarray(0, 256)

export async function packTheme(preset) {
    const { subtle } = webcrypto
    const raw = await subtle.digest('SHA-256', new TextEncoder().encode('risutheme'))
    const key = await subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt'])
    const data = await subtle.encrypt({ name: 'AES-GCM', iv: new Uint8Array(12) }, key, pack(preset))
    const envelope = pack({ presetVersion: 1, type: 'theme', preset: new Uint8Array(data) })
    return compressSync(envelope, { mtime: 0 }).map(byte => encodeMap[byte])
}
