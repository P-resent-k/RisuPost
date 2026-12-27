import { describe, expect, test, vi } from 'vitest'
import { writable } from 'svelte/store'

const stores = {
    generating: writable(false),
    alertStore: writable({ type: 'none' }),
    chatEditorOverlay: { count: 0 },
    hypaV3ModalOpen: writable(false),
    loadedStore: writable(true),
    loadingOverlayStore: writable<{ active: boolean; text: string; onCancel: (() => void) | null }>({
        active: false,
        text: '',
        onCancel: null,
    }),
    popUpEditorStore: { open: false },
    bookmarkListOpen: writable(false),
    openCharacterManager: writable(false),
    openMemoryPresetList: writable(false),
    openModelPresetList: writable(false),
    openModelProfileBrowser: writable(false),
    openPersonaList: writable(false),
    openPresetList: writable(false),
    openThemePresetList: writable(false),
    selectedCharID: writable(-1),
    settingsOpen: writable(false),
    SettingsMenuIndex: writable(-1),
}

vi.mock('../stores.svelte', () => stores)
vi.mock('../routing', () => ({ openSettings: () => {}, SettingsRoute: { DeviceSync: 99 } }))
vi.mock('../process/generationState', () => ({
    isAnyGenerating: stores.generating,
    preparingGenerations: writable(new Set<string>()),
}))
vi.mock('../postTools/activity', () => ({ toolsBusy: writable(false) }))
vi.mock('../postTools/panel', () => ({ postPanel: writable(null) }))
vi.mock('./screenRest.svelte', () => ({
    screenRest: { resting: false },
    SCREEN_REST_EVENT: 'risu-screen-rest',
    editingTurns: writable(0),
    pendingAttachments: writable(0),
}))

const { canYieldScreen, currentScreen, canSendSavedChat } = await import('./screenPresence.svelte')

describe('screenPresence loading overlay guard', () => {
    test('a saved open chat offers data only, never during edits, generation or a pending save', async () => {
        const { editingTurns, pendingAttachments } = await import('./screenRest.svelte')
        expect(canSendSavedChat(false)).toBe(false)
        stores.selectedCharID.set(0)
        expect(currentScreen()).toBe('other')
        expect(canSendSavedChat(false)).toBe(true)
        expect(canSendSavedChat(true)).toBe(false)
        for (const flag of [editingTurns, pendingAttachments]) {
            flag.set(1)
            expect(canSendSavedChat(false)).toBe(false)
            flag.set(0)
        }
        stores.generating.set(true)
        expect(canSendSavedChat(false)).toBe(false)
        stores.generating.set(false)
        expect(canSendSavedChat(false)).toBe(true)
        stores.selectedCharID.set(-1)
    })
    test('does not yield the home screen while the blocking loading overlay is active', () => {
        stores.loadingOverlayStore.set({ active: false, text: '', onCancel: null })
        expect(canYieldScreen()).toBe(true)
        expect(currentScreen()).toBe('home')

        stores.loadingOverlayStore.set({ active: true, text: 'Loading...', onCancel: null })
        expect(canYieldScreen()).toBe(false)
        expect(currentScreen()).toBe('other')

        stores.loadingOverlayStore.set({ active: false, text: '', onCancel: null })
        expect(canYieldScreen()).toBe(true)
        expect(currentScreen()).toBe('home')
    })
})
