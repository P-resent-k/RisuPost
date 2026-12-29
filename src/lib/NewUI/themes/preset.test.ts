import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { newUiLayouts, normalizeNavigation } from 'src/ts/gui/newUiLayouts'
import { clockTime, itemNumber, lastLine } from '../layouts/navigation'
import { designs } from './catalog'
import { galleryIndex, galleryName, presetName, previewName, themeFields, themeStyle, variants } from './preset'

// Vitest stubs CSS imports. Read the actual source used by the packager.
const root = 'src/lib/NewUI/themes/'
const files: Record<string, string> = {}
for (const name of ['base', 'standard', ...designs.map(d => d.id)]) {
    files['./' + name + '.css'] = readFileSync(root + name + '.css', 'utf8')
}
for (const name of readdirSync(root + 'art')) {
    files['./art/' + name] = readFileSync(root + 'art/' + name, 'utf8')
}
const pictures = import.meta.glob('./preview/*.jpg')

function luminance(hex: string) {
    const [r, g, b] = [1, 3, 5].map(start => {
        const s = parseInt(hex.slice(start, start + 2), 16) / 255
        return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4
    })
    return .2126 * r + .7152 * g + .0722 * b
}

function contrast(a: string, b: string) {
    const x = luminance(a), y = luminance(b)
    return (Math.max(x, y) + .05) / (Math.min(x, y) + .05)
}

