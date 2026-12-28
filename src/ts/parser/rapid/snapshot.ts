// Dedicated display-only realm. No database, file access or live host hooks.
// A missing field must fail closed so that the main-thread parser can retry.
import { initPanpkaRcbs, rcbsChatParser, type RCBSHost } from '@panpka/rapidcbs'
import type { Read } from './compiled'
import type { Job } from './display'

class NeedsLiveHost extends Error {}
const unsupported = (): never => { throw new NeedsLiveHost() }

export function snapshotHost(): RCBSHost<Map<string, string | undefined>> {
    function get(fields: Map<string, string | undefined>, id: string) {
        if (!fields.has(id)) return unsupported()
        return fields.get(id)
    }
    return {
        getText: (key, a) => get(a, key + ':'),
        getChatVar: (key, a) => get(a, 'chat:' + key),
        getGlobalVar: (key, a) => get(a, 'global:' + key),
        setChatVar: unsupported, getBool: unsupported,
        getListItem: unsupported, getListLen: unsupported,
        getCurrIndex: unsupported, getLastMsg: unsupported, getMsgTime: unsupported,
        isModuleEnabled: unsupported, getModuleAsset: unsupported, getModuleAssetLen: unsupported,
        toLocaleTime: unsupported, toLocaleDate: unsupported, utcOffset: unsupported,
        now: unsupported, random: unsupported,
    }
}

export function displayArgs(reads: Read[]) {
    const values = new Map(reads.map(r => [r.kind + ':' + r.key, r.value]))
    return Object.assign(values, { compat: 'compat' as const })
}

export async function runDisplayJob(job: Job) {
    if (job.wasm) await initPanpkaRcbs(job.wasm, snapshotHost())
    try {
        return rcbsChatParser(job.text, displayArgs(job.reads))
    } catch (error) {
        if (error instanceof NeedsLiveHost) return null
        throw error
    }
}
