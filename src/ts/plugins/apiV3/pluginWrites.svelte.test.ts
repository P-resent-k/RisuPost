import { describe, expect, it, vi } from 'vitest'
import { createPluginWriter } from './pluginWrites.svelte'
import { buildPermissionAnswer, createPluginPermissionGate, type PluginPermissionPrompt } from './pluginPermissionCache'

function setup(during: (p: PluginPermissionPrompt) => void = () => {}, denied = new Set<string>()) {
    const prompt = vi.fn(async (p: PluginPermissionPrompt) => {
        during(p)
        return buildPermissionAnswer(p.items(), 'selected', denied)
    })
    const gate = createPluginPermissionGate({
        read: async () => null, write: async () => {}, remove: async () => {},
        prompt, batchDelayMs: 0, onDenied: async () => {},
    })
    let active = true
    const changed = vi.fn()
    const writer = createPluginWriter((...args) => gate.request('A', 'a', ...args), () => active, changed)
    return { writer, prompt, gate, changed, close: () => { active = false } }
}

describe('plugin write consent', () => {
    it('applies an unchanged first write and avoids further snapshots after approval', async () => {
        const { writer, prompt } = setup()
        const actor = $state({ name: 'Alice', chats: [{ message: ['old'] }] })
        const target = vi.fn(() => actor)
        const set = writer.setter(target, (name: string) => { actor.name = name })
        await set('one')
        expect(actor.name).toBe('one')
        target.mockClear()
        await set('two')
        expect(actor.name).toBe('two')
        expect(prompt).toHaveBeenCalledOnce()
        expect(target).not.toHaveBeenCalled()
    })

    it('protects a streamed message while allowing a retry with fresh data', async () => {
        const chat = $state({ message: [{ data: 'first' }] })
        const { writer, changed } = setup(() => { chat.message[0].data += ' and second' })
        const write = vi.fn()
        const set = writer.setter(() => chat, write)
        await expect(set()).rejects.toThrow('Read the data again')
        expect(write).not.toHaveBeenCalled()
        expect(changed).toHaveBeenCalledOnce()
        expect(chat.message[0].data).toBe('first and second')
        await set()
        expect(write).toHaveBeenCalledOnce()
    })

    it('coalesces a read test and write in one prompt and requires both', async () => {
        const { writer, prompt } = setup(undefined, new Set(['a_db']))
        const write = vi.fn(() => true)
        expect(await writer.run(() => 42, write, false, true)).toBe(false)
        expect(write).not.toHaveBeenCalled()
        expect(prompt).toHaveBeenCalledOnce()
        expect(prompt.mock.calls[0][0].items().map(item => item.permission)).toEqual(['dbWrite', 'db'])
        expect(await writer.run(() => 42, write, false)).toBe(true)
    })

    it('does not apply an old sandbox request after it closes', async () => {
        const { writer, close } = setup(() => close())
        const write = vi.fn()
        await writer.setter(() => 'saved', write)()
        expect(write).not.toHaveBeenCalled()
    })

    it('refuses stale coalesced writes, including one sharing an explicit permission check', async () => {
        let current = 1
        const { writer, gate, prompt } = setup(() => { current++ })
        const write = vi.fn()
        const calls = [gate.request('A', 'a', 'dbWrite'), ...[1, 2].map(() => writer.setter(() => current, write)())]
        const results = await Promise.allSettled(calls)
        expect(results.map(r => r.status)).toEqual(['fulfilled', 'rejected', 'rejected'])
        expect(write).not.toHaveBeenCalled()
        expect(prompt).toHaveBeenCalledOnce()
    })
})
