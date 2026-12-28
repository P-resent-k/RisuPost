import isEqual from 'lodash/isEqual'
import type { PluginPermission } from './pluginPermissionCache'

type Request = (name: PluginPermission, periodic: 'periodically', beforePrompt: () => void) => Promise<boolean>

/**
 * Take a snapshot only for the first implicit write that opens or joins a
 * dialog. Explicit requestPluginPermission('dbWrite') and subsequent writes
 * incur no snapshot cost. Check the target again immediately before commit,
 * including after async plugin-storage reads in patchDatabase.
 */
export function createPluginWriter(
    request: Request,
    active: () => boolean,
    changed: () => void,
) {
    async function run<T>(
        target: () => unknown,
        write: (check: () => void) => T | Promise<T>,
        denied: T,
        needsRead = false,
    ): Promise<T> {
        if (!active()) return denied
        let unchanged: (() => boolean) | undefined
        const beforePrompt = () => {
            if (unchanged) return
            const snapshot = $state.snapshot(target())
            unchanged = () => isEqual(snapshot, target())
        }
        const grants = [request('dbWrite', 'periodically', beforePrompt)]
        if (needsRead) grants.push(request('db', 'periodically', beforePrompt))
        if (!(await Promise.all(grants)).every(Boolean) || !active()) return denied
        const check = () => {
            if (!active()) throw new Error('The plugin was unloaded before its write completed.')
            if (unchanged && !unchanged()) {
                changed()
                throw new Error('The target changed during permission approval. Read the data again and retry the write.')
            }
        }
        check()
        return write(check)
    }

    function setter<A extends unknown[]>(target: NoInfer<(...args: A) => unknown>, write: (...args: A) => void | Promise<void>) {
        return (...args: A) => run<void>(() => target(...args), () => write(...args), undefined)
    }
    return { run, setter }
}
