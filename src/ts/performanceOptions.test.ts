import { expect, test } from 'vitest'
import { performanceOptions } from './performanceOptions'

test('each build switch can be disabled without changing the other seven', () => {
    const defaults = performanceOptions()
    expect(Object.isFrozen(defaults)).toBe(true)
    expect(Object.values(defaults)).toEqual(Array(8).fill(true))
    for (const letter of 'ABCDEFGH') {
        const disabled = performanceOptions(letter)
        expect(Object.values(disabled).filter(value => !value)).toHaveLength(1)
    }
    expect(performanceOptions('a, c H')).toEqual({
        ...defaults, historyTokens: false, cacheAssetMatches: false, sparseChatEdits: false,
    })
})
