import merge from "lodash/merge";
import { languageEnglish } from "./en";
import { languageKorean } from "./ko";
import { performanceFeatures } from '../ts/performanceOptions';
import { createSubscriber } from 'svelte/reactivity';
import { handleOptionalChunkError } from '../ts/optionalChunk';

export const EAGER_LANGUAGES = ['en', 'ko'] as const;
export const LAZY_LANGUAGES = ['cn', 'de', 'ja', 'vi', 'zh-Hant', 'es'] as const;
export const SUPPORTED_LANGUAGES = [...EAGER_LANGUAGES, ...LAZY_LANGUAGES] as const;

export type EagerLanguageCode = (typeof EAGER_LANGUAGES)[number];
export type LazyLanguageCode = (typeof LAZY_LANGUAGES)[number];
export type SupportedLanguageCode = (typeof SUPPORTED_LANGUAGES)[number];

export interface ChangeLanguageOptions {
    /**
     * When true (pre-auth early startup), synchronously apply minimal login/dialog
     * strings for an unloaded lazy language while the full dictionary loads in parallel.
     */
    early?: boolean;
}

type LanguageDictionary = typeof languageEnglish;
type LanguagePartial = Record<string, any>;
type LazyLanguageLoader = (retry?: Promise<Record<string, LanguagePartial>>) => Promise<LanguagePartial>;
type LanguageListener = (version: number) => void;

const LAZY_LANGUAGE_SET = new Set<string>(LAZY_LANGUAGES);

const DEFAULT_LAZY_LOADERS: Record<LazyLanguageCode, LazyLanguageLoader> = {
    cn: retry => (retry ?? import("./cn")).then(m => m.languageChinese),
    de: retry => (retry ?? import("./de")).then(m => m.languageGerman),
    ja: retry => (retry ?? import("./ja")).then(m => m.languageJapanese),
    vi: retry => (retry ?? import("./vi")).then(m => m.languageVietnamese),
    'zh-Hant': retry => (retry ?? import("./zh-Hant")).then(m => m.languageChineseTraditional),
    es: retry => (retry ?? import("./es")).then(m => m.languageSpanish),
};

// Chromium retains a failed dynamic import for the lifetime of the page.
// A fragment changes the module identity without changing the HTTP URL or
// the service worker cache key. Never import a URL taken from an exception.
const failedImports = new Set<LazyLanguageCode>();
let retrySequence = 0;
function retryChunk(code: LazyLanguageCode) {
    if (!failedImports.has(code) || typeof document === 'undefined') return;
    const asset = document.head.querySelector<HTMLMetaElement>('meta[name="risupost-pack-' + code + '"]')?.content;
    if (!asset || !new RegExp('^assets/' + code + '-[a-zA-Z0-9_-]+\\.js$').test(asset)) return;
    const url = new URL(import.meta.env.BASE_URL + asset, location.href);
    url.hash = 'retry-' + ++retrySequence;
    return import(/* @vite-ignore */ url.href);
}

// Minimal pre-auth strings copied verbatim from the 6 lazy language files so
// pre-login prompts (e.g. server password prompt) never flash in English while
// the full lazy dictionary chunk downloads in parallel.
const EARLY_PRE_AUTH_STRINGS: Record<LazyLanguageCode, LanguagePartial> = {
    cn: {
        setNodePassword: "设置密码以提升安全性",
        inputNodePassword: "输入密码。如果忘记密码，请删除服务器文档中的 save/__password.txt 并重启服务器。",
        confirm: "确定",
        cancel: "取消",
        error: "错误",
        loading: "加载中",
    },
    de: {
        setNodePassword: "Legen Sie Ihr Passwort für die Sicherheit fest",
        inputNodePassword: "Geben Sie Ihr Passwort ein. Wenn Sie sich nicht erinnern können, entfernen Sie save/__password.txt in Ihren Serverdateien und starten Sie den Server neu",
        confirm: "Bestätigen",
        cancel: "Abbrechen",
        error: "Fehler",
        loading: "Laden",
    },
    ja: {
        confirm: "確認",
        cancel: "キャンセル",
    },
    vi: {
        setNodePassword: "Đặt mật khẩu của bạn để bảo mật",
        inputNodePassword: "Nhập mật khẩu của bạn. nếu bạn không nhớ, hãy xóa save/__password.txt trong tệp máy chủ của bạn và khởi động lại máy chủ.",
        confirm: "Xác nhận",
        cancel: "Hủy bỏ",
        error: "Lỗi",
        loading: "Đang tải",
    },
    'zh-Hant': {
        setNodePassword: "設定密碼以提升安全性",
        inputNodePassword: "輸入您的密碼。若忘記密碼，請刪除伺服器檔案中的 save/__password.txt 後重新啟動伺服器",
        confirm: "確認",
        cancel: "取消",
        error: "錯誤",
        loading: "載入中",
    },
    es: {
        setNodePassword: "Establece tu contraseña para la seguridad",
        inputNodePassword: "Ingresa tu contraseña. si no la recuerdas, elimina save/__password.txt en tus archivos de servidor y reinicia el servidor.",
        confirm: "Confirmar",
        cancel: "Cancelar",
        error: "Error",
        loading: "Cargando",
    },
};

