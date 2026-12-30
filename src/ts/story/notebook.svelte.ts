import { readDevice, updateDevice } from './device'

/** One open notebook per feature and conversation. UI replaces immutable
 * snapshots only after persisting, so a stale editor cannot win a race. */
export class Notebook<T extends { version: number }> {
    data = $state.raw<T>()
    ready = $state(false)
    failed = $state(false)
    loading: Promise<void>
    constructor(
        readonly key: string,
        readonly blank: () => T
    ) {
        this.data = blank()
        this.loading = this.reload()
    }
    async reload() {
        try {
            this.data = (await readDevice<T>(this.key)) ?? this.blank()
            this.failed = false
        } catch {
            this.failed = true
        }
        this.ready = true
    }
    async save(data: T, guard = () => true) {
        if (!this.ready || this.failed) throw new Error('save')
        try {
            const next = await updateDevice<T>(this.key, (prior) => {
                if (data.version !== (prior?.version ?? 0) || !guard()) throw new Error('changed')
                return { ...data, version: data.version + 1 }
            })
            this.data = next
            return next
        } catch (error) {
            if (error?.message === 'changed') {
                await this.reload()
                throw error
            }
            throw new Error('save')
        }
    }
}
export function notebooks<T extends { version: number }>(prefix: string, blank: () => T) {
    let current: Notebook<T>
    return (room: string) => {
        if (!current || current.key !== prefix + '/' + room) current = new Notebook(prefix + '/' + room, blank)
        return current
    }
}
