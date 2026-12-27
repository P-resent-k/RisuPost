// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, tick, unmount } from 'svelte'

const parseMarkdownMock = vi.fn(async (...args: any[]) => `<p>${args[0]}</p>`)
const resolveInlayPlaceholdersMock = vi.fn()

vi.mock('src/ts/stores.svelte', () => ({
    DBState: {
        db: {
            autoTranslate: false,
            translator: '',
            newImageHandlingBeta: true,
            hideAllImages: false,
            showTranslationLoading: false,
        },
    },
}))

vi.mock('src/ts/parser/parser.svelte', () => ({
    ParseMarkdown: (...args: any[]) => parseMarkdownMock(...args),
    trimMarkdown: (md: string) => md,
    addMetadataToElement: (md: string) => md,
    postTranslationParse: async (md: string) => md,
    resolveInlayPlaceholders: (...args: any[]) => resolveInlayPlaceholdersMock(...args),
    getDistance: () => 0,
}))

vi.mock('src/ts/translator/translator', () => ({
    getLLMCache: vi.fn(async () => null),
    translateHTML: vi.fn(async (s: string) => s),
}))

vi.mock('src/ts/process/modules', () => ({
    getModuleAssets: () => [],
    getModules: () => [],
}))

vi.mock('src/ts/process/generationPin', () => ({
    withShownScope: <T>(fn: () => T) => fn(),
}))

vi.mock('src/ts/storage/database.svelte', () => ({
    getShownCharacter: () => ({ additionalAssets: [], prebuiltAssetStyle: '' }),
}))

vi.mock('src/ts/globalApi.svelte', () => ({
    getFileSrc: vi.fn(async (p: string) => `http://127.0.0.1/${p}`),
    resolvePrioritizedAssetManifestNames: vi.fn(async () => ({})),
}))

vi.mock('src/ts/alert', () => ({
    alertError: vi.fn(),
}))

import ChatBody from './ChatBody.svelte'

describe('ChatBody fast paths', () => {
    let target: HTMLDivElement

    beforeEach(() => {
        target = document.createElement('div')
        document.body.appendChild(target)
        parseMarkdownMock.mockClear()
        resolveInlayPlaceholdersMock.mockClear()
    })

    afterEach(() => {
        target.remove()
    })

    it('skips DOM querySelectorAll and resolveInlayPlaceholders for plain text messages', async () => {
        const qsaSpy = vi.spyOn(target, 'querySelectorAll')
        const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
        const app = mount(ChatBody, {
            target,
            props: {
                character: { type: 'simple', chaId: 'c1', customscript: [] },
                idx: 0,
                msgDisplay: 'hello plain markdown',
                role: 'char',
                translated: false,
                translating: false,
                retranslate: false,
                bodyRoot: target,
                modelShortName: '',
            },
        })
        try {
            await vi.waitFor(() => expect(target.innerHTML).toContain('hello plain markdown'))
            await tick()
            await Promise.resolve()
            expect(resolveInlayPlaceholdersMock).not.toHaveBeenCalled()
            expect(qsaSpy).not.toHaveBeenCalled()
            // No redundant 10ms translation timer when autoTranslate is off.
            expect(setTimeoutSpy.mock.calls.filter(([, delay]) => delay === 10)).toHaveLength(0)
        } finally {
            qsaSpy.mockRestore()
            setTimeoutSpy.mockRestore()
            await unmount(app)
        }
    })

    it('runs resolveInlayPlaceholders and image resolution when HTML contains inlays or img tags', async () => {
        parseMarkdownMock.mockResolvedValueOnce('<div data-inlay-id="abc"></div><img src="portrait.png" />')
        const qsaSpy = vi.spyOn(target, 'querySelectorAll')
        const app = mount(ChatBody, {
            target,
            props: {
                character: { type: 'simple', chaId: 'c1', customscript: [] },
                idx: 1,
                msgDisplay: '{{inlay::abc}}',
                role: 'char',
                translated: false,
                translating: false,
                retranslate: false,
                bodyRoot: target,
                modelShortName: '',
            },
        })
        try {
            await vi.waitFor(() => expect(resolveInlayPlaceholdersMock).toHaveBeenCalledTimes(1))
            expect(resolveInlayPlaceholdersMock).toHaveBeenCalledWith(target)
            expect(qsaSpy).toHaveBeenCalled()
        } finally {
            qsaSpy.mockRestore()
            await unmount(app)
        }
    })
})
