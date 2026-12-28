// Exercise the real collection, budget trim, assembly and final token check.
// The binding cases use the model catalog and the real image cost calculation.
import { beforeEach, expect, it, vi } from 'vitest'
import type { MultiModal, OpenAIChat } from '../index.svelte'
import type { SendContext } from './context'
import { sendPrepareChat, sendResolveTarget } from './setup'
import { toAdapterMessage } from '../request/modelPresetMessages'
import { emptyModelBinding } from '../../preset/types'
import { ChatTokenizer } from '../../tokenizer'
import { sendCollectMessages } from './prompt'
import { sendMemory } from './memory'
import { sendAssemblePrompt, sendTokenBudget } from './assemble'

const f = vi.hoisted(() => ({
    db: { bias: [], formatingOrder: ['chats', 'lastChat'], groupTemplate: '<bot>{{slot}}</bot>',
        aiModel: 'gpt35', maxContext: 100, maxResponse: 0, gptVisionQuality: 'high', statics: { messages: 0 },
        modelPresets: [] as unknown[], modelRotation: { enabled: false, models: ['gpt4o', 'gpt35'] },
        promptSettings: { trimStartNewChat: true, sendName: false, maxThoughtTagDepth: -1 } },
    actor: undefined as unknown,
    pinned: undefined as string | undefined,
    examples: [] as OpenAIChat[],
    vision: true,
    editprocess: new Set<unknown>(),
    read: vi.fn(),
    batch: vi.fn(),
    caption: vi.fn(),
    editRequest: vi.fn(),
    trigger: vi.fn(),
}))
vi.mock('../../plugins/pluginRegistry', () => ({ pluginV2: { editprocess: f.editprocess, replacerbeforeRequest: new Set(), providerOptions: new Map() } }))
vi.mock('../../stores.svelte', () => ({ DBState: { db: f.db } }))
vi.mock('../../model/modellist', async () => {
    const { LLMFormat, LLMFlags, LLMTokenizer } = await import('../../model/types')
    const { OpenAIModels } = await import('../../model/providers/openai')
    return {
        LLMFlags, LLMFormat, LLMTokenizer,
        getModelInfo: (id: string) => OpenAIModels.find(m => m.id === id) ??
            { flags: f.vision ? [LLMFlags.hasImageInput] : [], format: id.startsWith('pluginmodel:::') ? LLMFormat.Plugin : 0 },
    }
})
vi.mock('../files/inlays', async importOriginal => ({
    ...await importOriginal<typeof import('../files/inlays')>(), getInlayAsset: f.read, getInlayInfosBatch: f.batch,
}))
vi.mock('../files/inlayMeta', () => ({ getInlayMeta: vi.fn() }))
vi.mock('../../storage/forageStorage', () => ({ forageStorage: {} }))
vi.mock('../../storage/persistentKv', () => ({}))
vi.mock('../../media', () => ({}))
vi.mock('../../memoryTrim', () => ({ registerMemoryTrimHook: vi.fn() }))
vi.mock('../../alert', () => ({}))
vi.mock('../../parser/assetListHydration', () => ({}))
vi.mock('../../parser/parser.svelte', () => ({}))
vi.mock('../../chatTools/rpgStateSnapshots', () => ({}))
vi.mock('../models/local', () => ({}))
vi.mock('../generationPin', () => ({
    pinnedMainModel: () => f.pinned,
    setSendMainModel: (_: unknown, model: string) => { f.pinned = model },
}))
vi.mock('./writers', () => ({ sendStartTarget: () => ({ charIndex: 0, chatIndex: 0 }), characterAt: () => f.actor }))
// For the binding tests only, keep the real ChatTokenizer and count one
// token per character instead of loading the two large vocabularies.
vi.mock('@dqbd/tiktoken', () => ({ Tiktoken: class { encode(text: string) { return new Uint32Array(text.length) } } }))
vi.mock('@dqbd/tiktoken/encoders/cl100k_base.json', () => ({ bpe_ranks: '', special_tokens: {}, pat_str: '' }))
vi.mock('src/etc/o200k_base.json', () => ({ bpe_ranks: '', special_tokens: {}, pat_str: '' }))
vi.mock('../transformers', () => ({ runImageEmbedding: f.caption }))
vi.mock('../exampleMessages', () => ({ exampleMessage: () => structuredClone(f.examples) }))
vi.mock('../scripts', () => ({
    risuChatParser: (s: string) => s,
    processScript: (_: unknown, s: string) => s,
    processScriptFull: (_: unknown, data: string) => ({ data }),
}))
vi.mock('../triggers', () => ({ runTrigger: f.trigger }))
vi.mock('../scriptings', () => ({ runLuaEditTrigger: f.editRequest }))
vi.mock('../memory/memoryPresets', () => ({ getResolvedMemoryPreset: () => null }))
vi.mock('../memory/recallProfiles', () => ({ recallMode: () => null }))
vi.mock('../memory/historyOrigins', () => ({}))
vi.mock('../memory/hypav3', () => ({}))
vi.mock('../memory/semantic/client', () => ({}))
vi.mock('../memory/recallTrace', () => ({}))
vi.mock('../modules', () => ({ getModules: () => [], getModuleAssets: () => [] }))
vi.mock('../generationState', () => ({ onDatabaseRebased: vi.fn() }))
vi.mock('../request/pendingSends', () => ({ clearPendingSend: vi.fn() }))
vi.mock('../embedding/addinfo', () => ({}))
vi.mock('../lorebook.svelte', () => ({}))
vi.mock('../models/modelString', () => ({ getGenerationModelString: () => 'model' }))
vi.mock('../../util', () => ({ getUserName: () => 'user' }))
vi.mock('../../parser/chatML', () => ({}))
vi.mock('./helpers.svelte', () => ({}))
vi.mock('../../gui/yieldTask', () => ({ yieldTask: async () => undefined }))
vi.mock('../../debug/promptInspector.svelte', () => ({ finishPromptTrace: vi.fn(), isPromptTraceDetailed: () => false }))
vi.mock('../../globalApi.svelte', () => ({ readImage: async () => Buffer.from('asset') }))
vi.mock('../../storage/database.svelte', () => ({ normalizeChat: (chat: unknown) => chat, getDatabase: () => f.db }))
vi.mock('../../../lang', () => ({ language: { errors: { toomuchtoken: 'budget' } } }))

