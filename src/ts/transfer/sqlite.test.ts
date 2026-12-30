import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { sqliteFixture } from '../../../test/helpers/transferSqlite'
import { memoryFile } from './files'
import { openDatabase } from './sqlite'

const wasm = readFileSync('node_modules/@journeyapps/wa-sqlite/dist/wa-sqlite-async.wasm')

describe('SQLite source', () => {
    it('reads only requested blocks of a closed WAL-mode store, never creates a journal or accepts writes', async () => {
        const data = sqliteFixture(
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
