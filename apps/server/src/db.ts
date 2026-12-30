import { DatabaseSync } from 'node:sqlite'

export type Db = DatabaseSync

/** Open a database and run the migrations it has not seen yet (tracked in PRAGMA user_version). */
export function openDb(file: string, migrations: string[]): Db {
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;')
  const { user_version: v } = db.prepare('PRAGMA user_version').get() as { user_version: number }
  for (let i = v; i < migrations.length; i++) {
    tx(db, () => {
      db.exec(migrations[i])
      db.exec(`PRAGMA user_version = ${i + 1}`)
    })
  }
  return db
}

export function tx<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN')
  try {
    const out = fn()
    db.exec('COMMIT')
    return out
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

export const json = <T>(s: unknown, fallback: T): T => {
  if (typeof s !== 'string' || !s) return fallback
  try {
    return JSON.parse(s) as T
  } catch {
    return fallback
  }
}
