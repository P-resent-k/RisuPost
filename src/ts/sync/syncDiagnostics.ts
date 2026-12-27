import type { languageEnglish } from 'src/lang/en'
import type { SyncProgress } from './deviceSyncStatus.svelte'

type SyncText = Pick<typeof languageEnglish.deviceSync,
    'diagnostics' | 'questionKinds' | 'conflictTargets' | 'questionKindCount' | 'skippedCategories'>
export type SkippedGroups = { characters: number, other: number }

function own<T extends object>(obj: T, key: string) {
    return Object.prototype.hasOwnProperty.call(obj, key) ? obj[key as keyof T] : undefined
}

export function describeSyncPhase(progress: SyncProgress, text: Pick<typeof languageEnglish.deviceSync, 'phases' | 'activity'>) {
    if (progress.phase === 'files') {
        const t = text.activity
        if (progress.segmentState === 'retrying') return t.retrySegment
        if (progress.segmentState === 'verifying') return t.verifyFile
        if (progress.segmentState === 'resuming') {
            return progress.direction === 'receive' ? t.resumeReceive : progress.direction === 'send' ? t.resumeSend : t.resumeTransfer
        }
    }
    // A listing has no transfer plan yet. The final pass checks the result
    // after the last batch, and may discover files added during the transfer.
    if (progress.batch?.total && progress.batch.done >= progress.batch.total && transferMeters(progress).currentBatch) {
        return text.activity.confirming
    }
    if (progress.phase === 'files' && !progress.direction && !progress.batch) {
        if (!progress.total && !progress.files?.total) return text.phases.fileList
        if (progress.done >= progress.total && (!progress.files || progress.files.done >= progress.files.total)) {
            return text.phases.fileCheck
        }
    }
    return own(text.phases, progress.phase) || text.activity.running
}

// Preserve the source-byte meter across chunks, retries and resume. The
// current HTTP body includes an envelope, so its bytes cannot be added to
// the saved offset. A single unsegmented request can use that body directly.
export function transferMeters(progress?: SyncProgress | null) {
    const batch = progress?.batch
    const pct = (n: number) => Math.max(0, Math.min(100, Math.floor(n)))
    const body = batch?.total > 0 ? pct(batch.done * 100 / batch.total) : undefined
    const overall = progress?.total > 0 ? pct(progress.percent) : undefined
    // A legacy snapshot can lack the segment flag. A partial offset in the
    // only file, or a raw file body smaller than that file, still identifies
    // a chunk. Do not apply this inference to compressed item transfers.
    const segmented = progress?.phase === 'files' && (progress.segmented ?? (
        !!progress.segmentState || (progress.files?.total === 1 && progress.files.done === 0 && (
            progress.done > 0 || (progress.unit === 'bytes' && batch?.total > 0 && batch.total < progress.total)
        ))
    ))
    const separate = segmented || (progress?.phase === 'files' && progress.files?.total > 1 && overall !== undefined)
    const currentBatch = !!batch && !separate
    const percent = currentBatch ? body : overall
    // Even 100% of the wire body can be rejected by the receiver. Switch
    // to the confirmation state and let the receipt announce success.
    return { percent: percent === 100 ? undefined : percent, currentBatch, segmented,
        secondary: separate && body !== 100 ? body : undefined }
}

// Render only known transport diagnostics. An HTTP error can otherwise
// contain an address, a private key name or an entire response from a proxy.
export function describeSyncFailure(raw: string | null | undefined, text: SyncText) {
    if (!raw) return ''
    const t = text.diagnostics
    const separator = raw.indexOf(': ')
    if (separator !== -1) {
        const step = own(t.steps, raw.slice(0, separator))
        const reason = own(t.reasons, raw.slice(separator + 2))
        if (step && reason) return step + ' · ' + reason
    }
    if (/another device answered|invalid sync greeting/i.test(raw)) return t.identity
    if (/unknown sync token|answered (401|403)|unauthorized/i.test(raw)) return t.pairing
    if (/answered (413|507)|payload too large/i.test(raw)) return t.capacity
    if (/file transfer incomplete/i.test(raw)) return t.incomplete
    if (/timeout|timed out|answered (408|504)/i.test(raw)) return t.reasons['response timeout']
    if (/fetch failed|unreachable/i.test(raw)) return t.reasons['connection failed']
    if (/answered 5\d\d/.test(raw)) return t.service
    return ''
}

// An id can contain a character identifier or a private plugin key. Keep
// counts and familiar category names, never the raw reconciliation keys.
export function describeSkippedGroups(skipped: string[] | SkippedGroups, text: SyncText) {
    const counts = new Map<string, number>()
    function add(name: string, count = 1) {
        if (Number.isSafeInteger(count) && count > 0) counts.set(name, (counts.get(name) ?? 0) + count)
    }
    if (Array.isArray(skipped)) {
        for (const group of skipped) {
            if (typeof group !== 'string') continue
            if (group.startsWith('cha:')) { add(text.diagnostics.characterChats); continue }
            const key = group.replace(/^key:/, '')
            if (key === 'hypaV3Presets') add(text.questionKinds.memoryPreset)
            else if (key === 'modelPresets') add(text.questionKinds.preset)
            else if (key === 'setupBundles') add(text.questionKinds.setupBundle)
            else add(own(text.conflictTargets, key) ?? text.questionKinds.other)
        }
    } else {
        add(text.diagnostics.characterChats, skipped.characters)
        add(text.questionKinds.other, skipped.other)
    }
    if (!counts.size) return ''
    const groups = [...counts].map(([label, count]) => text.questionKindCount(label, count))
    return text.skippedCategories(groups.join(', '))
}
