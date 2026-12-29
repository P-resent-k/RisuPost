import { unzipSync } from 'fflate'
import type { ImportBytes } from '../importFiles'

/** JSON is shared with character cards. Look at the exported theme fields,
 * not just a filename suffix or a generic 'name' or 'theme' property. */
export function isThemeDocument(value: unknown): value is Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false
    const p = value as Record<string, unknown>
    if (p.spec || p.char_name || p.first_mes || p.firstMessage || p.promptTemplate || p.type === 'risuChat') return false
    return typeof p.customCSS === 'string' || typeof p.newUiNavigation === 'string' ||
        (typeof p.theme === 'string' && ('guiHTML' in p || 'textTheme' in p || 'colorSchemeName' in p)) ||
        (!!p.colorScheme && typeof p.colorScheme === 'object' && !Array.isArray(p.colorScheme) && ('name' in p || 'colorSchemeName' in p))
}

const maxPackBytes = 64 * 1024 * 1024
const isThemeEntry = (path: string) => !/(^|\/)(?:__MACOSX|[.][^/]*)\//.test(path) && /(^|\/)[^/.][^/]*\.risutheme$/i.test(path)

/** No paths are written. Ignore unrelated files (README, previews, etc).
 * Check archive declarations before asking the decoder for any theme bytes. */
export function themeEntries(file: ImportBytes): ImportBytes[] {
    if (!/\.zip$/i.test(file.name)) return [file]
    if (file.data.length > maxPackBytes) throw Error('Theme ZIP exceeds 64 MiB')
    let size = 0, count = 0
    const entries = unzipSync(file.data, { filter(entry) {
        if (!isThemeEntry(entry.name)) return false
        size += entry.originalSize
        if (++count > 256 || size > maxPackBytes) throw Error('Theme ZIP exceeds 256 presets or 64 MiB')
        return true
    } })
    const result = Object.entries(entries).map(([name, data]) => ({ name, data }))
    if (!result.length) throw Error('No .risutheme files in ZIP')
    return result
}

export async function isDroppedTheme(file: File) {
    if (file.size > maxPackBytes) return false
    try {
        if (/\.json$/i.test(file.name)) return isThemeDocument(JSON.parse(await file.text()))
        if (/\.zip$/i.test(file.name)) {
            let found = false
            unzipSync(new Uint8Array(await file.arrayBuffer()), { filter(entry) {
                if (isThemeEntry(entry.name)) found = true
                return false
            } })
            return found
        }
    } catch { /* Unknown JSON and ZIP files keep their existing dispatch. */ }
    return false
}
