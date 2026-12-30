import { describe, it, expect } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { memoryFile } from './files'
import { openDatabase } from './sqlite'

const wasm = readFileSync('node_modules/@journeyapps/wa-sqlite/dist/wa-sqlite-async.wasm')
export function fixture(sql: string) {
    const temp = mkdtempSync(join(tmpdir(), 'rp-sql-'))
    const name = join(temp, 'fixture.db')
    try {
        const db = new DatabaseSync(name)
        try {
            db.exec(sql)
        } finally {
            db.close()
        }
        return new Uint8Array(readFileSync(name))
    } finally {
        rmSync(temp, { recursive: true, force: true })
    }
}
describe('SQLite source', () => {
    it('reads only requested blocks of a closed WAL-mode store, never creates a journal or accepts writes', async () => {
        const data = fixture(
            "PRAGMA journal_mode=WAL; CREATE TABLE fixture(k TEXT, v BLOB); INSERT INTO fixture VALUES('한',X'54657374'), ('large', zeroblob(2097152))"
        )
        const file = memoryFile(data)
        let read = 0
        const db = await openDatabase(
            {
                size: file.size,
                read: (i, n) => {
                    read += n
                    return file.read(i, n)
                }
            },
            wasm
        )
        try {
            expect(db.tables.has('fixture')).toBe(true)
            const [[{ k, v }], [{ n }]] = await Promise.all([
                db.rows('SELECT * FROM fixture WHERE k=?', '한'),
                db.rows('SELECT count(*) AS n FROM fixture')
            ])
            expect(k).toBe('한')
            expect(new TextDecoder().decode(v)).toBe('Test')
            expect(n).toBe(2)
            expect(read).toBeLessThan(data.byteLength)
            await expect(db.rows('DELETE FROM fixture')).rejects.toThrow()
        } finally {
            await db.close()
        }
    })
})
