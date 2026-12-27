import { describe, expect, it, beforeEach } from 'vitest'
import {
    UI_SCALE_DEFAULT,
    UI_SCALE_KEY,
    UI_SCALE_MAX,
    UI_SCALE_MIN,
    parseUiScale,
    setUiScale,
    uiScale,
    uiLayoutWidth,
} from './uiScale.svelte'

describe('uiScale', () => {
    beforeEach(() => {
        localStorage.clear()
        setUiScale(UI_SCALE_DEFAULT)
    })

    it('parses, clamps and snaps scale values to 5% steps', () => {
        expect(parseUiScale(null)).toBe(100)
        expect(parseUiScale('')).toBe(100)
        expect(parseUiScale('abc')).toBe(100)
        expect(parseUiScale(50)).toBe(UI_SCALE_MIN)
        expect(parseUiScale(250)).toBe(UI_SCALE_MAX)
        expect(parseUiScale(112)).toBe(110)
        expect(parseUiScale(113)).toBe(115)
        expect(parseUiScale('125')).toBe(125)
    })

    it('persists non-default scale and clears storage at 100%', () => {
        setUiScale(120)
        expect(uiScale.current).toBe(120)
        expect(localStorage.getItem(UI_SCALE_KEY)).toBe('120')
        expect(document.documentElement.style.getPropertyValue('--rp-ui-scale')).toBe('1.2')
        expect(uiLayoutWidth(1200)).toBe(1000)
        expect(document.documentElement.style.getPropertyValue('zoom')).toBe('')

        setUiScale(100)
        expect(uiScale.current).toBe(100)
        expect(localStorage.getItem(UI_SCALE_KEY)).toBeNull()
        expect(document.documentElement.style.getPropertyValue('--rp-ui-scale')).toBe('')
        expect(uiLayoutWidth(1200)).toBe(1200)
    })
})
