import initSqlJs from 'sql.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DB_PATH = path.join(__dirname, 'gameledger.db');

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
  CREATE INDEX IF NOT EXISTS idx_entries_player ON ledger_entries(player_id);
  CREATE INDEX IF NOT EXISTS idx_audit_room ON audit_log(room_id);
`;

export async function createDatabase(dbPath = process.env.DB_PATH || DEFAULT_DB_PATH) {
  const SQL = await initSqlJs();
  const isMemory = dbPath === ':memory:';
  let db;

  if (!isMemory && fs.existsSync(dbPath)) {
    const fileBuf = fs.readFileSync(dbPath);
    db = new SQL.Database(fileBuf);
  } else {
    db = new SQL.Database();
  }

  db.run('PRAGMA foreign_keys = ON;');
  db.run(SCHEMA);

  // Safe idempotent migrations for existing databases
  const tableColumns = (table) => {
    const stmt = db.prepare(`PRAGMA table_info(${table})`);
    const cols = new Set();
    try {
      while (stmt.step()) cols.add(stmt.getAsObject().name);
    } finally {
      stmt.free();
    }
    return cols;
  };

  const roomCols = tableColumns('rooms');
  if (!roomCols.has('ledger_mode')) {
    db.run("ALTER TABLE rooms ADD COLUMN ledger_mode TEXT NOT NULL DEFAULT 'STACK';");
  }
  const entryCols = tableColumns('ledger_entries');
  if (!entryCols.has('round_id')) {
    db.run('ALTER TABLE ledger_entries ADD COLUMN round_id TEXT;');
  }
  if (!entryCols.has('round_no')) {
    db.run('ALTER TABLE ledger_entries ADD COLUMN round_no INTEGER;');
  }
  if (!entryCols.has('created_by_name')) {
    db.run('ALTER TABLE ledger_entries ADD COLUMN created_by_name TEXT;');
  }
  db.run('CREATE INDEX IF NOT EXISTS idx_entries_round ON ledger_entries(round_id);');

  let dirty = false;

  function save() {
    if (isMemory || !db) return;
    const buffer = Buffer.from(db.export());
    const tmpPath = `${dbPath}.tmp`;
    let fd = null;
    try {
      fd = fs.openSync(tmpPath, 'w');
      let offset = 0;
      while (offset < buffer.length) {
        const written = fs.writeSync(fd, buffer, offset, buffer.length - offset);
        if (written === 0) throw new Error('Database snapshot write made no progress');
        offset += written;
      }
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = null;
      fs.renameSync(tmpPath, dbPath);
      dirty = false;
    } catch (err) {
      if (fd !== null) {
        try { fs.closeSync(fd); } catch { /* ignore */ }
      }
      try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
      dirty = true;
      throw err;
    }
  }

  // Initial snapshot if new file
  if (!isMemory && !fs.existsSync(dbPath)) {
    save();
  }

  const autosaveTimer = isMemory
    ? null
    : setInterval(() => {
        if (dirty) {
          try { save(); } catch (err) { console.error('Autosave failed:', err.message); }
        }
      }, 5000);
  if (autosaveTimer) autosaveTimer.unref();

  function run(sql, params = []) {
    const stmt = db.prepare(sql);
    try {
      stmt.bind(params);
      stmt.step();
      const changes = db.getRowsModified();
      dirty = true;
      return { changes };
    } finally {
      stmt.free();
    }
  }

  function get(sql, params = []) {
    const stmt = db.prepare(sql);
    try {
      stmt.bind(params);
      return stmt.step() ? stmt.getAsObject() : null;
    } finally {
      stmt.free();
    }
  }

  function all(sql, params = []) {
    const stmt = db.prepare(sql);
    const rows = [];
    try {
      stmt.bind(params);
      while (stmt.step()) {
        rows.push(stmt.getAsObject());
      }
      return rows;
    } finally {
      stmt.free();
    }
  }

  function close() {
    if (autosaveTimer) clearInterval(autosaveTimer);
    if (dirty && !isMemory) {
      try { save(); } catch { /* ignore */ }
    }
    db.close();
  }

  return { run, get, all, save, close };
}
