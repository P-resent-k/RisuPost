import type { HypaProcesser } from 'src/ts/process/memory/hypamemory'

type Engine = Pick<HypaProcesser, 'addText' | 'similaritySearchScored' | 'vectors'>
type Check = () => Promise<boolean>

function uniqueTexts(texts: string[]): string[] {
    if (!Array.isArray(texts)) throw new TypeError('Expected an array of strings')
    const unique = new Set<string>()
    for (const text of texts) {
        if (typeof text !== 'string') throw new TypeError('Expected an array of strings')
        unique.add(text)
    }
    return [...unique]
}

// Only these two methods cross the sandbox bridge. Keep the model, vectors
// and permission check on the host, including when a grant is reset.
class EmbeddingIndex {
    readonly __classType = 'REMOTE_REQUIRED' as const
    #engine: Engine
    #allowed: Check
    #added = new Set<string>()
    #pending = Promise.resolve()

    constructor(engine: Engine, allowed: Check) {
        this.#engine = engine
        this.#allowed = allowed
    }

    addText(texts: string[]): Promise<void> {
        const add = this.#pending.then(async () => {
            if (!await this.#allowed()) return
            const next = uniqueTexts(texts).filter(text => !this.#added.has(text))
            if (!next.length) return
            try {
                await this.#engine.addText(next)
                for (const text of next) this.#added.add(text)
            } catch (error) {
                // Cached vectors may already have been added before a provider
                // failed. A retry should add only the still-missing documents.
                for (const vector of this.#engine.vectors) this.#added.add(vector.content)
                throw error
            }
        })
        this.#pending = add.catch(() => {})
        return add
    }

    async similaritySearchScored(query: string): Promise<[string, number][]> {
        await this.#pending
        if (!await this.#allowed()) return []
        if (typeof query !== 'string') throw new TypeError('query must be a string')
        if (!this.#added.size) return []
        return this.#engine.similaritySearchScored(query)
    }
}

export function createEmbeddingApis(allowed: Check, createEngine: () => Engine) {
    return {
        async similaritySearchScored(query: string, documents: string[]): Promise<[string, number][]> {
            if (!await allowed()) return []
            if (typeof query !== 'string') throw new TypeError('query must be a string')
            const texts = uniqueTexts(documents)
            if (!texts.length) return []
            const engine = createEngine()
            await engine.addText(texts)
            if (!await allowed()) return []
            return engine.similaritySearchScored(query)
        },
        async createEmbeddingIndex() {
            if (!await allowed()) return null
            return new EmbeddingIndex(createEngine(), allowed)
        },
    }
}
