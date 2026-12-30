import { appApi, appShellKind } from '../native/shell'
import type { Archive } from './files'

export const desktopTransfer = () => ['linux', 'windows', 'macos'].includes(appShellKind())
export interface Location {
    token: string
    label: string
    path: string
    modified: number
}
async function call(op: string, token?: string, range?: { index: number; offset: number; count: number }) {
    const { ok, data } = await appApi('/api/app/transfer', { op, token, ...range })
    if (!ok) throw new Error(data.error || 'access')
    return data
}
export function discover(pick = false): Promise<{ locations?: Location[]; denied?: boolean; cancelled?: boolean }> {
    return call(pick ? 'pick' : 'discover')
}
export async function openLocation(loc: Location): Promise<Archive> {
    const { token } = loc
    const { entries }: { entries: [string, number, number][] } = await call('list', token)
    return {
        name: loc.path,
        files: new Map(
            entries.map(([key, size, modified], index) => [
                key,
                {
                    size,
                    modified,
                    read: (offset, count) => call('read', token, { index, offset, count })
                }
            ])
        ),
        verify: () => call('verify', token),
        close: () => call('forget', token)
    }
}
