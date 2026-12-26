import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DB_PATH = path.join(__dirname, 'gameledger.db');
const MAX_CACHED_STMTS = 256;
const SQLITE_HEADER = 'SQLite format 3\0';
const VALID_CHECKPOINT_MODES = new Set(['PASSIVE', 'FULL', 'RESTART', 'TRUNCATE']);

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS rooms (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    code TEXT UNIQUE NOT NULL,
    game_type TEXT NOT NULL DEFAULT 'POKER',
    ledger_mode TEXT NOT NULL DEFAULT 'STACK',
    currency TEXT NOT NULL DEFAULT 'USD',
    units_per_currency REAL NOT NULL DEFAULT 1,
    default_buy_in_units INTEGER NOT NULL DEFAULT 100,
    status TEXT NOT NULL DEFAULT 'OPEN',
    invite_token TEXT UNIQUE NOT NULL,
    invite_enabled INTEGER NOT NULL DEFAULT 1,
    access_version INTEGER NOT NULL DEFAULT 1,
    roster_locked INTEGER NOT NULL DEFAULT 0,
    retention_mode TEXT NOT NULL DEFAULT 'auto_archive',
    default_lang TEXT NOT NULL DEFAULT 'zh',
    last_activity_at TEXT,
    archived_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS room_admins (
    room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    username TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'owner',
    added_by TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (room_id, username)
  );

  CREATE TABLE IF NOT EXISTS players (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    payment_handle TEXT NOT NULL DEFAULT '',
    joined_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(room_id, name)
  );

  CREATE TABLE IF NOT EXISTS ledger_entries (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    amount_units INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'APPROVED',
    note TEXT NOT NULL DEFAULT '',
    round_id TEXT,
    round_no INTEGER,
    created_by_player_id TEXT REFERENCES players(id) ON DELETE SET NULL,
    created_by_username TEXT,
    created_by_name TEXT,
    reviewed_by_username TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    actor_name TEXT,
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT,
    changes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_rooms_code ON rooms(code);
  CREATE INDEX IF NOT EXISTS idx_rooms_invite ON rooms(invite_token);
  CREATE INDEX IF NOT EXISTS idx_room_admins_user ON room_admins(username);
  CREATE INDEX IF NOT EXISTS idx_players_room ON players(room_id);
  CREATE INDEX IF NOT EXISTS idx_entries_room ON ledger_entries(room_id);
  CREATE INDEX IF NOT EXISTS idx_entries_room_created ON ledger_entries(room_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_entries_room_status ON ledger_entries(room_id, status);
  CREATE INDEX IF NOT EXISTS idx_entries_player ON ledger_entries(player_id);
  CREATE INDEX IF NOT EXISTS idx_audit_room ON audit_log(room_id);
  CREATE INDEX IF NOT EXISTS idx_audit_room_id ON audit_log(room_id, id DESC);
`;

export function isBusyError(err) {
  if (!err) return false;
  return err.errcode === 5 || err.errcode === 6 || /database (table )?is locked/i.test(String(err.message || ''));
}

function normalizeParams(params = []) {
  return params.map((v) => (v === undefined ? null : v));
}

function normalizeRow(row) {
  return row ? { ...row } : null;
}

function validateExistingDbFile(dbPath) {
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) {
    throw new Error(`Database directory does not exist: ${dir}`);
  }
  let stat;
  try {
    stat = fs.statSync(dbPath);
  } catch (err) {
    if (err.code === 'ENOENT') return;
    throw new Error(`Failed to read existing database at ${dbPath}: ${err.message}`);
  }
  if (stat.isDirectory()) {
    throw new Error(`Database path is a directory: ${dbPath}`);
  }
  if (stat.size === 0) return;
  if (stat.size < 16) {
    throw new Error(`Invalid SQLite database header at ${dbPath}`);
  }
  let fd = null;
  try {
    fd = fs.openSync(dbPath, 'r');
    const headerBuf = Buffer.alloc(16);
    const bytesRead = fs.readSync(fd, headerBuf, 0, 16, 0);
    if (bytesRead < 16 || headerBuf.subarray(0, 16).toString('utf8') !== SQLITE_HEADER) {
      throw new Error(`Invalid SQLite database header at ${dbPath}`);
    }
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

export async function createDatabase(dbPath = process.env.DB_PATH || DEFAULT_DB_PATH) {
  const isMemory = dbPath === ':memory:';
  if (!isMemory) {
    validateExistingDbFile(dbPath);
  }

  let db = new DatabaseSync(dbPath);
  let dirty = false;
  let txDepth = 0;
  const stmtCache = new Map();

  // Immediately verify B-tree readability before changing journal mode or schema.
  try {
    db.prepare('SELECT count(*) AS c FROM sqlite_master').get();
  } catch (err) {
    try { db.close(); } catch { /* ignore */ }
    throw err;
  }

  // Keep foreign_keys ON: PlayDumb relies on ON DELETE CASCADE / SET NULL
  // when deleting rooms and players.
  const busyTimeoutMs = Math.max(50, parseInt(process.env.DB_BUSY_TIMEOUT_MS || '1000', 10) || 1000);
  if (isMemory) {
    db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA cache_size = -64000;
      PRAGMA temp_store = MEMORY;
    `);
  } else {
    db.exec(`
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA wal_autocheckpoint = 250;
      PRAGMA busy_timeout = ${busyTimeoutMs};
      PRAGMA cache_size = -64000;
      PRAGMA temp_store = MEMORY;
    `);
  }

  db.exec(SCHEMA);

  // Safe idempotent migrations for existing databases
  const tableColumns = (table) => {
    const rows = db.prepare(`PRAGMA table_info(${table})`).all();
    return new Set(rows.map((r) => r.name));
  };

  const roomCols = tableColumns('rooms');
  if (!roomCols.has('ledger_mode')) {
    db.exec("ALTER TABLE rooms ADD COLUMN ledger_mode TEXT NOT NULL DEFAULT 'STACK';");
    dirty = true;
  }
  const entryCols = tableColumns('ledger_entries');
  if (!entryCols.has('round_id')) {
    db.exec('ALTER TABLE ledger_entries ADD COLUMN round_id TEXT;');
    dirty = true;
  }
  if (!entryCols.has('round_no')) {
    db.exec('ALTER TABLE ledger_entries ADD COLUMN round_no INTEGER;');
    dirty = true;
  }
  if (!entryCols.has('created_by_name')) {
    db.exec('ALTER TABLE ledger_entries ADD COLUMN created_by_name TEXT;');
    dirty = true;
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_entries_round ON ledger_entries(round_id);');

  // True LRU prepared-statement cache: hits are promoted to MRU order.
  function getCachedStmt(sql) {
    let stmt = stmtCache.get(sql);
    if (stmt) {
      stmtCache.delete(sql);
      stmtCache.set(sql, stmt);
      return stmt;
    }
    if (stmtCache.size >= MAX_CACHED_STMTS) {
      const oldestKey = stmtCache.keys().next().value;
      if (oldestKey !== undefined) stmtCache.delete(oldestKey);
    }
    stmt = db.prepare(sql);
    stmtCache.set(sql, stmt);
    return stmt;
  }

  function run(sql, params = []) {
    if (!db) throw new Error('Database is closed');
    const info = getCachedStmt(sql).run(...normalizeParams(params));
    dirty = true;
    return {
      changes: Number(info.changes),
      lastInsertRowid: info.lastInsertRowid != null ? Number(info.lastInsertRowid) : null,
    };
  }

  function get(sql, params = []) {
    if (!db) throw new Error('Database is closed');
    return normalizeRow(getCachedStmt(sql).get(...normalizeParams(params)));
  }

  function all(sql, params = []) {
    if (!db) throw new Error('Database is closed');
    return getCachedStmt(sql).all(...normalizeParams(params)).map((r) => ({ ...r }));
  }

  function exec(sql) {
    if (!db) throw new Error('Database is closed');
    stmtCache.clear();
    db.exec(sql);
    dirty = true;
  }

  // Re-entrant write transaction helper: outermost uses BEGIN IMMEDIATE so
  // concurrent writers serialize cleanly; nested calls use SAVEPOINTs.
  function transaction(fn) {
    if (!db) throw new Error('Database is closed');
    if (txDepth === 0) {
      txDepth = 1;
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = fn();
        db.exec('COMMIT');
        return result;
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch { /* rollback best-effort */ }
        throw err;
      } finally {
        txDepth = 0;
      }
    }
    const depth = ++txDepth;
    const spName = `sp_${depth}`;
    db.exec(`SAVEPOINT ${spName}`);
    try {
      const result = fn();
      db.exec(`RELEASE SAVEPOINT ${spName}`);
      return result;
    } catch (err) {
      try {
        db.exec(`ROLLBACK TO SAVEPOINT ${spName}`);
        db.exec(`RELEASE SAVEPOINT ${spName}`);
      } catch { /* savepoint rollback best-effort */ }
      throw err;
    } finally {
      txDepth = depth - 1;
    }
  }

  // Under WAL mode writes are already durable on COMMIT; save() performs a
  // fast non-blocking WAL checkpoint and clears the dirty flag.
  function save(mode = 'PASSIVE') {
    if (isMemory || !db) return;
    const safeMode = VALID_CHECKPOINT_MODES.has(mode) ? mode : 'PASSIVE';
    db.exec(`PRAGMA wal_checkpoint(${safeMode})`);
    dirty = false;
  }

  // Produce a standalone, plain single-file SQLite snapshot atomically.
  function backupTo(destPath) {
    if (!db || isMemory) {
      throw new Error('backupTo requires an open file-backed database');
    }
    const tmpPath = `${destPath}.tmp`;
    try { fs.unlinkSync(tmpPath); } catch { /* may not exist */ }
    try {
      db.prepare('VACUUM INTO ?').run(tmpPath);
      fs.renameSync(tmpPath, destPath);
    } catch (err) {
      try { fs.unlinkSync(tmpPath); } catch { /* may not exist */ }
      throw err;
    }
  }

  function onExit() {
    try { close(); } catch { /* ignore on exit */ }
  }

  function close() {
    process.off('exit', onExit);
    stmtCache.clear();
    txDepth = 0;
    if (db) {
      const handle = db;
      db = null;
      if (!isMemory) {
        try { handle.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* best-effort */ }
      }
      try { handle.close(); } catch { /* best-effort */ }
    }
    dirty = false;
  }

  process.once('exit', onExit);

  // Clear statements prepared during migrations and checkpoint if dirty.
  stmtCache.clear();
  if (dirty && !isMemory) {
    save('PASSIVE');
  }

  return {
    run,
    get,
    all,
    exec,
    transaction,
    save,
    backupTo,
    close,
    isDirty: () => dirty,
  };
}
