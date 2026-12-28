import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    alertSelect: vi.fn(),
    alertNormal: vi.fn(),
    alertError: vi.fn(),
    alertWait: vi.fn(),
    alertConfirm: vi.fn(),
    notifyWarning: vi.fn(),
    downloadFile: vi.fn(async (_name: string, _bytes: Uint8Array) => {}),
}));

vi.mock('../alert', () => ({
    alertSelect: mocks.alertSelect,
    alertNormal: mocks.alertNormal,
    alertError: mocks.alertError,
    alertWait: mocks.alertWait,
    alertConfirm: mocks.alertConfirm,
    notifyWarning: mocks.notifyWarning,
}));

vi.mock('../globalApi.svelte', () => ({
    downloadFile: mocks.downloadFile,
}));

vi.mock('../translator/translator', () => ({
    clearLLMCache: vi.fn(),
    exportLLMCacheAsJSON: vi.fn(),
    importLLMCacheFromJSON: vi.fn(),
}));

import {
    changeLanguage,
    configureLanguageLoaderForTests,
    getActiveLanguage,
    getDesiredLanguage,
    language,
    resetLanguageStateForTests,
} from 'src/lang';
import { languageEnglish } from 'src/lang/en';
import { langState, languageSettingsItems } from './languageSettingsData.svelte';

function createDeferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

function getUiLanguageItem() {
    const item = languageSettingsItems.find((i) => i.id === 'lang.uiLanguage');
    if (!item) throw new Error('lang.uiLanguage not found');
    return item;
}

function getRetryItem() {
    const item = languageSettingsItems.find((i) => i.id === 'lang.retryLoad');
    if (!item) throw new Error('lang.retryLoad not found');
    return item;
}