const image = (id: string, width = 64) => ({ type: 'image', width, height: 32, data: 'data:' + id })
const sidecars = (ids: string[]) => Object.fromEntries(ids.map(id => [id, { type: 'image', width: 64, height: 32 }]))
beforeEach(() => {
    f.vision = true
    f.db.aiModel = 'gpt35'
    f.db.modelPresets = []
    f.db.modelRotation.enabled = false
    f.pinned = undefined
    f.examples = []
    f.editprocess.clear()
    f.trigger.mockReset().mockResolvedValue(null)
    Object.assign(f.db.promptSettings, { trimStartNewChat: true, sendName: false, maxThoughtTagDepth: -1 })
    f.read.mockReset().mockImplementation(async (id: string) => image(id))
    f.batch.mockReset().mockImplementation(async (ids: string[]) => sidecars(ids))
    f.caption.mockReset().mockResolvedValue([{ generated_text: 'caption' }])
    f.editRequest.mockReset().mockImplementation(async (_: unknown, _mode: string, data: OpenAIChat[]) => data)
})

function context(lines: string[], max = 8192) {
    const char = { chaId: 'c', bias: [], name: 'bot', firstMessage: 'hello', additionalAssets: [['scene', 'file']] }
    const currentChat = { id: 'room', firstMessageDisabled: true, fmIndex: -1,
        message: lines.map((data, i) => ({ data, role: 'user', chatId: 'm' + i })) }
    const abort = new AbortController()
    const tokenizeMultiModal = (part: MultiModal) => part.width === 1024 ? 172 : 87
    const ctx = {
        currentChar: char, nowChatroom: char, currentChat, mainModel: 'gpt-test',
        stageTimings: { stage1Start: 0 }, lorepmt: { actives: [] },
        currentTokens: 0, maxContextTokens: max, maxResponseTokens: 0, arg: {},
        unformated: { chats: [], lastChat: [], postEverything: [] },
        abortSignal: abort.signal, ownTarget: () => ({ chat: currentChat }), throwError: vi.fn(),
        stillOwned: () => true, target: () => ({ chat: currentChat }),
        owned: async (v: unknown) => { const r = await v; if (abort.signal.aborted) throw new Error('released'); return r },
        resolvePosition: (s: string) => s,
        tokenizer: { supportsImageInput: f.vision, tokenizeMultiModal, tokenizeChat: async (msg: OpenAIChat) =>
            64 + (msg.multimodals ?? []).reduce((n, part) => n + tokenizeMultiModal(part), 0) },
    } as unknown as SendContext
    return { ctx, abort }
}

