import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    applyEarlyLanguage,
    changeLanguage,
    configureLanguageLoaderForTests,
    getActiveLanguage,
    getCurrentLocale,
    getDesiredLanguage,
    getFailedLanguage,
    getLanguagePack,
    isLanguageLoading,
    LAZY_LANGUAGES,
    language,
    languageVersion,
    resetLanguageStateForTests,
    retryLanguageLoad,
    waitForLanguage,
    type LazyLanguageCode,
} from './index';
import { languageEnglish } from './en';
import { collectBundleChunkSets, isCoreOfflineAsset } from '../../scripts/web/bundle-policy.mjs';

function createDeferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

describe('src/lang/index lazy loading (Improvement F)', () => {
    const originalOnLineDescriptor = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine');

    function setNavigatorOnLine(online: boolean) {
        Object.defineProperty(navigator, 'onLine', {
            configurable: true,
            get: () => online,
        });
    }

    beforeEach(() => {
        resetLanguageStateForTests();
        localStorage.clear();
        setNavigatorOnLine(true);
    });

    afterEach(() => {
        resetLanguageStateForTests();
        localStorage.clear();
        if (originalOnLineDescriptor) {
            Object.defineProperty(Navigator.prototype, 'onLine', originalOnLineDescriptor);
        }
        vi.restoreAllMocks();
    });

    it('statically imports only English and Korean while keeping the other 6 languages dynamic', () => {
        const source = readFileSync(path.resolve(process.cwd(), 'src/lang/index.ts'), 'utf8');
        const staticImportMatches = [...source.matchAll(/^import\s+[^;]+from\s+["']\.\/([^"']+)["']/gm)]
            .map((m) => m[1]);
        expect(staticImportMatches.sort()).toEqual(['en', 'ko']);

        for (const code of LAZY_LANGUAGES) {
            expect(source).toContain(`import("./${code}")`);
        }
    });

    it('switches synchronously between English and Korean without touching any lazy loader', async () => {
        const spies: Partial<Record<LazyLanguageCode, ReturnType<typeof vi.fn>>> = {};
        for (const code of LAZY_LANGUAGES) {
            spies[code] = vi.fn(async () => ({ confirm: code }));
        }
        configureLanguageLoaderForTests({ loaders: spies as any, retryDelaysMs: [] });

        const v0 = languageVersion.current;
        const koPromise = changeLanguage('ko');
        // Synchronous application before awaiting
        expect(getActiveLanguage()).toBe('ko');
        expect(language.language).toBe('언어');
        expect(languageVersion.current).toBe(v0 + 1);
        expect(isLanguageLoading()).toBe(false);
        expect(await koPromise).toBe(true);
        expect(localStorage.getItem('risu-lang')).toBe('ko');
        expect(getCurrentLocale()).toBe('ko');

        const enPromise = changeLanguage('en');
        expect(getActiveLanguage()).toBe('en');
        expect(language).toEqual(languageEnglish);
        expect(await enPromise).toBe(true);
        expect(getCurrentLocale()).toBe('en');

        for (const code of LAZY_LANGUAGES) {
            expect(spies[code]).not.toHaveBeenCalled();
        }
    });

    it('loads all 6 real lazy languages on demand without mutating languageEnglish and preserves functions', async () => {
        const originalConfirm = languageEnglish.confirm;
        const originalHelpRef = languageEnglish.help;

        const expectedConfirm: Record<LazyLanguageCode, string> = {
            cn: '确定',
            de: 'Bestätigen',
            ja: '確認',
            vi: 'Xác nhận',
            'zh-Hant': '確認',
            es: 'Confirmar',
        };
        const expectedLocale: Record<LazyLanguageCode, string> = {
            cn: 'zh-CN',
            de: 'de',
            ja: 'ja-JP',
            vi: 'vi',
            'zh-Hant': 'zh-TW',
            es: 'es',
        };

        for (const code of LAZY_LANGUAGES) {
            const ok = await changeLanguage(code);
            expect(ok).toBe(true);
            expect(getActiveLanguage()).toBe(code);
            expect(getDesiredLanguage()).toBe(code);
            expect(language.confirm).toBe(expectedConfirm[code]);
            expect(language.help).not.toBe(originalHelpRef);
            expect(typeof language.bootstrap.dataCorruptionDetected).toBe('function');
            expect(getCurrentLocale()).toBe(expectedLocale[code]);
        }

        // English dictionary must never be mutated by merging
        expect(languageEnglish.confirm).toBe(originalConfirm);
        expect(languageEnglish.help).toBe(originalHelpRef);

        // Unknown language code falls back cleanly to English
        expect(await changeLanguage('unknown-code')).toBe(true);
        expect(getActiveLanguage()).toBe('en');
        expect(language).toEqual(languageEnglish);
        expect(localStorage.getItem('risu-lang')).toBe('en');
    });

    it.each(['en', 'ko', ...LAZY_LANGUAGES])('distinguishes PostCBS from the previous RapidCBS in %s', async (code) => {
        const pack = await getLanguagePack(code);
        expect(pack?.rapidCbsDefault).toContain('PostCBS');
        expect(pack?.rapidCbsRestore).toContain('PostCBS');
        expect(pack?.rapidCbsLegacy).toContain('RapidCBS');
        expect(pack?.rapidCbsPrevious).toContain('RapidCBS');
        expect(pack?.rapidCbsFallback).toContain('JavaScript');
        expect(pack?.rapidCbsFallback).not.toContain('RapidCBS');
    });

    it.each(LAZY_LANGUAGES)('keeps the pre-auth strings synchronized with the real %s pack', async (code) => {
        localStorage.setItem('risu-lang', code);
        const pending = applyEarlyLanguage();
        const loginStrings = () => [
            language.setNodePassword, language.inputNodePassword, language.confirm,
            language.cancel, language.error, language.loading,
        ];
        const early = loginStrings();
        expect(await pending).toBe(true);
        expect(getActiveLanguage()).toBe(code);
        expect(loginStrings()).toEqual(early);
    });

    it('applies pre-auth strings synchronously in applyEarlyLanguage and upgrades atomically when loaded', async () => {
        const deferredDe = createDeferred<Record<string, any>>();
        const deLoader = vi.fn(() => deferredDe.promise);
        configureLanguageLoaderForTests({
            loaders: { de: deLoader },
            retryDelaysMs: [],
        });

        localStorage.setItem('risu-lang', 'de');
        const versions: number[] = [];
        const unsub = languageVersion.subscribe((v) => versions.push(v));

        const earlyPromise = applyEarlyLanguage();

        // Synchronously localized for pre-login prompt before full chunk resolves
        expect(language.setNodePassword).toBe('Legen Sie Ihr Passwort für die Sicherheit fest');
        expect(language.confirm).toBe('Bestätigen');
        expect(language.cancel).toBe('Abbrechen');
        // Unloaded keys still safely fall back to English
        expect(language.chatBot).toBe(languageEnglish.chatBot);
        expect(isLanguageLoading()).toBe(true);
        expect(deLoader).toHaveBeenCalledTimes(1);

        // Full chunk arrives
        deferredDe.resolve({
            confirm: 'Bestätigen',
            chatBot: 'Chatbot-DE',
        });
        expect(await earlyPromise).toBe(true);
        expect(getActiveLanguage()).toBe('de');
        expect(language.chatBot).toBe('Chatbot-DE');
        expect(isLanguageLoading()).toBe(false);
        expect(versions.length).toBeGreaterThanOrEqual(3); // initial + early + full

        unsub();
    });

    it('deduplicates concurrent loads of the same lazy language (early + DB matching)', async () => {
        const deferredCn = createDeferred<Record<string, any>>();
        const cnLoader = vi.fn(() => deferredCn.promise);
        configureLanguageLoaderForTests({
            loaders: { cn: cnLoader },
            retryDelaysMs: [],
        });

        localStorage.setItem('risu-lang', 'cn');
        const pEarly = applyEarlyLanguage();
        const pDb = changeLanguage('cn');

        expect(cnLoader).toHaveBeenCalledTimes(1);

        deferredCn.resolve({ confirm: '确定', chatBot: '聊天机器人' });
        const [rEarly, rDb] = await Promise.all([pEarly, pDb]);

        // Both callers await the same language selection and the same download.
        expect(pDb).toBe(pEarly);
        expect(rEarly).toBe(true);
        expect(rDb).toBe(true);
        expect(getActiveLanguage()).toBe('cn');
        expect(language.chatBot).toBe('聊天机器人');

        // Cached afterwards: switching away and back does not re-fetch
        await changeLanguage('en');
        await changeLanguage('cn');
        expect(cnLoader).toHaveBeenCalledTimes(1);
    });

    it('handles cache vs DB language mismatch safely (slow early lazy superseded by sync ko)', async () => {
        const deferredDe = createDeferred<Record<string, any>>();
        configureLanguageLoaderForTests({
            loaders: { de: () => deferredDe.promise },
            retryDelaysMs: [],
        });

        localStorage.setItem('risu-lang', 'de');
        const pEarly = applyEarlyLanguage();
        expect(isLanguageLoading()).toBe(true);

        // DB loads with 'ko' before 'de' resolves
        const koOk = await changeLanguage('ko');
        expect(koOk).toBe(true);
        expect(getActiveLanguage()).toBe('ko');
        expect(isLanguageLoading()).toBe(false);
        expect(await waitForLanguage()).toBe(true);

        // Late 'de' arrives after 'ko' was applied — must NOT overwrite 'ko'
        deferredDe.resolve({ confirm: 'Bestätigen', chatBot: 'Stale-DE' });
        expect(await pEarly).toBe(false);
        expect(getActiveLanguage()).toBe('ko');
        expect(language.language).toBe('언어');
        expect(localStorage.getItem('risu-lang')).toBe('ko');
    });

    it('handles cache vs DB mismatch when cached is ko and DB is a lazy language without intermediate English flash', async () => {
        const deferredEs = createDeferred<Record<string, any>>();
        configureLanguageLoaderForTests({
            loaders: { es: () => deferredEs.promise },
            retryDelaysMs: [],
        });

        await changeLanguage('ko');
        expect(language.language).toBe('언어');

        const pDb = changeLanguage('es');
        // Still Korean while Spanish is downloading (atomic swap once ready)
        expect(language.language).toBe('언어');
        expect(getDesiredLanguage()).toBe('es');

        deferredEs.resolve({ language: 'Idioma', confirm: 'Confirmar' });
        expect(await pDb).toBe(true);
        expect(getActiveLanguage()).toBe('es');
        expect(language.language).toBe('Idioma');
    });

    it('resolves race conditions so the latest request always wins (slow A then fast B, and fast A then slow B)', async () => {
        // Case 1: slow A ('de') then fast B ('ja')
        const dDe1 = createDeferred<Record<string, any>>();
        const dJa1 = createDeferred<Record<string, any>>();
        configureLanguageLoaderForTests({
            loaders: {
                de: () => dDe1.promise,
                ja: () => dJa1.promise,
            },
            retryDelaysMs: [],
        });

        const p1 = changeLanguage('de');
        const p2 = changeLanguage('ja');

        dJa1.resolve({ confirm: '確認', language: '言語' });
        expect(await p2).toBe(true);
        expect(getActiveLanguage()).toBe('ja');
        expect(language.language).toBe('言語');

        // Late A resolves (or rejects) — must not clobber B
        dDe1.reject(new Error('late failure'));
        expect(await p1).toBe(false);
        expect(getActiveLanguage()).toBe('ja');
        expect(getFailedLanguage()).toBeNull();
        expect(language.language).toBe('言語');

        // Case 2: fast A ('cn') then slow B ('vi')
        resetLanguageStateForTests();
        const dCn2 = createDeferred<Record<string, any>>();
        const dVi2 = createDeferred<Record<string, any>>();
        configureLanguageLoaderForTests({
            loaders: {
                cn: () => dCn2.promise,
                vi: () => dVi2.promise,
            },
            retryDelaysMs: [],
        });

        const observedLangs: string[] = [];
        const unsub = languageVersion.subscribe(() => observedLangs.push(getActiveLanguage()));

        const pCn = changeLanguage('cn');
        const pVi = changeLanguage('vi');

        dCn2.resolve({ confirm: '确定', language: '语言' });
        expect(await pCn).toBe(false);
        // Must NEVER flash 'cn'
        expect(getActiveLanguage()).toBe('en');
        expect(observedLangs).not.toContain('cn');

        dVi2.resolve({ confirm: 'Xác nhận', language: 'Ngôn ngữ' });
        expect(await pVi).toBe(true);
        expect(getActiveLanguage()).toBe('vi');
        expect(language.language).toBe('Ngôn ngữ');
        unsub();
    });

    it('retries once on transient failure when online and succeeds', async () => {
        let attempts = 0;
        const viLoader = vi.fn(async () => {
            attempts += 1;
            if (attempts === 1) throw new Error('transient network error');
            return { confirm: 'Xác nhận', language: 'Ngôn ngữ' };
        });
        configureLanguageLoaderForTests({
            loaders: { vi: viLoader },
            retryDelaysMs: [0],
        });

        const ok = await changeLanguage('vi');
        expect(ok).toBe(true);
        expect(viLoader).toHaveBeenCalledTimes(2);
        expect(getActiveLanguage()).toBe('vi');
        expect(getFailedLanguage()).toBeNull();
    });

    it('falls back to English on persistent failure without poisoning cache, and recovers on retry', async () => {
        let shouldFail = true;
        const deLoader = vi.fn(async () => {
            if (shouldFail) throw new Error('chunk fetch failed');
            return { confirm: 'Bestätigen', language: 'Sprache' };
        });
        configureLanguageLoaderForTests({
            loaders: { de: deLoader },
            retryDelaysMs: [0],
        });

        await changeLanguage('ko');
        expect(getActiveLanguage()).toBe('ko');

        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const ok = await changeLanguage('de');
        expect(ok).toBe(false);
        expect(warnSpy).toHaveBeenCalled();
        expect(deLoader).toHaveBeenCalledTimes(2); // initial + 1 retry
        // Must fall back to English (not stay on stale 'ko')
        expect(getActiveLanguage()).toBe('en');
        expect(language).toEqual(languageEnglish);
        expect(getDesiredLanguage()).toBe('de');
        expect(getFailedLanguage()).toBe('de');

        // Retry after recovery succeeds cleanly
        shouldFail = false;
        const retryOk = await retryLanguageLoad();
        expect(retryOk).toBe(true);
        expect(getActiveLanguage()).toBe('de');
        expect(getFailedLanguage()).toBeNull();
        expect(language.language).toBe('Sprache');
    });

    it('handles offline mode without retry delay and auto-retries when back online', async () => {
        setNavigatorOnLine(false);
        let offline = true;
        const zhLoader = vi.fn(async () => {
            if (offline) throw new Error('offline');
            return { confirm: '確認', language: '語言' };
        });
        configureLanguageLoaderForTests({
            loaders: { 'zh-Hant': zhLoader },
            retryDelaysMs: [5000], // would time out if retry ran while offline
        });

        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const ok = await changeLanguage('zh-Hant');
        expect(ok).toBe(false);
        expect(warnSpy).toHaveBeenCalled();
        // Offline skips backoff retries (attempts once in case SW cache already holds the chunk)
        expect(zhLoader).toHaveBeenCalledTimes(1);
        expect(getActiveLanguage()).toBe('en');
        expect(getFailedLanguage()).toBe('zh-Hant');

        // Network returns -> window 'online' event triggers automatic retry
        offline = false;
        setNavigatorOnLine(true);
        window.dispatchEvent(new Event('online'));
        await waitForLanguage();

        expect(zhLoader).toHaveBeenCalledTimes(2);
        expect(getActiveLanguage()).toBe('zh-Hant');
        expect(getFailedLanguage()).toBeNull();
        expect(language.language).toBe('語言');
    });

    it('supports offline relaunch when SW/cache serves the lazy language chunk while navigator.onLine is false', async () => {
        setNavigatorOnLine(false);
        const deLoader = vi.fn(async () => ({ confirm: 'Bestätigen', language: 'Sprache' }));
        configureLanguageLoaderForTests({
            loaders: { de: deLoader },
            retryDelaysMs: [5000],
        });

        localStorage.setItem('risu-lang', 'de');
        expect(await applyEarlyLanguage()).toBe(true);
        expect(deLoader).toHaveBeenCalledTimes(1);
        expect(getActiveLanguage()).toBe('de');
        expect(language.language).toBe('Sprache');
    });

    it('treats invalid non-object loader payloads as failures and falls back to English', async () => {
        configureLanguageLoaderForTests({
            loaders: { es: async () => null as any },
            retryDelaysMs: [],
        });

        vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(await changeLanguage('es')).toBe(false);
        expect(getActiveLanguage()).toBe('en');
        expect(getFailedLanguage()).toBe('es');
    });

    it('waitForLanguage respects timeoutMs when a load stalls', async () => {
        const stalled = createDeferred<Record<string, any>>();
        configureLanguageLoaderForTests({
            loaders: { de: () => stalled.promise },
            retryDelaysMs: [],
        });

        void changeLanguage('de');
        const settled = await waitForLanguage(20);
        expect(settled).toBe(false);
        expect(isLanguageLoading()).toBe(true);

        stalled.resolve({ confirm: 'Bestätigen' });
        expect(await waitForLanguage()).toBe(true);
        expect(getActiveLanguage()).toBe('de');
    });

    it('getLanguagePack loads for export without mutating active global language or localStorage', async () => {
        await changeLanguage('ko');
        const versionBefore = languageVersion.current;

        const pack = await getLanguagePack('ja');
        expect(pack).not.toBeNull();
        expect(pack?.confirm).toBe('確認');
        expect(pack?.language).toBe('言語');
        // Global state untouched
        expect(getActiveLanguage()).toBe('ko');
        expect(getDesiredLanguage()).toBe('ko');
        expect(language.language).toBe('언어');
        expect(localStorage.getItem('risu-lang')).toBe('ko');
        expect(languageVersion.current).toBe(versionBefore);

        // Failed getLanguagePack returns null without clobbering active state
        configureLanguageLoaderForTests({
            loaders: { de: async () => { throw new Error('offline'); } },
            retryDelaysMs: [],
        });
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(await getLanguagePack('de')).toBeNull();
        expect(getActiveLanguage()).toBe('ko');
        expect(getFailedLanguage()).toBeNull();
    });
});