describe('languageSettingsData.svelte.ts', () => {
    beforeEach(() => {
        resetLanguageStateForTests();
        localStorage.clear();
        langState.changed = false;
        vi.clearAllMocks();
    });

    afterEach(() => {
        resetLanguageStateForTests();
        localStorage.clear();
        vi.restoreAllMocks();
    });

    it('does not confuse a superseded language selection with a failed download', async () => {
        const slow = createDeferred<Record<string, any>>();
        configureLanguageLoaderForTests({ loaders: { de: () => slow.promise }, retryDelaysMs: [] });
        const old = getUiLanguageItem().onChange?.('de', { db: { language: 'de' } } as any);
        await changeLanguage('ko');
        expect(langState.loading).toBe(false);
        slow.resolve({ language: 'Sprache' });
        await old;
        expect(getActiveLanguage()).toBe('ko');
        expect(langState.failed).toBe(false);
        expect(mocks.notifyWarning).not.toHaveBeenCalled();
    });

    it('exporting while a language loads neither cancels the selection nor leaves loading stuck', async () => {
        const slow = createDeferred<Record<string, any>>();
        const load = vi.fn(() => slow.promise);
        configureLanguageLoaderForTests({ loaders: { de: load }, retryDelaysMs: [] });
        const item = getUiLanguageItem();
        const ctx = { db: { language: 'de' } } as any;
        const change = item.onChange?.('de', ctx);
        mocks.alertSelect.mockResolvedValueOnce('-1');
        ctx.db.language = 'translang';
        await item.onChange?.('translang', ctx);
        expect(ctx.db.language).toBe('de');
        expect(langState.loading).toBe(true);
        slow.resolve({ language: 'Sprache' });
        await change;
        expect(load).toHaveBeenCalledTimes(1);
        expect(langState.loading).toBe(false);
        expect(langState.changed).toBe(true);
        expect(language.language).toBe('Sprache');
    });

    it('awaits lazy language loading on UI language change and updates langState cleanly', async () => {
        const deferredDe = createDeferred<Record<string, any>>();
        configureLanguageLoaderForTests({
            loaders: { de: () => deferredDe.promise },
            retryDelaysMs: [],
        });

        const ctx = { db: { language: 'de' } } as any;
        const item = getUiLanguageItem();

        const pending = item.onChange?.('de', ctx);
        expect(langState.loading).toBe(true);
        expect(langState.changed).toBe(false);

        deferredDe.resolve({ confirm: 'Bestätigen', languageRestartHint: 'Einstellungen schließen' });
        await pending;

        expect(langState.loading).toBe(false);
        expect(langState.failed).toBe(false);
        expect(langState.changed).toBe(true);
        expect(getActiveLanguage()).toBe('de');
        expect(language.languageRestartHint).toBe('Einstellungen schließen');
    });

    it('ignores superseded rapid language switches so the latest selection controls langState', async () => {
        const deferredDe = createDeferred<Record<string, any>>();
        const deferredJa = createDeferred<Record<string, any>>();
        configureLanguageLoaderForTests({
            loaders: {
                de: () => deferredDe.promise,
                ja: () => deferredJa.promise,
            },
            retryDelaysMs: [],
        });

        const ctx = { db: { language: 'de' } } as any;
        const item = getUiLanguageItem();

        const first = item.onChange?.('de', ctx);
        ctx.db.language = 'ja';
        const second = item.onChange?.('ja', ctx);

        deferredJa.resolve({ confirm: '確認', language: '言語' });
        await second;

        expect(langState.loading).toBe(false);
        expect(langState.failed).toBe(false);
        expect(langState.changed).toBe(true);
        expect(getActiveLanguage()).toBe('ja');

        // Late failure from superseded first selection must not mark failed or warn
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        deferredDe.reject(new Error('late error'));
        await first;

        expect(langState.failed).toBe(false);
        expect(mocks.notifyWarning).not.toHaveBeenCalled();
        expect(getActiveLanguage()).toBe('ja');
    });

    it('handles load failure by falling back to English, warning, and recovering via retry button', async () => {
        let shouldFail = true;
        configureLanguageLoaderForTests({
            loaders: {
                es: async () => {
                    if (shouldFail) throw new Error('offline');
                    return { confirm: 'Confirmar', language: 'Idioma' };
                },
            },
            retryDelaysMs: [],
        });

        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const ctx = { db: { language: 'es' } } as any;
        const item = getUiLanguageItem();

        await item.onChange?.('es', ctx);

        expect(langState.loading).toBe(false);
        expect(langState.failed).toBe(true);
        expect(langState.failedLang).toBe('es');
        expect(getActiveLanguage()).toBe('en');
        expect(mocks.notifyWarning).toHaveBeenCalledTimes(1);

        // Retry button recovers cleanly
        shouldFail = false;
        const retryItem = getRetryItem();
        expect(retryItem.condition?.(ctx)).toBe(true);
        await retryItem.options?.onClick?.();

        expect(langState.failed).toBe(false);
        expect(langState.failedLang).toBe('');
        expect(langState.changed).toBe(true);
        expect(getActiveLanguage()).toBe('es');
        expect(language.language).toBe('Idioma');
    });

    it('waits for lazy language pack before exporting JSON in translang mode and restores previous language', async () => {
        await changeLanguage('ko');
        const deferredDe = createDeferred<Record<string, any>>();
        configureLanguageLoaderForTests({
            loaders: { de: () => deferredDe.promise },
            retryDelaysMs: [],
        });

        // 0 = Continue Translating Existing Language, 4 = 'de' in ['ko','ja','cn','zh-Hant','de','es','vi']
        mocks.alertSelect.mockResolvedValueOnce('0').mockResolvedValueOnce('4');

        const ctx = { db: { language: 'translang' } } as any;
        const item = getUiLanguageItem();
        const exportPromise = item.onChange?.('translang', ctx);

        // Give microtasks time to reach getLanguagePack('de')
        await Promise.resolve();
        await Promise.resolve();
        expect(mocks.downloadFile).not.toHaveBeenCalled();

        deferredDe.resolve({ confirm: 'Bestätigen', language: 'Sprache' });
        await exportPromise;

        expect(mocks.alertWait).toHaveBeenCalled();
        expect(mocks.downloadFile).toHaveBeenCalledTimes(1);
        const [fileName, bytes] = mocks.downloadFile.mock.calls[0];
        expect(fileName).toBe('lang.json');
        const exported = JSON.parse(new TextDecoder().decode(bytes));
        expect(exported.confirm).toBe('Bestätigen');
        expect(exported.language).toBe('Sprache');
        // Merged English defaults are included
        expect(exported.chatBot).toBe(languageEnglish.chatBot);
        expect(mocks.alertNormal).toHaveBeenCalledTimes(1);

        // Restores user's previous language ('ko') rather than leaving 'translang'
        expect(ctx.db.language).toBe('ko');
        expect(getActiveLanguage()).toBe('ko');
        expect(getDesiredLanguage()).toBe('ko');
    });

    it('shows error and does not export wrong JSON when lazy language pack fails during translang export', async () => {
        await changeLanguage('ko');
        configureLanguageLoaderForTests({
            loaders: {
                cn: async () => {
                    throw new Error('network failed');
                },
            },
            retryDelaysMs: [],
        });
        vi.spyOn(console, 'warn').mockImplementation(() => {});

        // 0 = Existing, 2 = 'cn'
        mocks.alertSelect.mockResolvedValueOnce('0').mockResolvedValueOnce('2');

        const ctx = { db: { language: 'translang' } } as any;
        await getUiLanguageItem().onChange?.('translang', ctx);

        expect(mocks.downloadFile).not.toHaveBeenCalled();
        expect(mocks.alertError).toHaveBeenCalledTimes(1);
        expect(ctx.db.language).toBe('ko');
        expect(getActiveLanguage()).toBe('ko');
    });

    it('cancelling translang selection downloads nothing and restores previous language', async () => {
        await changeLanguage('ko');
        mocks.alertSelect.mockResolvedValueOnce('dismissed');

        const ctx = { db: { language: 'translang' } } as any;
        await getUiLanguageItem().onChange?.('translang', ctx);

        expect(mocks.downloadFile).not.toHaveBeenCalled();
        expect(mocks.alertNormal).not.toHaveBeenCalled();
        expect(mocks.alertError).not.toHaveBeenCalled();
        expect(ctx.db.language).toBe('ko');
        expect(getActiveLanguage()).toBe('ko');
    });
});
