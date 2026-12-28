/**
 * Language Settings Data
 *
 * Data-driven definition for LanguageSettings page.
 * Uses `.svelte.ts` extension to support reactive `langState` via Svelte 5 runes.
 */

import type { SettingItem } from './types';
import {
    changeLanguage,
    getDesiredLanguage,
    getFailedLanguage,
    getLanguagePack,
    isLanguageLoading,
    language,
} from 'src/lang';
import { languageEnglish } from 'src/lang/en';
import { selectFileByDom } from '../util';
import {
    alertConfirm,
    alertError,
    alertNormal,
    alertSelect,
    alertWait,
    notifyWarning,
} from '../alert';
import { downloadFile } from '../globalApi.svelte';
import {
    clearLLMCache,
    exportLLMCacheAsJSON,
    importLLMCacheFromJSON,
} from '../translator/translator';

// Read load state from the language service. A DB rebase, automatic online
// retry, or a translation export may overlap a dropdown selection.
export const langState = $state({
    changed: false,
    get loading() { return isLanguageLoading(); },
    get failed() { return getFailedLanguage() !== null; },
    get failedLang() { return getFailedLanguage() ?? ''; },
});

let langChangeSeq = 0;

async function applyUiLanguageSelection(targetLang: string): Promise<void> {
    const seq = ++langChangeSeq;
    const ok = await changeLanguage(targetLang);
    if (seq !== langChangeSeq || getDesiredLanguage() !== targetLang) return;
    if (!ok && getFailedLanguage() === targetLang) {
        notifyWarning(`Failed to load language pack (${targetLang}). Using English for now. Retry when back online.`);
    }
    langState.changed = true;
}

