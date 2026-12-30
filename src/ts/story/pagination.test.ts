import { expect, it } from 'vitest'
import { layoutBook, pageFor, spreadStart, tapAt, tapZones } from './pagination'
import { books } from './preferences'
import type { Passage } from './passages'
const ctl = new AbortController()
const look = books[0]
it('keeps every character in order across page breaks, including a single 8000-word paragraph', async () => {
    const text = '한글👩‍👩‍👧‍👦 '.repeat(8000)
    const items = [
        { text, speaker: 'A' },
        { text: 'Closing line', speaker: 'B' }
    ] as Passage[]
    const result = await layoutBook(
        items,
        look,
        {
            capacity: 500,
            line: 20,
            label: 26,
            gap: 18,
            picture: (i) => (i === 0 ? 240 : 0),
            extent: (s) => Math.ceil(s.length / 38) * 20
        },
        ctl.signal
    )
    const parts = result.flat().filter((i) => i.index === 0 && !i.picture)
    expect(parts.map((i) => text.slice(i.start, i.end)).join('')).toBe(text)
    expect(parts.every((i) => !text.slice(i.start, i.end).endsWith('‍'))).toBe(true)
    expect(pageFor(result, 1)).toBe(result.length - 1)
    expect(result.flat().filter((i) => i.speaker)).toHaveLength(2)
    expect(result.flat().filter((i) => i.picture)).toHaveLength(1)
})
it('separates spreads, taps and control-only mode', () => {
    expect([0, 1, 2, 3, 4, 5].map((i) => spreadStart(i, true))).toEqual([0, 1, 1, 3, 3, 5])
    expect(tapAt(look, 0.24)).toBe('prev')
    expect(tapAt(look, 0.25)).toBe('tools')
    expect(tapAt(books[1], 0.44)).toBe('next')
    expect(tapZones({ ...books[1], zone: 55 })).toEqual([55, 30, 15])
    expect(tapAt({ ...look, hand: 'buttons' }, 0.95)).toBeNull()
})
