/** User-wide style library. This format deliberately cannot store a cast,
 * provider, reference image, or an automatic-generation preference. */
export type TagPreset = { name:string, tags:string }
export const maxTagLength = 1600
const format = 'risupost-art-tags'

export function tagPresets(input: unknown): TagPreset[] {
    if (!Array.isArray(input)) return []
    const seen = new Set<string>()
    return input.flatMap(value => {
        if (typeof value?.name !== 'string' || typeof value.tags !== 'string') return []
        const name = value.name.trim()
        const tags = value.tags.trim()
        if (!name || name.length > 60 || seen.has(name) || !tags || tags.length > maxTagLength) return []
        seen.add(name)
        return [{ name,tags }]
    })
}

export function tagFile(presets: TagPreset[]) {
    return JSON.stringify({ format,version:1,presets:tagPresets(presets) },null,2)
}

export function readTagFile(text: string) {
    if (text.length > 2 * 1024 * 1024) return []
    try {
        const doc = JSON.parse(text)
        if (doc?.format === format && doc.version === 1) return tagPresets(doc.presets)
    } catch { /* reported by the batch importer */ }
    return []
}

/** Imported files never overwrite local edits. Reimporting the same
 * name and content is idempotent. */
export function mergeTagFiles(current: TagPreset[], incoming: TagPreset[]) {
    const next = tagPresets(current)
    const names = new Map(next.map(p => [p.name,p.tags]))
    for (const p of tagPresets(incoming)) {
        let name = p.name
        let suffix = 2
        while (names.has(name) && names.get(name) !== p.tags) name = p.name.slice(0,48) + ' (' + suffix++ + ')'
        if (names.get(name) === p.tags) continue
        next.push({ name,tags:p.tags })
        names.set(name,p.tags)
    }
    return next
}