async function trim(ctx: SendContext) {
    expect(await sendCollectMessages(ctx)).toBeUndefined()
    const failed = await sendMemory(ctx)
    return { failed, tokens: ctx.currentTokens, chats: ctx.chats, errors: vi.mocked(ctx.throwError).mock.calls }
}

// Exercise actual main-slot resolution, model preparation, history collection,
// the first cutoff and the final token recheck together. The global model
// deliberately disagrees with the selected slot.
async function boundSend(globalModel: string, main: string) {
    f.db.aiModel = globalModel
    const { ctx } = context(['A{{inlay::a}}', 'B{{inlay::b}}'])
    ctx.arg.preview = true
    ctx.runCurrentChatFunction = chat => chat
    ctx.nowChatroom.chats = [ctx.currentChat]
    f.actor = ctx.nowChatroom
    if (main) {
        ctx.currentChat.useModelPreset = true
        ctx.currentChat.modelBinding = { ...emptyModelBinding(), main }
    }
    expect(await sendResolveTarget(ctx)).toBeUndefined()
    sendPrepareChat(ctx)
    expect((await trim(ctx)).failed).toBeUndefined()
    await sendAssemblePrompt(ctx)
    expect(await sendTokenBudget(ctx)).toBeUndefined()
    expect(ctx.inputTokens).toBe(ctx.currentTokens)
    return ctx
}

it.each([false, true])('charges a pinned legacy vision model against a text-only global model (eager %s)', async eager => {
    if (eager) f.editprocess.add('force eager')
    const ctx = await boundSend('gpt35', '@legacy:gpt4o')
    expect(ctx.mainModel).toBe('gpt4o')
    // 1 text + 5 envelope + (5 + 85 + 2 image) = 98. Only one row fits.
    expect(ctx.inputTokens).toBe(98)
    expect(ctx.formated).toMatchObject([{ content: 'B', multimodals: [{ base64: 'data:b' }] }])
    expect(f.caption).not.toHaveBeenCalled()
})

it.each(['@legacy:gpt35', 'text-preset'])('uses captions for %s even when the global model can read images', async main => {
    f.db.modelPresets = [{ id: 'text-preset', maxContext: 100,
        profileSnapshot: { adapterKind: 'openai-compatible', capabilities: [], limits: {} } }]
    const ctx = await boundSend('gpt4o', main)
    expect(f.batch).not.toHaveBeenCalled()
    expect(f.caption).toHaveBeenCalledTimes(2)
    expect(ctx.formated.map(m => toAdapterMessage(m, false).content)).toEqual(['A[caption]', 'B[caption]'])
    expect(ctx.formated.every(m => !m.multimodals)).toBe(true)
    expect(ctx.inputTokens).toBe(30)
})

it.each(['declared', 'opt-in'])('keeps %s preset vision independent of the global text model', async mode => {
    f.db.modelPresets = [{ id: 'vision-preset', maxContext: 100, imageInput: mode === 'opt-in',
        profileSnapshot: { adapterKind: 'google-gemini', capabilities: mode === 'declared' ? ['vision'] : [], limits: {} } }]
    const ctx = await boundSend('gpt35', 'vision-preset')
    expect(ctx.inputTokens).toBe(98)
    expect(ctx.formated.map(m => toAdapterMessage(m, true))).toMatchObject([
        { content: 'B', images: [{ kind: 'image', base64: 'data:b' }] },
    ])
})

it('uses the selected rotation model for both the image decision and its budget', async () => {
    f.db.modelRotation.enabled = true
    const ctx = await boundSend('gpt35', '')
    expect(ctx.mainModel).toBe('gpt4o')
    expect(ctx.inputTokens).toBe(98)
    expect(ctx.formated).toMatchObject([{ content: 'B', multimodals: [{ base64: 'data:b' }] }])
})

it('follows the live model only for counters without a send target', () => {
    const standalone = new ChatTokenizer(3, 'noName')
    expect(standalone.supportsImageInput).toBe(false)
    f.pinned = 'gpt4o'
    expect(standalone.supportsImageInput).toBe(true)
    expect(new ChatTokenizer(3, 'noName', 'gpt35').supportsImageInput).toBe(false)
    expect(new ChatTokenizer(3, 'noName', 'gpt4o', undefined, false).supportsImageInput).toBe(false)
    f.pinned = undefined
    expect(standalone.supportsImageInput).toBe(false)
})

