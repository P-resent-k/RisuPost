import { language } from 'src/lang'
import { notifyError } from './alert'
import { runBatchImport } from './batchImport'
import { lowerCaseExtension } from './cardImportRules'
import { selectFileByDom } from './util'

export type ImportBytes = { name: string, data: Uint8Array }

/** Keep one picker and one summary. Decode one file at a time to bound
 * memory use and serialize the importers' shared confirmation dialogs. */
export async function pickImports(extensions: string[], read: (file: ImportBytes, single: boolean) => Promise<boolean | 'skipped'>) {
    const files = await selectFileByDom(extensions, 'multiple')
    if (!files) return
    if (!files.length) {
        notifyError(language.unsupportedFileType + ' (.' + extensions.join(', .') + ')')
        return
    }
    return runBatchImport(files, async (file, signal) => {
        const data = new Uint8Array(await file.arrayBuffer())
        signal.throwIfAborted()
        return read({ name: lowerCaseExtension(file.name), data }, files.length === 1)
    })
}
