import { trimAssetName } from '../storage/assetNameLocalResolver'
import { WeightedCache } from '../weightedCache'
import { performanceFeatures } from '../performanceOptions'

export type AssetMatch = { srcPaths: string[], ext?: string }
type AssetList = readonly (readonly string[])[]

// One row per query, reused for every candidate. As in the old full matrix,
// comparison is by UTF-16 code unit, including for non-BMP asset names.
function distancesFrom(name: string) {
    let row: Uint32Array
    return (candidate: string, limit: number) => {
        if (Math.abs(name.length - candidate.length) > limit) return Infinity
        if (candidate === name) return 0
        if (limit < 1) return Infinity
        if (!name.length || !candidate.length) return name.length + candidate.length
        row ??= new Uint32Array(name.length + 1)
        for (let j = 0; j <= name.length; j++) row[j] = j
        for (let i = 1; i <= candidate.length; i++) {
            let diagonal = row[0]
            let minimum = row[0] = i
            const code = candidate.charCodeAt(i - 1)
            for (let j = 1; j <= name.length; j++) {
                const above = row[j]
                row[j] = Math.min(above + 1, row[j - 1] + 1,
                    diagonal + Number(name.charCodeAt(j - 1) !== code))
                minimum = Math.min(minimum, row[j])
                diagonal = above
            }
            if (minimum > limit) return Infinity
        }
        return row[name.length]
    }
}

export function getDistance(a: string, b: string) {
    return distancesFrom(a)(b, Infinity)
}

// One instance per revision of the character and ordered active module lists.
// The results hold paths, never blob URLs or the per-message random selection.
export class InlineAssetIndex {
    private exact = new Map<string, AssetMatch>()
    private directNames: number
    private trimmed?: Array<{ key: string, match: AssetMatch }>
    private fuzzy = new WeightedCache<AssetMatch | null>(128 * 1024, 512, () => 64)
    private images?: {
        duplicates: Map<string, string>
        first: Map<string, string>
        fuzzy: WeightedCache<string | null>
    }

    constructor(private character: AssetList, private modules: AssetList) {
        this.add(character)
        this.directNames = this.exact.size
        this.add(modules)
    }

    private add(items: AssetList) {
        for (const [name, path, ext] of items) {
            const key = name.toLocaleLowerCase()
            const existing = this.exact.get(key)
            if (!existing) this.exact.set(key, { srcPaths: [path], ext })
            else if (existing.ext === ext) existing.srcPaths.push(path)
        }
    }

    clearDerived() {
        this.trimmed = undefined
        this.images = undefined
        this.fuzzy.clear()
    }

    exactMatch(name: string) {
        return this.exact.get(name)
    }

    closestMatch(name: string, maxDifference: number): AssetMatch | null {
        // Narrower settings must not reuse an old hit, nor wider ones a miss.
        const key = maxDifference + '|' + name
        const cached = this.fuzzy.get(key)
        if (cached !== undefined) return cached
        if (!this.trimmed) {
            this.trimmed = []
            for (const [candidate, match] of this.exact) {
                // Modules participate in exact matches only for {{img::...}}.
                if (this.trimmed.length === this.directNames) break
                this.trimmed.push({ key: trimAssetName(candidate), match })
            }
        }
        const distance = distancesFrom(trimAssetName(name))
        let best: AssetMatch | null = null
        let limit = Math.floor(maxDifference)
        if (Number.isNaN(limit)) limit = Infinity
        for (const candidate of this.trimmed) {
            const diff = distance(candidate.key, limit)
            if (diff === Infinity || diff > limit) continue
            // Preserve the first file on a fuzzy tie. Never replace the exact
            // entry: it can contain several files selected by the chat id.
            best = { srcPaths: [candidate.match.srcPaths[0]], ext: candidate.match.ext }
            if (!diff) break
            limit = diff - 1
        }
        if (performanceFeatures.cacheAssetMatches) this.fuzzy.set(key, best)
        return best
    }

    // The beta <img src> path historically scans modules before character
    // files, taking the *last* exact match but the *first* distance tie.
    private imageIndex() {
        if (!this.images) {
            const duplicates = new Map<string, string>()
            const first = new Map<string, string>()
            for (const list of [this.modules, this.character]) {
                for (const [raw, path] of list) {
                    const name = raw.toLocaleLowerCase()
                    if (first.has(name)) duplicates.set(name, path)
                    else first.set(name, path)
                }
            }
            this.images = { duplicates, first, fuzzy: new WeightedCache(64 * 1024, 512, () => 16) }
        }
        return this.images
    }

    forImages() {
        // Capture names and paths before the caller awaits lazy manifests.
        this.imageIndex()
        return this
    }

    exactImage(name: string) {
        const { duplicates, first } = this.imageIndex()
        return duplicates.get(name) ?? first.get(name)
    }

    closestImage(name: string): string | null {
        const { first, fuzzy } = this.imageIndex()
        const cached = fuzzy.get(name)
        if (cached !== undefined) return cached
        const dot = name.lastIndexOf('.')
        const prefix = dot > 0 ? name.substring(0, dot) : ''
        const distance = distancesFrom(name)
        let limit = 999
        let best: string | null = null
        for (const [candidate, path] of first) {
            if (!candidate.startsWith(prefix)) continue
            const diff = distance(candidate, limit)
            if (diff > limit) continue
            best = path
            if (!diff) break
            limit = diff - 1
        }
        if (performanceFeatures.cacheAssetMatches) fuzzy.set(name, best)
        return best
    }
}
