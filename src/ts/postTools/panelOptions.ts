/** Preferences are kept separate from the resolved layout saved with a comic. */
export const maxPanels = 6
export type PanelCount = 'auto' | { min: number, max: number }
export type ComicLayout = 'page' | 'vertical' | 'strip'
export type Reading = 'ltr' | 'rtl'

const valid = (n: unknown): n is number => Number.isInteger(n) && Number(n) >= 1 && Number(n) <= maxPanels

/** A fixed count from an older chat is a one-value range. Invalid imports
 * must not silently raise the number of image requests to the full maximum. */
export function normalizePanels(value: unknown): PanelCount {
    if (value === 'auto' || value === undefined) return 'auto'
    if (valid(value)) return { min: value, max: value }
    if (value && typeof value === 'object' && 'min' in value && 'max' in value) {
        const { min, max } = value
        if (valid(min) && valid(max) && min <= max) return { min, max }
    }
    return { min: 3, max: 3 }
}

export function panelRange(value: PanelCount) {
    return value === 'auto' ? { min: 1, max: maxPanels } : value
}

export function allowsPanels(value: PanelCount, count: number) {
    const { min, max } = panelRange(value)
    return valid(count) && min <= count && count <= max
}

export function panelLabel(value: PanelCount) {
    const { min, max } = panelRange(value)
    return min === max ? String(min) : min + '–' + max
}

export function comicLayout(value: ComicLayout | 'auto', count: number, orientation?: string): ComicLayout {
    if (value !== 'auto') return value
    if (count === 2 && orientation !== 'landscape') return 'strip'
    if (count >= 5 || (count > 2 && orientation === 'landscape')) return 'vertical'
    return 'page'
}

export function readingOrder(value: Reading | 'auto', text: string): Reading {
    if (value !== 'auto') return value
    // Quotation marks alone are common in both Korean and Japanese fiction.
    return /[ぁ-ゖァ-ヺ]/u.test(text) && !/[가-힣]/u.test(text) ? 'rtl' : 'ltr'
}