let dictionary: LanguageDictionary = languageEnglish;

const mergedCache = new Map<SupportedLanguageCode, LanguageDictionary>();
const inflightLoads = new Map<LazyLanguageCode, Promise<LanguageDictionary>>();
const languageListeners = new Set<LanguageListener>();

// Keep the long-standing language.key API. A late pack (including an online
// retry) invalidates readers, without remounting a form and losing its edits.
const trackDictionary = createSubscriber(update => {
    languageListeners.add(update);
    return () => { languageListeners.delete(update); };
});
export const language: LanguageDictionary = new Proxy({} as LanguageDictionary, {
    get(_, key) { trackDictionary(); return Reflect.get(dictionary, key); },
    has(_, key) { trackDictionary(); return Reflect.has(dictionary, key); },
    ownKeys() { trackDictionary(); return Reflect.ownKeys(dictionary); },
    getOwnPropertyDescriptor(_, key) { trackDictionary(); return Reflect.getOwnPropertyDescriptor(dictionary, key); },
});

let invalidateStatus: (() => void) | undefined;
const trackStatus = createSubscriber(update => {
    invalidateStatus = update;
    return () => { invalidateStatus = undefined; };
});

let loaderOverrides: Partial<Record<LazyLanguageCode, LazyLanguageLoader>> = {};
let retryDelaysMs: number[] = [200];

let activeLanguage: SupportedLanguageCode = 'en';
let desiredLanguage: SupportedLanguageCode = 'en';
let failedLanguage: LazyLanguageCode | null = null;
let currentLanguageVersion = 0;
let requestSeq = 0;
let pendingSeq = 0;
let pendingPromise: Promise<boolean> | null = null;
let onlineRetryRegistered = false;

export const languageVersion = {
    subscribe(listener: LanguageListener): () => void {
        languageListeners.add(listener);
        listener(currentLanguageVersion);
        return () => {
            languageListeners.delete(listener);
        };
    },
    get current(): number {
        return currentLanguageVersion;
    },
};

export function isLazyLanguage(lang: string): lang is LazyLanguageCode {
    return LAZY_LANGUAGE_SET.has(lang);
}

export function normalizeLanguageCode(lang: string | null | undefined): SupportedLanguageCode {
    if (lang === 'ko') return 'ko';
    if (typeof lang === 'string' && isLazyLanguage(lang)) return lang;
    return 'en';
}

export function getActiveLanguage(): SupportedLanguageCode {
    return activeLanguage;
}

export function getDesiredLanguage(): SupportedLanguageCode {
    return desiredLanguage;
}

export function getFailedLanguage(): LazyLanguageCode | null {
    trackStatus();
    return failedLanguage;
}

export function isLanguageLoading(): boolean {
    trackStatus();
    return pendingPromise !== null;
}

function notifyLanguageChanged() {
    currentLanguageVersion += 1;
    for (const listener of [...languageListeners]) {
        try {
            listener(currentLanguageVersion);
        } catch (error) {
            console.error('[lang] language change listener failed:', error);
        }
    }
}

function applyLanguageObject(next: LanguageDictionary, code: SupportedLanguageCode) {
    const changed = dictionary !== next || activeLanguage !== code;
    dictionary = next;
    activeLanguage = code;
    invalidateStatus?.();
    if (changed) {
        notifyLanguageChanged();
    }
}

function persistLanguageCode(code: SupportedLanguageCode) {
    try {
        localStorage.setItem('risu-lang', code);
    } catch {}
}

