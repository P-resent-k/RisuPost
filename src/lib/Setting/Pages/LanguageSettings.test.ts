import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';

vi.mock('../SettingRenderer.svelte', () => ({ default: () => {} }));

vi.mock('src/ts/alert', () => ({
    alertSelect: vi.fn(),
    alertNormal: vi.fn(),
    alertError: vi.fn(),
    alertWait: vi.fn(),
    alertConfirm: vi.fn(),
    notifyWarning: vi.fn(),
}));

vi.mock('src/ts/globalApi.svelte', () => ({
    downloadFile: vi.fn(async () => {}),
}));

vi.mock('src/ts/translator/translator', () => ({
    clearLLMCache: vi.fn(),
    exportLLMCacheAsJSON: vi.fn(),
    importLLMCacheFromJSON: vi.fn(),
}));

import {
    changeLanguage,
    configureLanguageLoaderForTests,
    resetLanguageStateForTests,
} from 'src/lang';
import { langState } from 'src/ts/setting/languageSettingsData.svelte';
import LanguageSettings from './LanguageSettings.svelte';

describe('LanguageSettings.svelte language updates', () => {
    let host: HTMLDivElement;

    beforeEach(() => {
        resetLanguageStateForTests();
        localStorage.clear();
        langState.changed = false;
        host = document.createElement('div');
        document.body.appendChild(host);
    });

    afterEach(() => {
        resetLanguageStateForTests();
        localStorage.clear();
        host.remove();
        vi.restoreAllMocks();
    });

    it('updates the mounted title without remounting a settings page or losing its state', async () => {
        configureLanguageLoaderForTests({
            loaders: {
                de: async () => ({ language: 'Sprache', confirm: 'Bestätigen' }),
            },
            retryDelaysMs: [],
        });

        await changeLanguage('ko');
        const first = mount(LanguageSettings, { target: host });
        await tick();
        expect(host.textContent).toContain('언어');
        expect(langState.changed).toBe(false);

        const title = host.firstElementChild;
        langState.changed = true;
        await changeLanguage('de');
        await tick();
        expect(host.firstElementChild).toBe(title);
        expect(host.textContent).toContain('Sprache');
        expect(langState.changed).toBe(true);

        // Leaving and returning resets the notice.
        await unmount(first);
        const third = mount(LanguageSettings, { target: host });
        await tick();
        expect(langState.changed).toBe(false);
        await unmount(third);
    });

    it('surfaces failed language state on mount so users can retry after an offline boot fallback', async () => {
        configureLanguageLoaderForTests({
            loaders: {
                es: async () => {
                    throw new Error('offline');
                },
            },
            retryDelaysMs: [],
        });
        vi.spyOn(console, 'warn').mockImplementation(() => {});

        expect(await changeLanguage('es')).toBe(false);

        const app = mount(LanguageSettings, { target: host });
        await tick();
        expect(langState.failed).toBe(true);
        expect(langState.failedLang).toBe('es');
        await unmount(app);
    });
});
