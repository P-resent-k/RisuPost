import { describe, expect, it, vi } from 'vitest'
import { createEmbeddingApis } from './pluginEmbedding'
import type { memoryVector } from 'src/ts/process/memory/hypamemory'

function setup() {
    const allowed = vi.fn(async () => true)
    const vectors: memoryVector[] = []
    const engine = {
        vectors,
        addText: vi.fn(async (texts: string[]) => {
            for (const content of texts) vectors.push({ content, embedding: [1, 0] })
        }),
        similaritySearchScored: vi.fn(async (query: string): Promise<[string, number][]> =>
            vectors.map(({ content }) => [content, query === content ? 1 : 0])),
    }
    const create = vi.fn(() => engine)
    const api = createEmbeddingApis(allowed, create)
    return { api, allowed, engine, create }
}

describe('V3 embedding consent', () => {
    it('does not start a model or send content on denial or empty input', async () => {
        const { api, allowed, create } = setup()
        allowed.mockResolvedValue(false)
        expect(await api.createEmbeddingIndex()).toBeNull()
        expect(await api.similaritySearchScored('private', ['private'])).toEqual([])
        allowed.mockResolvedValue(true)
        expect(await api.similaritySearchScored('query', [])).toEqual([])
        await expect(api.similaritySearchScored('query', [1 as never])).rejects.toThrow(TypeError)
        await expect(api.similaritySearchScored(null as never, ['one'])).rejects.toThrow(TypeError)
        expect(create).not.toHaveBeenCalled()
    })

    it('deduplicates documents and checks permission before sending the subsequent query', async () => {
        const { api, engine, allowed } = setup()
        allowed.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
        expect(await api.similaritySearchScored('query', ['a', 'b', 'a'])).toEqual([])
        expect(engine.addText).toHaveBeenCalledExactlyOnceWith(['a', 'b'])
        expect(engine.similaritySearchScored).not.toHaveBeenCalled()
    })

    it('awaits concurrent additions in order and keeps the host engine private', async () => {
        const { api, engine } = setup()
        const index = (await api.createEmbeddingIndex())!
        expect(Object.keys(index)).toEqual(['__classType'])
        expect(index.__classType).toBe('REMOTE_REQUIRED')
        expect(await index.similaritySearchScored('query')).toEqual([])
        const [, , ranked] = await Promise.all([
            index.addText(['a', 'a']), index.addText(['a', 'b']), index.similaritySearchScored('a'),
        ])
        expect(engine.addText.mock.calls).toEqual([[['a']], [['b']]])
        expect(ranked).toEqual([['a', 1], ['b', 0]])
    })

    it('honors resets on a previously authorized index', async () => {
        const { api, engine, allowed } = setup()
        const index = (await api.createEmbeddingIndex())!
        await index.addText(['a'])
        allowed.mockResolvedValue(false)
        await index.addText(['b'])
        expect(await index.similaritySearchScored('a')).toEqual([])
        expect(engine.addText).toHaveBeenCalledTimes(1)
        expect(engine.similaritySearchScored).not.toHaveBeenCalled()
        allowed.mockResolvedValue(true)
        expect(await index.similaritySearchScored('a')).toEqual([['a', 1]])
    })

    it('recovers from partial provider failures without re-adding cached vectors', async () => {
        const { api, engine } = setup()
        const index = (await api.createEmbeddingIndex())!
        engine.addText.mockImplementationOnce(async () => {
            engine.vectors.push({ content: 'a', embedding: [1, 0] })
            throw new Error('offline')
        })
        await expect(index.addText(['a', 'b'])).rejects.toThrow('offline')
        await expect(index.addText([null as never])).rejects.toThrow(TypeError)
        await index.addText(['a', 'b'])
        expect(engine.addText.mock.calls).toEqual([[['a', 'b']], [['b']]])
        expect(await index.similaritySearchScored('b')).toEqual([['a', 0], ['b', 1]])
    })
})