function mergeLanguagePack(partial: LanguagePartial): LanguageDictionary {
    return merge({}, languageEnglish, partial) as LanguageDictionary;
}

function getEagerLanguagePack(code: EagerLanguageCode): LanguageDictionary {
    if (code === 'en') return languageEnglish;
    let cached = mergedCache.get('ko');
    if (!cached) {
        cached = mergeLanguagePack(languageKorean);
        mergedCache.set('ko', cached);
    }
    return cached;
}

function isNavigatorOffline(): boolean {
    return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function handleWindowOnline() {
    if (failedLanguage && desiredLanguage === failedLanguage && !pendingPromise) {
        void changeLanguage(failedLanguage);
    }
}

function ensureOnlineRetryListener() {
    if (onlineRetryRegistered) return;
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    onlineRetryRegistered = true;
    window.addEventListener('online', handleWindowOnline);
}

async function fetchLazyLanguageWithRetry(lang: LazyLanguageCode): Promise<LanguageDictionary> {
    const loader = loaderOverrides[lang] ?? DEFAULT_LAZY_LOADERS[lang];
    const delays = isNavigatorOffline() ? [] : retryDelaysMs;
    let lastError: unknown;
    for (let attempt = 0; attempt <= delays.length; attempt++) {
        if (attempt > 0) {
            const delay = delays[attempt - 1];
            if (delay > 0) {
                await new Promise<void>((resolve) => setTimeout(resolve, delay));
            }
            if (isNavigatorOffline()) {
                break;
            }
        }
        try {
            const partial = await loader(loaderOverrides[lang] ? undefined : retryChunk(lang));
            if (!partial || typeof partial !== 'object') {
                throw new Error(`Invalid language pack: ${lang}`);
            }
            failedImports.delete(lang);
            return mergeLanguagePack(partial);
        } catch (error) {
            handleOptionalChunkError(error);
            if (!loaderOverrides[lang]) failedImports.add(lang);
            lastError = error;
        }
    }
    throw lastError;
}

function loadLazyLanguagePack(lang: LazyLanguageCode): Promise<LanguageDictionary> {
    const cached = mergedCache.get(lang);
    if (cached) return Promise.resolve(cached);

    const existing = inflightLoads.get(lang);
    if (existing) return existing;

    const loadPromise = fetchLazyLanguageWithRetry(lang)
        .then((merged) => {
            mergedCache.set(lang, merged);
            return merged;
        })
        .finally(() => {
            if (inflightLoads.get(lang) === loadPromise) {
                inflightLoads.delete(lang);
            }
        });

    inflightLoads.set(lang, loadPromise);
    return loadPromise;
}

/**
 * Load and return the full merged dictionary for `lang` without modifying the
 * active global `language` state or `localStorage`. Returns `null` if a lazy
 * language pack fails to load.
 */
export async function getLanguagePack(lang: string): Promise<LanguageDictionary | null> {
    const normalized = normalizeLanguageCode(lang);
    if (!isLazyLanguage(normalized)) {
        return getEagerLanguagePack(normalized);
    }
    try {
        return await loadLazyLanguagePack(normalized);
    } catch (error) {
        console.warn(`[lang] failed to load language pack "${normalized}":`, error);
        return null;
    }
}

export function changeLanguage(lang: string, options?: ChangeLanguageOptions): Promise<boolean> {
    const normalized = normalizeLanguageCode(lang);
    if (pendingPromise && desiredLanguage === normalized) return pendingPromise;
    const seq = ++requestSeq;
    desiredLanguage = normalized;
    persistLanguageCode(normalized);

    if (!isLazyLanguage(normalized)) {
        failedLanguage = null;
        pendingPromise = null;
        pendingSeq = 0;
        applyLanguageObject(getEagerLanguagePack(normalized), normalized);
        return Promise.resolve(true);
    }

    const cached = mergedCache.get(normalized);
    if (cached) {
        failedLanguage = null;
        pendingPromise = null;
        pendingSeq = 0;
        applyLanguageObject(cached, normalized);
        return Promise.resolve(true);
    }

    if (options?.early && activeLanguage === 'en') {
        const earlyStrings = EARLY_PRE_AUTH_STRINGS[normalized];
        if (earlyStrings) {
            applyLanguageObject(mergeLanguagePack(earlyStrings), 'en');
        }
    }

    const task: Promise<boolean> = loadLazyLanguagePack(normalized)
        .then((merged) => {
            if (seq !== requestSeq) {
                return false;
            }
            failedLanguage = null;
            applyLanguageObject(merged, normalized);
            return true;
        })
        .catch((error) => {
            if (seq !== requestSeq) {
                return false;
            }
            console.warn(`[lang] failed to load language "${normalized}", falling back to English:`, error);
            failedLanguage = normalized;
            ensureOnlineRetryListener();
            applyLanguageObject(languageEnglish, 'en');
            return false;
        })
        .finally(() => {
            if (pendingSeq === seq) {
                pendingPromise = null;
                pendingSeq = 0;
                invalidateStatus?.();
            }
        });

    pendingSeq = seq;
    pendingPromise = task;
    invalidateStatus?.();
    return task;
}

/**
 * Wait until the latest in-flight language change settles (or until `timeoutMs`
 * elapses). Never rejects.
 */
export async function waitForLanguage(timeoutMs?: number): Promise<boolean> {
    if (!pendingPromise) {
        return failedLanguage === null;
    }
    const deadline = typeof timeoutMs === 'number' && timeoutMs > 0 ? Date.now() + timeoutMs : null;
    while (pendingPromise) {
        const current = pendingPromise;
        if (deadline === null) {
            await current;
            continue;
        }
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
            return false;
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timedOut = await Promise.race([
            current.then(() => false),
            new Promise<boolean>((resolve) => {
                timer = setTimeout(() => resolve(true), remaining);
            }),
        ]);
        if (timer !== undefined) clearTimeout(timer);
        if (timedOut) {
            return false;
        }
    }
    return failedLanguage === null;
}

export function retryLanguageLoad(): Promise<boolean> {
    if (failedLanguage && desiredLanguage === failedLanguage) {
        return changeLanguage(failedLanguage);
    }
    return waitForLanguage();
}

// BCP 47 locale for Intl APIs. Risu uses its own short codes internally
// (e.g. 'cn'/'zh-Hant') which are not valid IETF tags, so map to canonical
// forms when passing to Intl.RelativeTimeFormat / Intl.DateTimeFormat.
const LOCALE_MAP: Record<string, string> = {
    en: 'en',
    ko: 'ko',
    ja: 'ja-JP',
    cn: 'zh-CN',
    'zh-Hant': 'zh-TW',
    de: 'de',
    vi: 'vi',
    es: 'es',
};

export function getCurrentLocale(): string {
    let cached: string | null = null;
    try { cached = localStorage.getItem('risu-lang'); } catch {}
    if (cached && LOCALE_MAP[cached]) return LOCALE_MAP[cached];
    return (typeof navigator !== 'undefined' && navigator.language) || 'en';
}

/**
 * Apply cached language before DB is loaded.
 * This allows pre-auth UI (e.g. password prompt) to appear in the user's language
 * while overlapping full dictionary loading with auth/DB bootstrap.
 */
export function applyEarlyLanguage(): Promise<boolean> {
    if (!performanceFeatures.lazyLanguages) {
        for (const lang of LAZY_LANGUAGES) void getLanguagePack(lang);
    }
    try {
        const cached = localStorage.getItem('risu-lang');
        if (cached) {
            return changeLanguage(cached, { early: true });
        }
    } catch {}
    return Promise.resolve(true);
}

/** Internal test configuration hook (not used by production code). */
export function configureLanguageLoaderForTests(options?: {
    loaders?: Partial<Record<LazyLanguageCode, LazyLanguageLoader>>;
    retryDelaysMs?: number[];
}) {
    loaderOverrides = options?.loaders ?? {};
    retryDelaysMs = options?.retryDelaysMs ?? [200];
}

/** Internal test state reset hook (not used by production code). */
export function resetLanguageStateForTests() {
    requestSeq += 1;
    pendingSeq = 0;
    pendingPromise = null;
    activeLanguage = 'en';
    desiredLanguage = 'en';
    failedLanguage = null;
    dictionary = languageEnglish;
    mergedCache.clear();
    inflightLoads.clear();
    failedImports.clear();
    loaderOverrides = {};
    retryDelaysMs = [200];
    if (onlineRetryRegistered && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('online', handleWindowOnline);
    }
    onlineRetryRegistered = false;
}
