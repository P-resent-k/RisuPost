import type { themePreset } from 'src/ts/storage/databaseTypes'
import type { ThemeDesign } from './catalog'

export type ThemeSources = Record<string, string>

export const variants = ['standard', 'themed'] as const
export type ThemeVariant = typeof variants[number]
export const variantNames = {
    ko: { standard: '기본형', themed: '전용형' },
    en: { standard: 'Standard', themed: 'Themed' },
}

export function previewName(id: string, variant: ThemeVariant, phone = false) {
    return id + (variant === 'standard' ? '-standard' : '') + (phone ? '-phone' : '') + '.jpg'
}

export function presetName(design: ThemeDesign, locale: 'ko' | 'en', variant: ThemeVariant) {
    return `[${variantNames[locale][variant]}] ${design[locale].name}`
}

export function presetFile(index: number, id: string, variant: ThemeVariant) {
    return String(index + 1).padStart(2, '0') + '-' + id + '-' + variant + '.risutheme'
}

// Keep the theme self-contained when copied, synced, or exported from Display.
// Only bundled source files are read. Never interpolate character or user data.
export function themeStyle(design: ThemeDesign, files: ThemeSources, variant: ThemeVariant = 'themed'): string {
    function read(path: string) {
        if (!files[path]) throw new Error(`Missing New UI theme file ${path}`)
        return files[path].trim().replace(/\r\n/g, '\n')
    }
    const sheet = read('./base.css') + '\n\n' + read(`./${design.id}.css`) +
        (variant === 'standard' ? '\n\n' + read('./standard.css') : '')
    return sheet.replace(/url\("(\.\/art\/[\w-]+\.svg)"\)/g, (_, path) =>
        `url("data:image/svg+xml,${encodeURIComponent(read(path).replace(/>\s+</g, '><'))}")`)
}

// importThemePreset fills the other fields from the app template. In the
// gallery they come from the user's saved preset, preserving unrelated options.
export function themeFields(design: ThemeDesign, files: ThemeSources, locale: 'ko' | 'en', variant: ThemeVariant = 'themed') {
    const c = design.color
    return {
        name: presetName(design, locale, variant),
        theme: '',
        guiHTML: '',
        customCSS: themeStyle(design, files, variant),
        customBackground: '',
        nodeOnlyStandardChatWidth: design.width ?? 'standard',
        newUiNavigation: variant === 'standard' ? 'standard' : design.navigation,
        colorSchemeName: 'custom',
        colorScheme: { ...c },
        textTheme: 'custom',
        customTextTheme: {
            FontColorStandard: c.textcolor, FontColorBold: c.textcolor,
            FontColorItalic: c.textcolor2, FontColorItalicBold: c.textcolor2,
            FontColorQuote1: design.voice, FontColorQuote2: design.reply,
        },
        lineHeight: design.lineHeight,
    } satisfies Partial<themePreset>
}

type GalleryFields = ReturnType<typeof themeFields>

// A renamed design can be reused. Keep edits by creating a fresh copy when
// any field controlled by the design has changed.
export function galleryIndex(presets: Pick<themePreset, keyof GalleryFields>[], fields: GalleryFields) {
    const matches = (saved: object, expected: object) =>
        Object.entries(expected).every(([key, value]) => saved?.[key] === value)
    return presets.findIndex(p =>
        p.theme === fields.theme && p.customCSS === fields.customCSS &&
        p.guiHTML === fields.guiHTML && p.customBackground === fields.customBackground &&
        p.lineHeight === fields.lineHeight && p.nodeOnlyStandardChatWidth === fields.nodeOnlyStandardChatWidth &&
        (p.newUiNavigation ?? 'standard') === fields.newUiNavigation &&
        p.colorSchemeName === fields.colorSchemeName && matches(p.colorScheme, fields.colorScheme) &&
        p.textTheme === fields.textTheme && matches(p.customTextTheme, fields.customTextTheme))
}

export function galleryName(presets: Pick<themePreset, 'name'>[], name: string) {
    const names = new Set(presets.map(p => p.name))
    let candidate = name
    for (let n = 2; names.has(candidate); ++n) candidate = `${name} (${n})`
    return candidate
}
