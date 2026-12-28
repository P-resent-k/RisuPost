// Internal A/B builds only. Read once, before any caches or requests exist.
// VITE_RISUPOST_PERF_DISABLE=A,C,H runs without those three optimizations.
// These switches never enter a backup, a chat or a user's preferences.
export function performanceOptions(disabled = '') {
    const off = new Set(disabled.toUpperCase().split(/[,\s]+/))
    return Object.freeze({
        historyTokens: !off.has('A'),
        streamDrafts: !off.has('B'),
        cacheAssetMatches: !off.has('C'),
        incrementalLore: !off.has('D'),
        cancelUnusedCopyCheck: !off.has('E'),
        lazyLanguages: !off.has('F'),
        deferHistoryImages: !off.has('G'),
        sparseChatEdits: !off.has('H'),
    })
}

export const performanceFeatures = performanceOptions(import.meta.env?.VITE_RISUPOST_PERF_DISABLE)
