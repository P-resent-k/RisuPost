import { describe, expect, test, vi } from 'vitest'

vi.mock('./alert', () => ({
    alertAddCharacter: vi.fn(), alertConfirm: vi.fn(), alertError: vi.fn(),
    alertSelect: vi.fn(), alertWait: vi.fn(), notifySuccess: vi.fn(),
    notifyInfo: vi.fn(), notifyWarning: vi.fn(),
}))
vi.mock('../lang', () => ({
    language: new Proxy({}, { get: (_t, k) => String(k) }),
}))
vi.mock('./globalApi.svelte', () => ({
    AppendableBuffer: class {},
    changeChatTo: vi.fn(),
    checkCharOrder: vi.fn(),
    downloadFile: vi.fn(),
    requiresFullEncoderReload: { state: false },
}))
vi.mock('./parser/parser.svelte', () => ({ parseMarkdownSafe: (s: string) => s }))
vi.mock('./translator/translator', () => ({ translateHTML: async (s: string) => s }))
vi.mock('./characterCards', () => ({ importCharacter: vi.fn(), importCharacterFromRealmPrompt: vi.fn() }))
vi.mock('./characterPackage', () => ({ importCharacterPackage: vi.fn() }))
vi.mock('./proton/protonImport', () => ({ protonImportDialogOpen: { set: vi.fn() } }))
vi.mock('./characterArchive', () => ({ archiveCharacter: vi.fn() }))
vi.mock('./process/inlayScreen', () => ({ updateInlayScreen: (c: any) => c }))
vi.mock('./storage/chatStorage', () => ({ ensureChatHydrated: vi.fn() }))
vi.mock('./storage/database.svelte', () => ({
    saveImage: vi.fn(),
    defaultSdDataFunc: () => [],
    getDatabase: () => ({ characters: [] }),
    getCharacterByIndex: vi.fn(),
    setCharacterByIndex: vi.fn(),
    getShownChat: vi.fn(),
    loadTogglesFromChat: vi.fn(),
    normalizeChat: (c: any) => c,
    newChatModelDefaults: () => ({}),
}))

const { characterFormatUpdate, updateLorebooks } = await import('./characters')

describe('characterFormatUpdate and updateLorebooks performance guards', () => {
    test('updateLorebooks returns the original array reference when all entries are already v2+', () => {
        const book: any[] = [
            { key: 'a', content: 'hello', bookVersion: 2 },
            { key: 'b', content: 'world', bookVersion: 2 },
        ]
        expect(updateLorebooks(book)).toBe(book)
    })

    test('updateLorebooks still migrates v1 entries when present', () => {
        const book: any[] = [
            { key: 'a', content: '<char> meets <user>', activationPercent: 50 },
            { key: 'b', content: 'already v2', bookVersion: 2 },
        ]
        const updated = updateLorebooks(book)
        expect(updated[0].bookVersion).toBe(2)
        expect(updated[0].content).toBe('@@probability 50\n{{char}} meets {{user}}')
        expect(updated[1]).toBe(book[1])
    })

    test('characterFormatUpdate with updateInteraction touches only the active chat, not thousands of placeholders', () => {
        let inactiveReads = 0
        const chats = Array.from({ length: 500 }, (_, i) => ({
            id: `chat-${i}`,
            name: `Chat ${i}`,
            message: [],
            note: '',
            localLore: [],
            fmIndex: -1,
            _placeholder: true,
        }))
        const proxiedChats = new Proxy(chats, {
            get(target, prop, receiver) {
                const idx = typeof prop === 'string' && /^\d+$/.test(prop) ? Number(prop) : -1
                if (idx > 0) inactiveReads++
                return Reflect.get(target, prop, receiver)
            },
        })
        const char: any = {
            chaId: 'c1',
            type: 'character',
            name: 'Hero',
            chatPage: 0,
            chats: proxiedChats,
            globalLore: [{ key: 'k', content: 'v', bookVersion: 2 }],
            newGenData: {},
        }

        characterFormatUpdate(char, { updateInteraction: true })
        expect(inactiveReads).toBe(0)

        // Without updateInteraction (e.g. import path), all chats are still validated.
        characterFormatUpdate(char)
        expect(inactiveReads).toBeGreaterThanOrEqual(499)
    })
})