describe('scripts/web/bundle-policy.mjs offline & lazy-language split rules', () => {
    it('keeps lazy language chunks out of mandatory startup JS while keeping them in offline core', () => {
        const output = [
            {
                type: 'chunk',
                fileName: 'assets/index-entry.js',
                isEntry: true,
                facadeModuleId: '/repo/src/web-entry.ts',
                imports: ['assets/main-core.js'],
                moduleIds: ['/repo/src/web-entry.ts'],
            },
            {
                type: 'chunk',
                fileName: 'assets/main-core.js',
                isEntry: false,
                facadeModuleId: '/repo/src/main.ts',
                imports: [],
                moduleIds: ['/repo/src/main.ts', '/repo/src/lang/index.ts', '/repo/src/lang/en.ts', '/repo/src/lang/ko.ts'],
            },
            {
                type: 'chunk',
                fileName: 'assets/de-chunk.js',
                isEntry: false,
                facadeModuleId: '/repo/src/lang/de.ts',
                imports: [],
                moduleIds: ['/repo/src/lang/de.ts', '/repo/src/lang/help.de.ts'],
            },
            {
                type: 'chunk',
                fileName: 'assets/zh-Hant-chunk.js',
                isEntry: false,
                facadeModuleId: '/repo/src/lang/zh-Hant.ts',
                imports: [],
                moduleIds: ['/repo/src/lang/zh-Hant.ts', '/repo/src/lang/help.zh-Hant.ts'],
            },
            {
                type: 'chunk',
                fileName: 'assets/transformers-big.js',
                isEntry: false,
                facadeModuleId: '/repo/node_modules/@huggingface/transformers/index.js',
                imports: [],
                moduleIds: ['/repo/node_modules/@huggingface/transformers/index.js'],
            },
        ];

        const { mandatory, lazyLangFiles } = collectBundleChunkSets(output);
        expect(mandatory.has('assets/index-entry.js')).toBe(true);
        expect(mandatory.has('assets/main-core.js')).toBe(true);
        expect(mandatory.has('assets/de-chunk.js')).toBe(false);
        expect(mandatory.has('assets/zh-Hant-chunk.js')).toBe(false);

        expect(lazyLangFiles.has('assets/de-chunk.js')).toBe(true);
        expect(lazyLangFiles.has('assets/zh-Hant-chunk.js')).toBe(true);

        // Offline core includes mandatory + lazy language chunks, excludes optional heavy ML bundles
        expect(isCoreOfflineAsset('assets/main-core.js', mandatory, lazyLangFiles)).toBe(true);
        expect(isCoreOfflineAsset('assets/de-chunk.js', mandatory, lazyLangFiles)).toBe(true);
        expect(isCoreOfflineAsset('assets/zh-Hant-chunk.js', mandatory, lazyLangFiles)).toBe(true);
        expect(isCoreOfflineAsset('assets/transformers-big.js', mandatory, lazyLangFiles)).toBe(false);
        expect(isCoreOfflineAsset('assets/rcbs2-A12-Z.wasm', mandatory, lazyLangFiles)).toBe(true);
        expect(isCoreOfflineAsset('assets/display.worker-A_1Z.js', mandatory, lazyLangFiles)).toBe(true);
        expect(isCoreOfflineAsset('assets/rcbs-optional.wasm', mandatory, lazyLangFiles)).toBe(false);
        expect(isCoreOfflineAsset('assets/translator.worker-optional.js', mandatory, lazyLangFiles)).toBe(false);
    });

    it('throws if a lazy language accidentally leaks into a mandatory startup chunk', () => {
        const output = [
            {
                type: 'chunk',
                fileName: 'assets/main-core.js',
                isEntry: true,
                facadeModuleId: '/repo/src/main.ts',
                imports: [],
                moduleIds: ['/repo/src/main.ts', '/repo/src/lang/de.ts'],
            },
        ];

        expect(() => collectBundleChunkSets(output)).toThrow(/Lazy language module leaked/);
    });
});