export const languageSettingsItems: SettingItem[] = [
    // UI Language
    {
        id: 'lang.uiLanguage',
        type: 'select',
        labelKey: 'UiLanguage',
        bindKey: 'language',
        helpKey: 'UiLanguage',
        classes: 'mt-4',
        options: {
            selectOptions: [
                { value: 'ko', label: '한국어' },
                { value: 'en', label: 'English' },
                { value: 'ja', label: '日本語' },
                { value: 'cn', label: '中文 (简体)' },
                { value: 'zh-Hant', label: '中文 (繁體)' },
                { value: 'de', label: 'Deutsch' },
                { value: 'es', label: 'Español' },
                { value: 'vi', label: 'Tiếng Việt' },
                { value: 'translang', label: '[Translate in your own language]' },
            ],
        },
        onChange: async (val, ctx) => {
            if (val === 'translang') {
                // Export is an action. Never save the action as a locale or
                // cancel/restart an in-flight selection to export a file.
                ctx.db.language = getDesiredLanguage();
                try {
                    const j = await alertSelect([
                        'Continue Translating Existing Language',
                        'Make a new language',
                    ]);
                    const choice = parseInt(j, 10);

                    if (choice === 0) {
                        const langs = ['ko', 'ja', 'cn', 'zh-Hant', 'de', 'es', 'vi'] as const;
                        const langIdx = parseInt(await alertSelect([...langs]), 10);
                        const selectedLang = langs[langIdx];
                        if (selectedLang) {
                            alertWait(language.loading);
                            const pack = await getLanguagePack(selectedLang);
                            if (!pack) {
                                alertError(
                                    `Failed to load language pack (${selectedLang}). Please check your connection and try again.`,
                                );
                            } else {
                                await downloadFile(
                                    'lang.json',
                                    new TextEncoder().encode(JSON.stringify(pack, null, 4)),
                                );
                                alertNormal(
                                    'Downloaded JSON, translate it, and send it to the dev by discord DM and email. I will add it to the next version.',
                                );
                            }
                        }
                    } else if (choice === 1) {
                        await downloadFile(
                            'lang.json',
                            new TextEncoder().encode(JSON.stringify(languageEnglish, null, 4)),
                        );
                        alertNormal(
                            'Downloaded JSON, translate it, and send it to the dev by discord DM and email. I will add it to the next version.',
                        );
                    }
                } catch (error) {
                    alertError(error);
                }
                return;
            }

            const targetLang = typeof val === 'string' ? val : ctx.db.language;
            await applyUiLanguageSelection(targetLang);
        },
    },

    {
        id: 'lang.loadingNotice',
        type: 'header',
        labelKey: 'loading',
        fallbackLabel: 'Loading...',
        options: { level: 'span' },
        classes: 'text-sm',
        condition: () => langState.loading,
    },

    {
        id: 'lang.restartWarn',
        type: 'header',
        labelKey: 'languageRestartHint',
        fallbackLabel: 'Close the settings to take effect',
        options: { level: 'span' },
        classes: 'bg-red-500 text-sm',
        condition: () => langState.changed && !langState.loading,
    },

    {
        id: 'lang.retryLoad',
        type: 'button',
        fallbackLabel: 'Language pack failed to load (using English)',
        classes: 'mt-2',
        condition: () => langState.failed && !langState.loading,
        getValue: () => language.renderGuard.retry,
        options: {
            onClick: async () => {
                const retryLang = langState.failedLang || getDesiredLanguage();
                await applyUiLanguageSelection(retryLang);
            },
        },
    },

    // Translator Base
    {
        id: 'lang.translatorLang',
        type: 'select',
        labelKey: 'translatorLanguage',
        bindKey: 'translator',
        helpKey: 'translatorLanguage',
        classes: 'mt-4',
        options: {
            selectOptions: [
                { value: '', labelKey: 'disabled' },
                { value: 'ko', label: 'Korean' },
                { value: 'ru', label: 'Russian' },
                { value: 'zh', label: 'Chinese' },
                { value: 'zh-TW', label: 'Chinese (Traditional)', condition: (ctx) => ctx.db.translatorType === 'google' },
                { value: 'fa', label: 'Persian (Farsi)', condition: (ctx) => ctx.db.translatorType === 'google' },
                { value: 'ja', label: 'Japanese' },
                { value: 'fr', label: 'French' },
                { value: 'es', label: 'Spanish' },
                { value: 'pt', label: 'Portuguese' },
                { value: 'de', label: 'German' },
                { value: 'id', label: 'Indonesian' },
                { value: 'ms', label: 'Malaysian' },
                { value: 'uk', label: 'Ukranian' },
            ],
        },
    },

    {
        id: 'lang.translatorType',
        type: 'select',
        labelKey: 'translatorType',
        bindKey: 'translatorType',
        helpKey: 'translatorType',
        classes: 'mt-4',
        condition: (ctx) => !!ctx.db.translator,
        options: {
            selectOptions: [
                { value: 'google', label: 'Google' },
                { value: 'deepl', label: 'DeepL' },
                { value: 'llm', label: 'Ax. Model' },
                { value: 'deeplX', label: 'DeepL X' },
                { value: 'bergamot', label: 'Firefox' },
            ],
        },
    },

    // Translator Specific Configurations
    {
        id: 'lang.deeplKey',
        type: 'text',
        labelKey: 'deeplKey',
        bindPath: 'deeplOptions.key',
        helpKey: 'deeplKey',
        classes: 'mt-4',
        condition: (ctx) => !!ctx.db.translator && ctx.db.translatorType === 'deepl',
    },

    {
        id: 'lang.deeplFree',
        type: 'check',
        labelKey: 'deeplFreeKey',
        bindPath: 'deeplOptions.freeApi',
        helpKey: 'deeplFreeKey',
        classes: 'mt-2',
        condition: (ctx) => !!ctx.db.translator && ctx.db.translatorType === 'deepl',
    },

    {
        id: 'lang.deeplXUrl',
        type: 'text',
        labelKey: 'deeplXUrl',
        bindPath: 'deeplXOptions.url',
        helpKey: 'deeplXUrl',
        classes: 'mt-4',
        condition: (ctx) => !!ctx.db.translator && ctx.db.translatorType === 'deeplX',
    },

    {
        id: 'lang.deeplXToken',
        type: 'text',
        labelKey: 'deeplXToken',
        bindPath: 'deeplXOptions.token',
        helpKey: 'deeplXToken',
        classes: 'mt-4',
        condition: (ctx) => !!ctx.db.translator && ctx.db.translatorType === 'deeplX',
    },

    {
        id: 'lang.llmPresets',
        type: 'custom',
        componentId: 'TranslatorPresetSettings',
        condition: (ctx) => !!ctx.db.translator && ctx.db.translatorType === 'llm',
    },

    {
        id: 'lang.googleSourceLang',
        type: 'select',
        labelKey: 'sourceLanguage',
        bindKey: 'translatorInputLanguage',
        helpKey: 'sourceLanguage',
        classes: 'mt-4',
        condition: (ctx) => !!ctx.db.translator && ctx.db.translatorType === 'google',
        options: {
            selectOptions: [
                { value: 'auto', label: 'Auto' },
                { value: 'en', label: 'English' },
                { value: 'zh', label: 'Chinese' },
                { value: 'ja', label: 'Japanese' },
                { value: 'ko', label: 'Korean' },
                { value: 'fr', label: 'French' },
                { value: 'es', label: 'Spanish' },
                { value: 'de', label: 'German' },
                { value: 'ru', label: 'Russian' },
            ],
        },
    },
    // moved from Advanced (Google translator only)
    {
        id: 'adv.exp.googleTrans', type: 'check', fallbackLabel: 'New Google Translate Experimental', bindKey: 'useExperimentalGoogleTranslator',
        condition: (ctx) => ctx.db.useExperimental && !!ctx.db.translator && ctx.db.translatorType === 'google', helpKey: 'unrecommendedNewGoogleTrans', helpUnrecommended: true, classes: 'mt-4'
    },

    {
        id: 'lang.bergamotHtml',
        type: 'check',
        labelKey: 'htmlTranslation',
        bindKey: 'htmlTranslation',
        helpKey: 'htmlTranslation',
        classes: 'mt-4',
        condition: (ctx) => !!ctx.db.translator && ctx.db.translatorType === 'bergamot',
    },

    // General Translation Options
    {
        id: 'lang.autoTranslate',
        type: 'check',
        labelKey: 'autoTranslation',
        bindKey: 'autoTranslate',
        helpKey: 'autoTranslation',
        classes: 'mt-2',
        condition: (ctx) => !!ctx.db.translator,
    },
    // moved from Advanced
    { id: 'adv.noWaitTrans', type: 'check', labelKey: 'noWaitForTranslate', bindKey: 'noWaitForTranslate', helpKey: 'noWaitForTranslate', classes: 'mt-4', condition: (ctx) => !!ctx.db.translator },

    {
        id: 'lang.combineTranslation',
        type: 'check',
        labelKey: 'combineTranslation',
        bindKey: 'combineTranslation',
        helpKey: 'combineTranslation',
        classes: 'mt-4',
        condition: (ctx) => !!ctx.db.translator,
    },

    {
        id: 'lang.legacyTranslation',
        type: 'check',
        labelKey: 'legacyTranslation',
        bindKey: 'legacyTranslation',
        helpKey: 'legacyTranslation',
        classes: 'mt-4',
        condition: (ctx) => !!ctx.db.translator,
    },

    {
        id: 'lang.translateBeforeHTML',
        type: 'check',
        labelKey: 'translateBeforeHTMLFormatting',
        bindKey: 'translateBeforeHTMLFormatting',
        helpKey: 'translateBeforeHTMLFormatting',
        classes: 'mt-4',
        condition: (ctx) => !!ctx.db.translator && ctx.db.translatorType === 'llm',
    },

    {
        id: 'lang.autoTranslateCachedOnly',
        type: 'check',
        labelKey: 'autoTranslateCachedOnly',
        bindKey: 'autoTranslateCachedOnly',
        helpKey: 'autoTranslateCachedOnly',
        classes: 'mt-4',
        condition: (ctx) => !!ctx.db.translator && ctx.db.translatorType === 'llm',
    },

    {
        id: 'lang.exportCache',
        type: 'button',
        labelKey: 'exportTranslationCache',
        classes: 'mt-4',
        condition: (ctx) => !!ctx.db.translator && ctx.db.translatorType === 'llm',
        options: {
            buttonLabelKey: 'settingActionExport',
            onClick: async () => {
                alertWait(language.loading);
                try {
                    const cache = await exportLLMCacheAsJSON();
                    const entries = Object.keys(cache).length;
                    if (entries === 0) {
                        alertNormal(language.exportTranslationCacheEmpty);
                        return;
                    }
                    const json = JSON.stringify(cache, null, 2);
                    await downloadFile('translation_cache.json', new TextEncoder().encode(json));
                    alertNormal(language.exportTranslationCacheSuccess);
                } catch (e: any) {
                    alertError(e?.message ?? String(e));
                }
            },
        },
    },

    {
        id: 'lang.importCache',
        type: 'button',
        labelKey: 'importTranslationCache',
        classes: 'mt-2',
        condition: (ctx) => !!ctx.db.translator && ctx.db.translatorType === 'llm',
        options: {
            buttonLabelKey: 'settingActionImport',
            onClick: async () => {
                try {
                    const files = await selectFileByDom(['json']);
                    if (!files || files.length === 0) return;
                    if (!files[0].name.endsWith('.json')) {
                        alertError('Invalid file type. Please select a .json file.');
                        return;
                    }
                    const text = await files[0].text();
                    const data = JSON.parse(text);
                    if (typeof data !== 'object' || data === null || Array.isArray(data)) {
                        alertError('Invalid JSON format');
                        return;
                    }
                    for (const [key, value] of Object.entries(data)) {
                        if (typeof key !== 'string' || typeof value !== 'string') {
                            alertError('Invalid JSON format');
                            return;
                        }
                    }
                    const confirmed = await alertConfirm(language.importTranslationCacheConfirm);
                    if (!confirmed) return;
                    alertWait(language.loading);
                    const { count, failed } = await importLLMCacheFromJSON(
                        data as Record<string, string>,
                    );
                    if (failed > 0) {
                        alertError(
                            language.importTranslationCacheFailed
                                .replace('{0}', String(count))
                                .replace('{1}', String(failed)),
                        );
                    } else {
                        alertNormal(
                            language.importTranslationCacheSuccess.replace('{0}', String(count)),
                        );
                    }
                } catch (e: any) {
                    alertError(e?.message ?? String(e));
                }
            },
        },
    },

    {
        id: 'lang.clearCache',
        type: 'button',
        labelKey: 'clearTranslationCache',
        classes: 'mt-2',
        condition: (ctx) => !!ctx.db.translator && ctx.db.translatorType === 'llm',
        options: {
            buttonLabelKey: 'settingActionClear',
            buttonVariant: 'destructive',
            onClick: async () => {
                try {
                    const confirmed = await alertConfirm(language.clearTranslationCacheConfirm);
                    if (!confirmed) return;
                    alertWait(language.loading);
                    await clearLLMCache();
                    alertNormal(language.clearTranslationCacheSuccess);
                } catch (e: any) {
                    alertError(e?.message ?? String(e));
                }
            },
        },
    },
];