it('reads only 11 of the 100 images and hands the exact same ordered bodies to editRequest', async () => {
    const lines = Array.from({ length: 1000 }, (_, i) => 'm' + i + (i % 10 === 0 ? '{{inlay::img' + i + '}}' : ''))
    const { ctx } = context(lines)
    const result = await trim(ctx)
    expect(result.tokens).toBe(8189)
    expect(result.chats).toHaveLength(113)
    expect(result.chats[0].memo).toBe('m887')
    expect(f.batch).toHaveBeenCalledOnce()
    expect(f.batch.mock.calls[0][0]).toHaveLength(100)
    expect(f.read).toHaveBeenCalledTimes(11)
    await sendAssemblePrompt(ctx)
    expect(await sendTokenBudget(ctx)).toBeUndefined()
    expect(ctx.inputTokens).toBe(8189)
    const payload = f.editRequest.mock.calls[0][2]
    expect(payload.flatMap((m: OpenAIChat) => m.multimodals?.map(p => p.base64) ?? []))
        .toEqual(Array.from({ length: 11 }, (_, i) => 'data:img' + (890 + i * 10)))
    f.editprocess.add('use eager reads')
    f.read.mockClear()
    const { ctx: eager } = context(lines)
    await trim(eager)
    await sendAssemblePrompt(eager)
    await sendTokenBudget(eager)
    expect(f.read).toHaveBeenCalledTimes(100)
    expect(eager.formated).toEqual(ctx.formated)
    expect(eager.inputTokens).toBe(ctx.inputTokens)
})

it('keeps duplicate placements, assistant inlayeddata and asset_prompt order, and removes absent bodies', async () => {
    const { ctx } = context([
        '{{inlay::missing}}', '{{inlay::a}}{{inlayed::b}}{{inlay::a}}{{asset_prompt::scene}}',
        'reply{{inlay::ignore}}{{inlayed::ignore2}}{{inlayeddata::a}}',
    ])
    ctx.currentChat.message[2].role = 'char'
    f.read.mockImplementation(async (id: string) => id === 'missing' ? null : image(id))
    await trim(ctx)
    expect(f.read).toHaveBeenCalledTimes(3)
    expect(f.batch.mock.calls[0][0]).toEqual(['missing', 'a', 'b'])
    expect(ctx.chats[0].multimodals).toBeUndefined()
    await sendAssemblePrompt(ctx)
    expect(ctx.formated).toHaveLength(2)
    expect(ctx.formated[0].multimodals?.map(p => p.base64)).toEqual(['data:a', 'data:b', 'data:a', 'data:image/png;base64,YXNzZXQ='])
    expect(ctx.formated[1]).toMatchObject({ role: 'assistant', content: 'reply', multimodals: [{ base64: 'data:a' }] })
})

it('uses actual sizes across cutoffs, prefixes, name templates, thoughts and an oversized last message', async () => {
    f.examples = [{ role: 'user', content: 'example' }]
    Object.assign(f.db.promptSettings, { trimStartNewChat: false, sendName: true, maxThoughtTagDepth: 1 })
    f.read.mockImplementation(async (id: string) => id === 'gone' ? null : image(id, id === 'large' ? 1024 : 32))
    const lines = ['{{inlay::a}}A', '{{inlay::gone}}B', 'C<Thoughts>test</Thoughts>', 'D{{inlay::large}}']
    for (const limit of [1, 235, 236, 299, 300, 363, 364, 514, 515, 600, 780]) {
        const run = async () => {
            const { ctx } = context(lines, limit)
            ctx.usingPromptTemplate = true
            ctx.currentChat.firstMessageDisabled = false
            return trim(ctx)
        }
        f.editprocess.clear()
        const actual = await run()
        f.editprocess.add('force eager')
        const expected = await run()
        expect(actual.failed).toBe(expected.failed)
        expect(actual.tokens).toBe(expected.tokens)
        expect(actual.errors).toEqual(expected.errors)
        if (expected.failed === undefined) expect(actual.chats).toEqual(expected.chats)
    }
})

