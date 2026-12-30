import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'

// Node 22 can load node:sqlite but omits it from the builtins Vite discovers.
// Only the fixture writer uses Node. Import tests still exercise the app's WASM reader.
export function sqliteFixture(sql: string, seed?: (db: DatabaseSync) => void) {
    const sqlite = process.getBuiltinModule('node:sqlite')
    if (!sqlite) throw new Error('Run these tests with node:sqlite enabled (--experimental-sqlite on Node 22.12).')
    const folder = mkdtempSync(join(tmpdir(), 'rp-sql-'))
    try {
        const path = join(folder, 'fixture.db')
        const db = new sqlite.DatabaseSync(path)
        try {
            db.exec(sql)
            seed?.(db)
        } finally {
            db.close()
        }
        return new Uint8Array(readFileSync(path))
    } finally {
        rmSync(folder, { recursive: true, force: true })
    }
}
