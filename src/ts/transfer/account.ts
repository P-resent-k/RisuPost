import { forageStorage } from '../storage/forageStorage'
import type { Archive } from './files'

export function accountArchive(token: string, id: string, signal: AbortSignal): Archive {
    return {
        files: new Map(),
        name: 'RisuAI · ' + id,
        async fetchKey(key) {
            if (!token) throw new Error('expired')
            if (!/^(?:database\/database\.bin|remotes\/[\w.-]+\.local\.bin|assets\/[\w.-]+)$/.test(key)) return
            return forageStorage.readTransferKey(token, key, signal)
        },
        async close() {
            token = ''
        }
    }
}
