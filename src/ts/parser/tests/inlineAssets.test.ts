import { describe, expect, it, vi } from 'vitest'
import { InlineAssetIndex, getDistance } from '../inlineAssets'
import * as manifestNames from '../../storage/assetNameLocalResolver'

function referenceDistance(a: string, b: string) {
    const rows = Array.from({ length: a.length + 1 }, (_, i) =>
        Array.from({ length: b.length + 1 }, (_, j) => i + j))
    for (let i = 1; i <= a.length; i++) {
        for (let j = 1; j <= b.length; j++) {
            rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1,
                rows[i - 1][j - 1] + Number(a[i - 1] !== b[j - 1]))
        }
    }
    return rows[a.length][b.length]
}

describe('inline asset matching', () => {
    it('keeps the UTF-16 scoring of the old matrix for empty, Unicode and ordinary names', () => {
        const words = ['', 'a', 'aa', 'b', '가', '가나', '웃음', '웃는 모습', '😀', '😸', '😸ab', 'x.mp4', 'paint.jpg']
        for (const a of words) {
            for (const b of words) expect(getDistance(a, b)).toBe(referenceDistance(a, b))
        }
    })

    it('returns the nearest direct file in source order after trimming, never a fuzzy module', () => {
        const index = new InlineAssetIndex([
            ['Sm_ilE -1.webp', 'first', 'webp'],
            ['smile2', 'second', 'png'],
            ['미소😸', 'ko', 'jpg'],
        ], [['smile3', 'module', 'png']])
        expect(index.closestMatch('smile0', 0)).toBeNull()
        expect(index.closestMatch('smile0', 1)).toEqual({ srcPaths: ['first'], ext: 'webp' })
        expect(index.closestMatch('smile0', 0)).toBeNull()
        expect(index.closestMatch('smile1', 0)?.srcPaths).toEqual(['first'])
        expect(index.closestMatch('  미소_😸.png', 0)?.srcPaths).toEqual(['ko'])
        expect(index.closestMatch('smile3', 0)).toBeNull()
        expect(index.exactMatch('smile3')?.srcPaths).toEqual(['module'])
        expect(index.closestMatch('smile1', -1)).toBeNull()
    })

    it('does not replace exact duplicate sets with one fuzzy selection', () => {
        const index = new InlineAssetIndex([
            ['Smile', 'a', 'png'], ['smile', 'b', 'png'], ['Smile', 'other-ext', 'gif'],
            ['constructor', 'constructor', 'jpg'], ['__proto__', 'proto', 'png'],
        ], [['SMILE', 'module', 'png']])
        expect(index.closestMatch('smil', 1)?.srcPaths).toEqual(['a'])
        expect(index.exactMatch('smile')?.srcPaths).toEqual(['a', 'b', 'module'])
        expect(index.exactMatch('smil')).toBeUndefined()
        expect(index.exactMatch('constructor')?.srcPaths).toEqual(['constructor'])
        expect(index.exactMatch('__proto__')?.srcPaths).toEqual(['proto'])
    })

    it('matches all candidates using the same first-minimum rule as an exhaustive scan', () => {
        const names = ['단풍.png', '😀-가', '가😀', 'b', 'abcdef', 'a b_C', 'z😀xz', 'zz', '한글', 'абв', 'ab-12', 'defg', '__', 'ab.webp']
        const index = new InlineAssetIndex(names.map((name, i) => [name, String(i), 'png']), [])
        const trimmed = names.map(name => manifestNames.trimAssetName(name.toLocaleLowerCase()))
        for (const input of [...names, 'ac', '가', '🎉_가', '단풍.jpg', 'abcd', '가😎', '한 국', 'aaaaaaa']) {
            const target = manifestNames.trimAssetName(input.toLocaleLowerCase())
            const scores = trimmed.map(name => referenceDistance(target, name))
            const minimum = Math.min(...scores)
            for (const limit of [0, 1, 2, 4, 12]) {
                const actual = index.closestMatch(input.toLocaleLowerCase(), limit)
                const expected = minimum <= limit ? String(scores.indexOf(minimum)) : undefined
                expect(actual?.srcPaths[0]).toBe(expected)
            }
        }
    })

    it('caches queries and misses before normalization across 5,000 files, and clears on trim', () => {
        const files = Array.from({ length: 5000 }, (_, i) => [`face_${String(i).padStart(5, '0')}_neutral.webp`, 'path-' + i, 'webp'])
        const requests = files.slice(0, 10).map(([name]) => name.replace('neutral', 'neutra1'))
        const index = new InlineAssetIndex(files, [])
        const initial = requests.map(name => index.closestMatch(name, 4))
        expect(initial.map(match => match?.srcPaths[0])).toEqual(files.slice(0, 10).map(([, path]) => path))
        expect(index.closestMatch('unavailable', 1)).toBeNull()
        const normalize = vi.spyOn(manifestNames, 'trimAssetName')
        try {
            requests.forEach((name, i) => expect(index.closestMatch(name, 4)).toBe(initial[i]))
            expect(index.closestMatch('unavailable', 1)).toBeNull()
            expect(normalize).not.toHaveBeenCalled()
            index.clearDerived()
            expect(index.closestMatch(requests[0], 4)).toEqual(initial[0])
            expect(normalize).toHaveBeenCalled()
        } finally {
            normalize.mockRestore()
        }
    })

    it('uses the beta image path’s separate precedence, prefix and extension rules', () => {
        const index = new InlineAssetIndex([
            ['Face.PNG', 'char1'], ['face.png', 'char2'], ['paint.jpg', 'paint'],
        ], [['face.png', 'module'], ['face.gif', 'gif']])
        expect(index.exactImage('face.png')).toBe('char2')
        expect(index.closestImage('face.pnj')).toBe('module')
        expect(index.closestImage('face.pnj')).toBe('module')
        expect(index.closestImage('faca.png')).toBeNull()
        expect(index.closestImage('faca.png')).toBeNull()
        expect(index.closestImage('paint')).toBe('paint')
        expect(index.closestImage('face.gi')).toBe('gif')
        expect(index.closestImage('face.pnj')).toBe('module')
    })
})
