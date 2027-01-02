import { dataFolder, openDatabase } from './os.ts'

export const dataDir = dataFolder()
export const db = openDatabase(dataDir)
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS routers (
    id TEXT PRIMARY KEY, host TEXT NOT NULL, family TEXT NOT NULL, model TEXT NOT NULL,
    name TEXT, pin TEXT, username TEXT, last_used INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS devices (
    router TEXT NOT NULL, mac TEXT NOT NULL, name TEXT, icon TEXT, hostname TEXT, ip TEXT, band TEXT,
    first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL, seen_ack INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (router, mac)
  );
  -- One row per hour. mac '' is the whole line.
  CREATE TABLE IF NOT EXISTS usage (
    router TEXT NOT NULL, mac TEXT NOT NULL, hour INTEGER NOT NULL, rx INTEGER NOT NULL DEFAULT 0,
    tx INTEGER NOT NULL DEFAULT 0, online_sec INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (router, mac, hour)
  );
  CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, router TEXT, at INTEGER NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL DEFAULT '{}');
  CREATE INDEX IF NOT EXISTS events_at ON events (at);
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS runs (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS health (at INTEGER PRIMARY KEY, gw REAL, net REAL, loss REAL NOT NULL);
  CREATE TABLE IF NOT EXISTS actions (id INTEGER PRIMARY KEY, router TEXT NOT NULL, at INTEGER NOT NULL, finding TEXT NOT NULL, by TEXT NOT NULL,
    data TEXT NOT NULL, undo TEXT, result TEXT NOT NULL);
`)

/** All of it or none. Without the ROLLBACK, one failed write leaves every later one waiting for a COMMIT that never comes. */
export function atomic(f: () => void) {
  db.exec('BEGIN')
  try { f(); db.exec('COMMIT') } catch (e) {
    try { db.exec('ROLLBACK') } catch { /* SQLite already did, as it does when the disk is full */ }
    throw e
  }
}

/** Adds a column that came later. `fill` runs once, on the rows written before it. */
function column(table: string, name: string, fill = '') {
  if (!db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?').get(table, name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} TEXT; ${fill}`)
}
column('devices', 'grp')
// The router's hardware address tells two homes with the same model at the same address apart.
column('routers', 'mac', "UPDATE routers SET mac = substr(pin, 5) WHERE pin LIKE 'mac:%'")
// Two routers, two histories. Rows from before this belong to the router used last, which for nearly everyone is the only one.
for (const t of ['runs', 'health']) column(t, 'router', `UPDATE ${t} SET router = (SELECT id FROM routers ORDER BY last_used DESC LIMIT 1)`)

const KEEP_MS = 60 * 86_400_000
export function prune(now = Date.now()) {
  db.prepare('DELETE FROM events WHERE at < ?').run(now - KEEP_MS)
  db.prepare('DELETE FROM usage WHERE hour < ?').run(Math.floor((now - KEEP_MS) / 3_600_000))
  db.prepare('DELETE FROM runs WHERE at < ?').run(now - KEEP_MS)
  db.prepare('DELETE FROM health WHERE at < ?').run(now - KEEP_MS)
}

export const setting = {
  get: <T>(key: string, fallback: T): T => {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined
    return row ? (JSON.parse(row.value) as T) : fallback
  },
  set: (key: string, value: unknown) =>
    db.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value)),
}

export function logEvent(router: string | null, kind: string, data: Record<string, unknown> = {}, at = Date.now()) {
  db.prepare('INSERT INTO events (router, at, kind, data) VALUES (?, ?, ?, ?)').run(router, at, kind, JSON.stringify(data))
}

/** One finished test. `router` is null when none is chosen, as in everything else that is kept. */
export function saveRun(router: string | null, kind: 'dns' | 'speed', data: unknown, at = Date.now()) {
  db.prepare('INSERT INTO runs (router, at, kind, data) VALUES (?, ?, ?, ?)').run(router, at, kind, JSON.stringify(data))
}
export const runs = <T>(router: string | null, kind: 'dns' | 'speed', limit = 1): { at: number; data: T }[] =>
  (db.prepare('SELECT at, data FROM runs WHERE router IS ? AND kind = ? ORDER BY id DESC LIMIT ?').all(router, kind, limit) as { at: number; data: string }[]).map((r) => ({ at: r.at, data: JSON.parse(r.data) as T }))