it('strips inlay markers before the name template and preserves the thought-depth boundary', async () => {
    Object.assign(f.db.promptSettings, { sendName: true, maxThoughtTagDepth: 3 })
    const { ctx } = context([
        '{{inlay::a}}first<Thoughts>older</Thoughts>',
        'last<Thoughts>newer</Thoughts>{{inlay::b}}',
    ])
    ctx.usingPromptTemplate = true
    await trim(ctx)
    expect(ctx.chats.map(({ content, thoughts }) => ({ content, thoughts }))).toEqual([
        { content: '<bot>first</bot>', thoughts: [] },
        { content: '<bot>last</bot>', thoughts: ['newer'] },
    ])
})

it('keeps captioning, unknown metadata and mixed media on the eager path', async () => {
    const lines = ['{{inlay::a}}', '{{inlay::b}}']
    f.vision = false
    const { ctx } = context(lines)
    await sendCollectMessages(ctx)
    expect(f.batch).not.toHaveBeenCalled()
    expect(ctx.chats.map(c => c.content)).toEqual(['[caption]', '[caption]'])
    f.vision = true
    f.read.mockClear()
    f.batch.mockResolvedValue({ ...sidecars(['a']), b: { type: 'image', width: 0, height: 10 }, sound: { type: 'audio' } })
    f.read.mockImplementation(async (id: string) => id === 'sound' ? { type: 'audio', data: 'voice' } : image(id))
    const { ctx: mixed } = context(['{{inlay::sound}}{{inlay::a}}', '{{inlay::missing}}', '{{inlay::b}}'])
    await sendCollectMessages(mixed)
    expect(f.read).toHaveBeenCalledTimes(4)
    expect(mixed.historyInlays).toBeUndefined()
    expect(mixed.chats[0].multimodals?.map(p => p.type)).toEqual(['audio', 'image'])
})

it('rechecks the body type and preserves signature and video ordering when image sidecars are stale', async () => {
    const { ctx } = context(['{{inlay::clip}}{{inlay::sign}}{{inlay::photo}}', '{{inlay::photo}}{{inlay::clip}}'])
    f.read.mockImplementation(async (id: string) => id === 'sign' ? { type: 'signature', data: 'signature' } :
        id === 'clip' ? { type: 'video', data: 'video' } : image(id))
    await trim(ctx)
    expect(ctx.chats.map(chat => chat.multimodals?.map(m => m.type))).toEqual([['video', 'signature', 'image'], ['image']])
    expect(ctx.currentTokens).toBe(2 * 64 + 4 * 87)
    expect(f.read).toHaveBeenCalledTimes(3)
})

it('reads eagerly when the start trigger supplies a replacement conversation', async () => {
    const { ctx } = context(['{{inlay::a}}', '{{inlay::b}}'])
    f.trigger.mockResolvedValueOnce({ chat: structuredClone(ctx.currentChat), tokens: 0 })
    await sendCollectMessages(ctx)
    expect(f.batch).not.toHaveBeenCalled()
    expect(f.read.mock.calls.map(([id]) => id)).toEqual(['a', 'b'])
})

it('keeps provider plugins on the original attachment path', async () => {
    const { ctx } = context(['{{inlay::one}}', '{{inlay::two}}'])
    ctx.mainModel = 'pluginmodel:::vision'
    await sendCollectMessages(ctx)
    expect(f.batch).not.toHaveBeenCalled()
    expect(f.read.mock.calls.map(([id]) => id)).toEqual(['one', 'two'])
})

it('falls back to the per-asset reader when the metadata batch fails', async () => {
    const { ctx } = context(['{{inlay::one}}', '{{inlay::two}}'])
    f.batch.mockRejectedValueOnce(new Error('no metadata'))
    await sendCollectMessages(ctx)
    expect(f.read.mock.calls.map(([id]) => id)).toEqual(['one', 'two'])
    expect(ctx.historyInlays).toBeUndefined()
})

it('does not apply a read that finishes after the lane is released', async () => {
    const { ctx, abort } = context(['{{inlay::old}}', '{{inlay::new}}'])
    await sendCollectMessages(ctx)
    expect(f.read).not.toHaveBeenCalled()
    f.read.mockImplementationOnce(async () => { abort.abort(); return image('new') })
    await expect(sendMemory(ctx)).rejects.toThrow('released')
    expect(ctx.currentTokens).toBe(128)
    expect(ctx.chats.every(chat => !chat.multimodals)).toBe(true)
})