describe('New UI themes', () => {
    it('ships separately named standard and themed versions with desktop and phone previews', () => {
        expect(designs).toHaveLength(20)
        for (const key of ['ko', 'en'] as const) {
            const names = designs.flatMap(d => variants.map(v => presetName(d, key, v)))
            expect(new Set(names).size).toBe(40)
        }
        expect(new Set(designs.flatMap(d => variants.map(v => themeStyle(d, files, v)))).size).toBe(40)
        for (const d of designs) {
            for (const v of variants) {
                for (const phone of [true, false]) {
                    expect(pictures['./preview/' + previewName(d.id, v, phone)]).toBeDefined()
                }
            }
        }
    })

    it.each(designs)('bundles $id as local styles for the standard renderer', (design) => {
        const p = themeFields(design, files, 'ko')
        expect(p).toMatchObject({ theme: '', guiHTML: '', customBackground: '', name: '[전용형] ' + design.ko.name })
        expect(p).not.toHaveProperty('zoomsize')
        expect(p).not.toHaveProperty('hideAllImages')
        const styles = p.customCSS.replace(/url\("data:image\/svg\+xml,[^"]+"\)/g, '')
        expect(p.newUiNavigation).toBe(design.id === 'discord' ? 'channels' : design.id)
        expect(normalizeNavigation(p.newUiNavigation)).toBe(design.navigation)
        expect(p.customCSS).not.toMatch(/data:image\/(?:webp|png|jpg|jpeg)/i)
        expect(styles).not.toMatch(/@import|(?<!")url\(|<\/style/i)
        const css = files['./' + design.id + '.css']
        for (const selector of ['.nu-root', '.nu-nav', '.rp-turn', '.plugin-compat-items-stretch']) {
            expect(css).toContain(selector)
        }
    })

    it.each(designs)('stores an independent standard version of $id, even after a manual layout change', d => {
        const standard = themeFields(d, files, 'ko', 'standard')
        const themed = themeFields(d, files, 'ko', 'themed')
        expect(standard.newUiNavigation).toBe('standard')
        expect(standard.name).toBe('[기본형] ' + d.ko.name)
        expect(standard.customCSS).toContain(files['./standard.css'].replace(/\r\n/g, '\n').trim())
        expect(standard.customCSS).not.toBe(themed.customCSS)
        expect(standard.colorScheme).toEqual(themed.colorScheme)
        expect(standard.colorScheme).not.toBe(themed.colorScheme)
        expect(galleryIndex([standard, themed], themeFields(d, files, 'en', 'standard'))).toBe(0)
        expect(galleryIndex([standard, themed], themeFields(d, files, 'en', 'themed'))).toBe(1)
        standard.newUiNavigation = themed.newUiNavigation
        expect(galleryIndex([standard], themed)).toBe(-1)
        expect(galleryIndex([standard, themed], themeFields(d, files, 'en', 'standard'))).toBe(-1)
    })

    it.each(designs)('keeps $id text and quotations legible on the palette backgrounds', (d) => {
        const c = d.color
        for (const bg of [c.bgcolor, c.darkbg]) {
            for (const fg of [c.textcolor, c.textcolor2, c.draculared, d.voice, d.reply]) {
                expect(contrast(bg, fg)).toBeGreaterThanOrEqual(4.5)
            }
        }
        expect(contrast(c.selected, c.textcolor2)).toBeGreaterThanOrEqual(4.5)
        expect(contrast(c.primary, '#ffffff')).toBeGreaterThanOrEqual(4.5)
    })

    it('fails early if an illustration is missing', () => {
        expect(() => themeStyle(designs[0], {
            './base.css': '/* base */',
            './discord.css': '.nu-root { background: url("./art/missing.svg"); }',
        })).toThrow('./art/missing.svg')
    })

    it('accepts each built-in layout once, keeps old channels and falls back for unknown imports', () => {
        const supported = Object.keys(newUiLayouts).filter(key => key !== 'standard').sort()
        expect(designs.map(d => d.navigation).sort()).toEqual(supported)
        expect(normalizeNavigation('channels')).toBe('channels')
        for (const key of ['standard', 'external', 'toString', 'constructor', '__proto__', {}, null, undefined]) {
            expect(normalizeNavigation(key)).toBe('standard')
        }
    })

    it('numbers chapters, registry files and ordinary entries from the source position', () => {
        expect(itemNumber(3, 'medieval')).toBe('IV')
        expect(itemNumber(8, 'gothic')).toBe('IX')
        expect(itemNumber(38, 'medieval')).toBe('XXXIX')
        expect(itemNumber(39, 'medieval')).toBe('40')
        expect(itemNumber(2, 'dystopia')).toBe('003')
        expect(itemNumber(7, 'future')).toBe('08')
        expect(itemNumber(99, 'future')).toBe('100')
    })

    it('shows a local time and a plain-text preview only for a loaded conversation', () => {
        expect(clockTime(new Date(2025, 4, 7, 8, 1).getTime())).toBe('08:01')
        expect(clockTime(NaN)).toBe('')
        expect(clockTime(undefined)).toBe('')
        expect(lastLine(undefined)).toBe('')
        const message = [{ data: 'first' }, { data: '<i>*안녕*</i>\n {{user}}  반가워' }]
        expect(lastLine({ message })).toBe('안녕 반가워')
        expect(lastLine({ message, _placeholder: true })).toBe('')
    })

    it('reuses renamed presets across locales and gives edited versions independent copies', () => {
        const en = themeFields(designs[0], files, 'en')
        const ko = themeFields(designs[0], files, 'ko')
        expect(galleryIndex([ko], en)).toBe(0)
        expect(galleryIndex([{ ...ko, name: '내 버전' }], ko)).toBe(0)
        for (const edit of [
            { customCSS: '/* mine */' }, { lineHeight: 2 }, { customBackground: 'my.png' },
            { newUiNavigation: 'standard' as const },
            { colorScheme: { ...ko.colorScheme, primary: '#6040ac' } },
            { customTextTheme: { ...ko.customTextTheme, FontColorBold: '#ab89ee' } },
        ]) {
            expect(galleryIndex([{ ...ko, ...edit }], ko)).toBe(-1)
        }
        expect(galleryName([ko, { name: ko.name + ' (2)' }], ko.name)).toBe(ko.name + ' (3)')
        ko.colorScheme.primary = '#382405'
        expect(en.colorScheme.primary).toBe(designs[0].color.primary)
    })
})
