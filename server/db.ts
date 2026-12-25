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
`)

if (!db.prepare("SELECT 1 FROM pragma_table_info('devices') WHERE name = 'grp'").get()) db.exec('ALTER TABLE devices ADD COLUMN grp TEXT')
// The router's hardware address tells two homes with the same model at the same address apart.
if (!db.prepare("SELECT 1 FROM pragma_table_info('routers') WHERE name = 'mac'").get()) db.exec("ALTER TABLE routers ADD COLUMN mac TEXT; UPDATE routers SET mac = substr(pin, 5) WHERE pin LIKE 'mac:%'")

const KEEP_MS = 60 * 86_400_000
export function prune(now = Date.now()) {
  db.prepare('DELETE FROM events WHERE at < ?').run(now - KEEP_MS)
  db.prepare('DELETE FROM usage WHERE hour < ?').run(Math.floor((now - KEEP_MS) / 3_600_000))
  db.prepare('DELETE FROM runs WHERE at < ?').run(now - KEEP_MS)
}

export const setting = {
  get: <T>(key: string, fallback: T): T => {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined
    return row ? (JSON.parse(row.value) as T) : fallback
  },
  set: (key: string, value: unknown) =>
    db.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value)),
}

export function logEvent(router: string | null, kind: string, data: Record<string, unknown> = {}) {
  db.prepare('INSERT INTO events (router, at, kind, data) VALUES (?, ?, ?, ?)').run(router, Date.now(), kind, JSON.stringify(data))
}
