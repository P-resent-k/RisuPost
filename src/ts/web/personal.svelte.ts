import { parseSemver } from '../native/appUpdateModel'

// Only the authenticated personal web host sets these headers. In particular,
// a plain browser can also be using a phone, the dev server or the offline app.
export const webSession = $state({ personal: false, version: '', arch: '' })

export function webHostInfo(headers: Headers | undefined) {
    const personal = headers?.get?.('x-risupost-web') === '1'
    const version = personal && headers?.get?.('x-risupost-web-version') || ''
    const arch = personal && headers?.get?.('x-risupost-web-arch') || ''
    return {
        personal,
        version: version.length <= 64 && parseSemver(version) ? version.replace(/^v/, '') : '',
        arch: arch === 'aarch64' ? 'ARM64' : arch === 'x86_64' ? 'x64' : /^[a-z0-9_]{1,24}$/.test(arch) ? arch : '',
    }
}
