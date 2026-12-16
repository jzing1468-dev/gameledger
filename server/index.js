import crypto from 'crypto';
import express from 'express';
import cors from 'cors';
import { v4 as uuidv4 } from 'uuid';
import {
  computePlayerSummaries,
  groupScoreRounds,
  convertUnitsToCentsBalances,
  calculateSettlements,
  computeEvenSplitAdjustments,
  computeProportionalWinnerAdjustments,
  GAME_TYPES,
  LEDGER_MODES,
  ENTRY_TYPES,
  ROOM_STATUSES,
} from '@gameledger/core';
import {
  COOKIE_NAME,
  ACCESS_COOKIE_NAME,
  AUTH_SERVICE,
  parseCookies,
  getSessionUser,
  isMaster,
  isAdminCapable,
  mergeRoomAccessMap,
  signRoomAccessCookie,
  verifyRoomAccessCookie,
  buildAccessCookieHeader,
  requireAuth,
  requireAdminCapable,
} from './auth.js';
import { createDatabase } from './db.js';
import { createSseHub } from './sse.js';

const PLAYER_COLORS = [
  '#0075de', '#1aae39', '#e23b4a', '#ec7e00',
  '#7c3aed', '#0891b2', '#db2777', '#65a30d',
  '#d97706', '#2563eb', '#059669', '#dc2626',
];

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  const bytes = crypto.randomBytes(6);
  for (let i = 0; i < 6; i++) {
    code += chars[bytes[i] % chars.length];
  }
  return code;
}

function generateInviteToken() {
  return crypto.randomBytes(18).toString('base64url');
}

function nowIso() {
  return new Date().toISOString();
}

export function createApp({ db, sse = createSseHub() }) {
  const app = express();
  app.use(cors({ origin: true, credentials: true }));
  app.use(express.json({ limit: '1mb' }));

  // ── Helpers ──

  function getRoomByCode(code) {
    if (!code) return null;
    return db.get('SELECT * FROM rooms WHERE UPPER(code) = UPPER(?)', [String(code).trim()]);
  }

  function getRoomAdmins(roomId) {
    return db.all('SELECT username, role, added_by, created_at FROM room_admins WHERE room_id = ? ORDER BY created_at ASC', [roomId]);
  }

  function getRoomRole(roomId, user) {
    if (!user) return null;
    if (isMaster(user)) return 'master';
    const row = db.get('SELECT role FROM room_admins WHERE room_id = ? AND username = ?', [roomId, user.username]);
    return row ? row.role : null; // 'owner' | 'co_host' | null
  }

  function canManageRoom(roomId, user) {
    const role = getRoomRole(roomId, user);
    return role === 'master' || role === 'owner' || role === 'co_host';
  }

  function isOwnerOrMaster(roomId, user) {
    const role = getRoomRole(roomId, user);
    return role === 'master' || role === 'owner';
  }

  async function hasRoomAccess(req, room) {
    const user = await getSessionUser(req);
    if (user && canManageRoom(room.id, user)) {
      return { allowed: true, user, canManage: true, isOwnerOrMaster: isOwnerOrMaster(room.id, user) };
    }
    const cookies = parseCookies(req.headers.cookie);
    const accessMap = await verifyRoomAccessCookie(cookies[ACCESS_COOKIE_NAME]);
    if (accessMap && accessMap[room.id] && accessMap[room.id] >= room.access_version) {
      return { allowed: true, user, canManage: false, isOwnerOrMaster: false };
    }
    return { allowed: false, user, canManage: false, isOwnerOrMaster: false };
  }

  async function grantAccessCookie(req, res, room) {
    const cookies = parseCookies(req.headers.cookie);
    const existing = (await verifyRoomAccessCookie(cookies[ACCESS_COOKIE_NAME])) || {};
    const merged = mergeRoomAccessMap(existing, room.id, room.access_version);
    const signed = await signRoomAccessCookie(merged);
    res.setHeader('Set-Cookie', buildAccessCookieHeader(req, signed));
  }

  function touchRoom(roomId) {
    db.run('UPDATE rooms SET last_activity_at = ? WHERE id = ?', [nowIso(), roomId]);
  }

  function writeAudit(roomId, actorName, action, entityType, entityId, changes = null) {
    db.run(
      `INSERT INTO audit_log (room_id, actor_name, action, entity_type, entity_id, changes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [roomId, actorName || 'System', action, entityType, entityId || null, changes ? JSON.stringify(changes) : null, nowIso()]
    );
  }

  function getActorName(req, room, user) {
    if (user?.username) return user.username;
    const playerId = req.headers['x-player-id'];
    if (playerId) {
      const p = db.get('SELECT name FROM players WHERE id = ? AND room_id = ?', [String(playerId), room.id]);
      if (p) return p.name;
    }
    return 'Player';
  }

  function buildRoomPayload(room, { canManage, ownerOrMaster }) {
    const players = db.all('SELECT * FROM players WHERE room_id = ? ORDER BY joined_at ASC', [room.id]);
    const entries = db.all(
      `SELECT e.*, p.name AS player_name, p.color AS player_color
       FROM ledger_entries e
       JOIN players p ON p.id = e.player_id
       WHERE e.room_id = ?
       ORDER BY e.created_at DESC, e.rowid DESC`,
      [room.id]
    );
    const coHosts = getRoomAdmins(room.id);
    const auditLog = db.all(
      'SELECT * FROM audit_log WHERE room_id = ? ORDER BY id DESC LIMIT 100',
      [room.id]
    ).map((a) => ({
      ...a,
      changes: a.changes ? JSON.parse(a.changes) : null,
    }));

    const computed = computePlayerSummaries(players, entries);
    const rounds = groupScoreRounds(entries);
    const balances = convertUnitsToCentsBalances(computed.summaries, room.units_per_currency);
    let transfers = [];
    if (computed.isBalanced) {
      try {
        transfers = calculateSettlements(balances);
      } catch {
        transfers = [];
      }
    }

    const sanitizedRoom = {
      id: room.id,
      name: room.name,
      code: room.code,
      game_type: room.game_type,
      ledger_mode: room.ledger_mode || 'STACK',
      currency: room.currency,
      units_per_currency: room.units_per_currency,
      default_buy_in_units: room.default_buy_in_units,
      status: room.status,
      invite_token: canManage ? room.invite_token : undefined,
      invite_enabled: Boolean(room.invite_enabled),
      roster_locked: Boolean(room.roster_locked),
      retention_mode: room.retention_mode,
      default_lang: room.default_lang,
      is_archived: Boolean(room.archived_at),
      archived_at: room.archived_at,
      last_activity_at: room.last_activity_at,
      created_at: room.created_at,
    };

    return {
      room: sanitizedRoom,
      players,
      entries,
      rounds,
      summaries: computed.summaries,
      totals: {
        totalBuyInUnits: computed.totalBuyInUnits,
        totalCashOutUnits: computed.totalCashOutUnits,
        totalScoreUnits: computed.totalScoreUnits,
        totalAdjustmentUnits: computed.totalAdjustmentUnits,
        discrepancyUnits: computed.discrepancyUnits,
        pendingEntriesCount: computed.pendingEntriesCount,
        isBalanced: computed.isBalanced,
      },
      balances,
      transfers,
      canManage,
      isOwnerOrMaster: ownerOrMaster,
      coHosts: canManage ? coHosts : [],
      auditLog,
    };
  }

  // Middleware: load room & verify access
  async function withRoomAccess(req, res, next) {
    const room = getRoomByCode(req.params.code);
    if (!room) return res.status(404).json({ error: 'Room not found' });
    const access = await hasRoomAccess(req, room);
    if (!access.allowed) {
      return res.status(401).json({ error: 'Invite required to access this room' });
    }
    req.room = room;
    req.user = access.user;
    req.canManage = access.canManage;
    req.isOwnerOrMaster = access.isOwnerOrMaster;
    next();
  }

  async function requireRoomManager(req, res, next) {
    const room = getRoomByCode(req.params.code);
    if (!room) return res.status(404).json({ error: 'Room not found' });
    const user = await getSessionUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required', authUrl: `${AUTH_SERVICE}/login` });
    }
    if (!canManageRoom(room.id, user)) {
      return res.status(403).json({ error: 'Host or Co-Host access required' });
    }
    req.room = room;
    req.user = user;
    req.canManage = true;
    req.isOwnerOrMaster = isOwnerOrMaster(room.id, user);
    next();
  }

  async function requireRoomOwnerOrMaster(req, res, next) {
    const room = getRoomByCode(req.params.code);
    if (!room) return res.status(404).json({ error: 'Room not found' });
    const user = await getSessionUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required', authUrl: `${AUTH_SERVICE}/login` });
    }
    if (!isOwnerOrMaster(room.id, user)) {
      return res.status(403).json({ error: 'Room owner or master admin required' });
    }
    req.room = room;
    req.user = user;
    req.canManage = true;
    req.isOwnerOrMaster = true;
    next();
  }

  // ── Health & Auth ──

  app.get('/api/v1/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/api/v1/auth/me', requireAuth, (req, res) => {
    res.json({ username: req.user.username, role: req.user.role });
  });

  app.post('/api/v1/auth/logout', (req, res) => {
    const domain = process.env.COOKIE_DOMAIN;
    const isSecure = Boolean(req.secure || req.headers['x-forwarded-proto'] === 'https');
    const hostOnly = [`${COOKIE_NAME}=`, 'HttpOnly', 'Path=/', 'Max-Age=0', 'SameSite=Lax'];
    if (isSecure) hostOnly.push('Secure');
    const cookies = [hostOnly.join('; ')];
    if (domain) {
      const domainParts = [`${COOKIE_NAME}=`, 'HttpOnly', 'Path=/', 'Max-Age=0', 'SameSite=Lax', `Domain=${domain}`];
      if (isSecure) domainParts.push('Secure');
      cookies.push(domainParts.join('; '));
    }
    res.setHeader('Set-Cookie', cookies);
    res.json({ ok: true });
  });

  // ── Admin Rooms List & Room Creation ──

  app.get('/api/v1/admin/rooms', requireAdminCapable, (req, res) => {
    const master = isMaster(req.user);
    const rows = master
      ? db.all('SELECT * FROM rooms ORDER BY COALESCE(last_activity_at, created_at) DESC')
      : db.all(
          `SELECT r.* FROM rooms r
           JOIN room_admins ra ON ra.room_id = r.id
           WHERE ra.username = ?
           ORDER BY COALESCE(r.last_activity_at, r.created_at) DESC`,
          [req.user.username]
        );

    const result = rows.map((r) => {
      const playerCount = db.get('SELECT COUNT(*) AS c FROM players WHERE room_id = ?', [r.id])?.c || 0;
      const entryCount = db.get('SELECT COUNT(*) AS c FROM ledger_entries WHERE room_id = ?', [r.id])?.c || 0;
      const pendingCount = db.get(
        "SELECT COUNT(*) AS c FROM ledger_entries WHERE room_id = ? AND status = 'PENDING'",
        [r.id]
      )?.c || 0;
      const admins = getRoomAdmins(r.id);
      const owner = admins.find((a) => a.role === 'owner');
      return {
        ...r,
        invite_enabled: Boolean(r.invite_enabled),
        roster_locked: Boolean(r.roster_locked),
        is_archived: Boolean(r.archived_at),
        player_count: playerCount,
        entry_count: entryCount,
        pending_count: pendingCount,
        owner_username: owner?.username || null,
        co_hosts: admins.filter((a) => a.role === 'co_host').map((a) => a.username),
      };
    });

    res.json(result);
  });

  app.post('/api/v1/rooms', requireAdminCapable, async (req, res) => {
    const name = String(req.body?.name || '').trim();
    if (!name || name.length > 60) {
      return res.status(400).json({ error: 'Room name is required (1–60 chars)' });
    }

    const gameType = GAME_TYPES.includes(req.body?.game_type) ? req.body.game_type : 'POKER';
    const ledgerMode = LEDGER_MODES.includes(req.body?.ledger_mode)
      ? req.body.ledger_mode
      : gameType === 'MAHJONG'
      ? 'SCORE'
      : 'STACK';
    const currency = String(req.body?.currency || 'USD').trim().toUpperCase().slice(0, 6) || 'USD';
    const unitsPerCurrency = Number(req.body?.units_per_currency ?? 1);
    if (!Number.isFinite(unitsPerCurrency) || unitsPerCurrency <= 0) {
      return res.status(400).json({ error: 'units_per_currency must be a positive number' });
    }
    const rawBuyIn = req.body?.default_buy_in_units;
    const defaultBuyInUnits =
      ledgerMode === 'SCORE' && (rawBuyIn === undefined || rawBuyIn === null || rawBuyIn === '')
        ? 0
        : Math.trunc(Number(rawBuyIn ?? 100));
    if (!Number.isFinite(defaultBuyInUnits) || (ledgerMode === 'STACK' ? defaultBuyInUnits <= 0 : defaultBuyInUnits < 0)) {
      return res.status(400).json({ error: 'default_buy_in_units must be a valid integer' });
    }
    const retentionMode = req.body?.retention_mode === 'evergreen' ? 'evergreen' : 'auto_archive';
    const defaultLang = req.body?.default_lang === 'zh' ? 'zh' : 'en';

    const id = uuidv4();
    let code = generateRoomCode();
    while (getRoomByCode(code)) {
      code = generateRoomCode();
    }
    const inviteToken = generateInviteToken();
    const now = nowIso();

    db.run(
      `INSERT INTO rooms (id, name, code, game_type, ledger_mode, currency, units_per_currency, default_buy_in_units, status, invite_token, retention_mode, default_lang, last_activity_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, ?, ?, ?, ?)`,
      [id, name, code, gameType, ledgerMode, currency, unitsPerCurrency, defaultBuyInUnits, inviteToken, retentionMode, defaultLang, now, now]
    );
    db.run(
      `INSERT INTO room_admins (room_id, username, role, added_by, created_at)
       VALUES (?, ?, 'owner', ?, ?)`,
      [id, req.user.username, req.user.username, now]
    );
    writeAudit(id, req.user.username, 'ROOM_CREATED', 'room', id, { name, gameType, ledgerMode, currency, unitsPerCurrency, defaultBuyInUnits });
    db.save();

    const room = getRoomByCode(code);
    await grantAccessCookie(req, res, room);
    res.status(201).json({
      ...room,
      invite_enabled: Boolean(room.invite_enabled),
      roster_locked: Boolean(room.roster_locked),
      is_archived: Boolean(room.archived_at),
      owner_username: req.user.username,
      co_hosts: [],
    });
  });

  // ── Invites (SplitDumb Pattern) ──

  app.get('/api/v1/invite/:token/status', (req, res) => {
    const token = String(req.params.token || '').trim();
    const room = db.get('SELECT * FROM rooms WHERE invite_token = ?', [token]);
    if (!room || !room.invite_enabled) {
      return res.status(404).json({ error: 'Invalid or disabled invite link', reason: 'invalid' });
    }
    if (room.archived_at) {
      return res.status(410).json({ error: 'This room has been archived', reason: 'archived' });
    }
    res.json({ valid: true, name: room.name, game_type: room.game_type, status: room.status });
  });

  app.post('/api/v1/invite/:token/redeem', async (req, res) => {
    const token = String(req.params.token || '').trim();
    const room = db.get('SELECT * FROM rooms WHERE invite_token = ?', [token]);
    if (!room || !room.invite_enabled) {
      return res.status(404).json({ error: 'Invalid or disabled invite link', reason: 'invalid' });
    }
    if (room.archived_at) {
      return res.status(410).json({ error: 'This room has been archived', reason: 'archived' });
    }
    await grantAccessCookie(req, res, room);
    res.json({ code: room.code, name: room.name });
  });

  // ── Room Details & Live SSE ──

  app.get('/api/v1/rooms/:code', withRoomAccess, (req, res) => {
    res.json(buildRoomPayload(req.room, { canManage: req.canManage, ownerOrMaster: req.isOwnerOrMaster }));
  });

  app.get('/api/v1/rooms/:code/events', withRoomAccess, (req, res) => {
    sse.subscribe(req.room.code, res);
  });

  app.get('/api/v1/rooms/:code/audit', withRoomAccess, (req, res) => {
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 100));
    const rows = db.all('SELECT * FROM audit_log WHERE room_id = ? ORDER BY id DESC LIMIT ?', [req.room.id, limit]);
    res.json(rows.map((r) => ({ ...r, changes: r.changes ? JSON.parse(r.changes) : null })));
  });

  // ── Room Settings, Co-Hosts & Lifecycle ──

  app.patch('/api/v1/rooms/:code/settings', requireRoomManager, (req, res) => {
    const room = req.room;
    const updates = {};
    const fields = [];
    const params = [];

    if (typeof req.body?.name === 'string' && req.body.name.trim()) {
      updates.name = req.body.name.trim().slice(0, 60);
      fields.push('name = ?');
      params.push(updates.name);
    }
    if (GAME_TYPES.includes(req.body?.game_type)) {
      updates.game_type = req.body.game_type;
      fields.push('game_type = ?');
      params.push(updates.game_type);
    }
    if (LEDGER_MODES.includes(req.body?.ledger_mode)) {
      updates.ledger_mode = req.body.ledger_mode;
      fields.push('ledger_mode = ?');
      params.push(updates.ledger_mode);
    }
    if (typeof req.body?.currency === 'string' && req.body.currency.trim()) {
      updates.currency = req.body.currency.trim().toUpperCase().slice(0, 6);
      fields.push('currency = ?');
      params.push(updates.currency);
    }
    if (req.body?.units_per_currency !== undefined) {
      const val = Number(req.body.units_per_currency);
      if (!Number.isFinite(val) || val <= 0) {
        return res.status(400).json({ error: 'units_per_currency must be a positive number' });
      }
      updates.units_per_currency = val;
      fields.push('units_per_currency = ?');
      params.push(val);
    }
    if (req.body?.default_buy_in_units !== undefined) {
      const val = Math.trunc(Number(req.body.default_buy_in_units));
      if (!Number.isFinite(val) || val <= 0) {
        return res.status(400).json({ error: 'default_buy_in_units must be a positive integer' });
      }
      updates.default_buy_in_units = val;
      fields.push('default_buy_in_units = ?');
      params.push(val);
    }
    if (typeof req.body?.roster_locked === 'boolean') {
      updates.roster_locked = req.body.roster_locked;
      fields.push('roster_locked = ?');
      params.push(req.body.roster_locked ? 1 : 0);
    }
    if (typeof req.body?.invite_enabled === 'boolean') {
      updates.invite_enabled = req.body.invite_enabled;
      fields.push('invite_enabled = ?');
      params.push(req.body.invite_enabled ? 1 : 0);
    }
    if (req.body?.default_lang === 'en' || req.body?.default_lang === 'zh') {
      updates.default_lang = req.body.default_lang;
      fields.push('default_lang = ?');
      params.push(updates.default_lang);
    }
    if (req.body?.retention_mode === 'auto_archive' || req.body?.retention_mode === 'evergreen') {
      updates.retention_mode = req.body.retention_mode;
      fields.push('retention_mode = ?');
      params.push(updates.retention_mode);
    }

    if (fields.length > 0) {
      params.push(room.id);
      db.run(`UPDATE rooms SET ${fields.join(', ')} WHERE id = ?`, params);
      touchRoom(room.id);
      writeAudit(room.id, req.user.username, 'ROOM_SETTINGS_UPDATED', 'room', room.id, updates);
      db.save();
      sse.broadcast(room.code, 'settings_updated');
    }

    const updated = getRoomByCode(room.code);
    res.json({
      ...updated,
      invite_enabled: Boolean(updated.invite_enabled),
      roster_locked: Boolean(updated.roster_locked),
      is_archived: Boolean(updated.archived_at),
    });
  });

  app.post('/api/v1/rooms/:code/cohosts', requireRoomOwnerOrMaster, (req, res) => {
    const username = String(req.body?.username || '').trim();
    if (!username) return res.status(400).json({ error: 'Username is required' });
    const existing = db.get('SELECT * FROM room_admins WHERE room_id = ? AND username = ?', [req.room.id, username]);
    if (existing) return res.status(409).json({ error: 'User is already a host or co-host' });

    db.run(
      `INSERT INTO room_admins (room_id, username, role, added_by, created_at) VALUES (?, ?, 'co_host', ?, ?)`,
      [req.room.id, username, req.user.username, nowIso()]
    );
    writeAudit(req.room.id, req.user.username, 'COHOST_ADDED', 'room_admin', username, { username });
    db.save();
    sse.broadcast(req.room.code, 'cohosts_updated');
    res.status(201).json({ coHosts: getRoomAdmins(req.room.id) });
  });

  app.delete('/api/v1/rooms/:code/cohosts/:username', requireRoomOwnerOrMaster, (req, res) => {
    const username = String(req.params.username || '').trim();
    const row = db.get('SELECT * FROM room_admins WHERE room_id = ? AND username = ?', [req.room.id, username]);
    if (!row) return res.status(404).json({ error: 'Co-host not found' });
    if (row.role === 'owner') return res.status(400).json({ error: 'Cannot remove room owner' });

    db.run('DELETE FROM room_admins WHERE room_id = ? AND username = ?', [req.room.id, username]);
    writeAudit(req.room.id, req.user.username, 'COHOST_REMOVED', 'room_admin', username, { username });
    db.save();
    sse.broadcast(req.room.code, 'cohosts_updated');
    res.json({ coHosts: getRoomAdmins(req.room.id) });
  });

  app.post('/api/v1/rooms/:code/invite/rotate', requireRoomManager, (req, res) => {
    const newToken = generateInviteToken();
    db.run('UPDATE rooms SET invite_token = ?, invite_enabled = 1 WHERE id = ?', [newToken, req.room.id]);
    writeAudit(req.room.id, req.user.username, 'INVITE_ROTATED', 'room', req.room.id);
    db.save();
    const updated = getRoomByCode(req.room.code);
    res.json({ ...updated, invite_enabled: Boolean(updated.invite_enabled), is_archived: Boolean(updated.archived_at) });
  });

  app.post('/api/v1/rooms/:code/access/revoke', requireRoomManager, (req, res) => {
    db.run('UPDATE rooms SET access_version = access_version + 1 WHERE id = ?', [req.room.id]);
    writeAudit(req.room.id, req.user.username, 'ACCESS_REVOKED', 'room', req.room.id);
    db.save();
    const updated = getRoomByCode(req.room.code);
    res.json({ ...updated, invite_enabled: Boolean(updated.invite_enabled), is_archived: Boolean(updated.archived_at) });
  });

  app.post('/api/v1/rooms/:code/archive', requireRoomManager, (req, res) => {
    db.run('UPDATE rooms SET archived_at = ? WHERE id = ?', [nowIso(), req.room.id]);
    writeAudit(req.room.id, req.user.username, 'ROOM_ARCHIVED', 'room', req.room.id);
    db.save();
    sse.broadcast(req.room.code, 'room_archived');
    const updated = getRoomByCode(req.room.code);
    res.json({ ...updated, is_archived: Boolean(updated.archived_at) });
  });

  app.post('/api/v1/rooms/:code/reopen', requireRoomManager, (req, res) => {
    db.run('UPDATE rooms SET archived_at = NULL WHERE id = ?', [req.room.id]);
    writeAudit(req.room.id, req.user.username, 'ROOM_REOPENED', 'room', req.room.id);
    db.save();
    sse.broadcast(req.room.code, 'room_reopened');
    const updated = getRoomByCode(req.room.code);
    res.json({ ...updated, is_archived: Boolean(updated.archived_at) });
  });

  app.delete('/api/v1/rooms/:code', requireRoomOwnerOrMaster, (req, res) => {
    db.run('DELETE FROM rooms WHERE id = ?', [req.room.id]);
    db.save();
    res.json({ deleted: true, code: req.room.code });
  });

  // ── Players ──

  app.post('/api/v1/rooms/:code/players', withRoomAccess, (req, res) => {
    const room = req.room;
    if (!req.canManage && (room.roster_locked || room.status === 'CLOSED')) {
      return res.status(403).json({ error: 'Roster is locked or room is closed' });
    }
    const name = String(req.body?.name || '').trim();
    if (!name || name.length > 30) {
      return res.status(400).json({ error: 'Player name is required (1–30 chars)' });
    }
    const paymentHandle = String(req.body?.payment_handle || '').trim().slice(0, 60);

    const existing = db.get('SELECT * FROM players WHERE room_id = ? AND LOWER(name) = LOWER(?)', [room.id, name]);
    if (existing) {
      return res.status(409).json({ error: 'A player with that name already exists' });
    }

    const count = db.get('SELECT COUNT(*) AS c FROM players WHERE room_id = ?', [room.id])?.c || 0;
    const color = PLAYER_COLORS[count % PLAYER_COLORS.length];
    const id = uuidv4();
    const now = nowIso();

    db.run(
      'INSERT INTO players (id, room_id, name, color, payment_handle, joined_at) VALUES (?, ?, ?, ?, ?, ?)',
      [id, room.id, name, color, paymentHandle, now]
    );
    writeAudit(room.id, getActorName(req, room, req.user), 'PLAYER_JOINED', 'player', id, { name, paymentHandle });

    // Optional one-step initial buy-in (auto-approved in high-trust mode)
    const initialBuyIn = Math.trunc(Number(req.body?.initial_buy_in_units || 0));
    if (initialBuyIn > 0 && room.status !== 'CLOSED' && (room.ledger_mode || 'STACK') === 'STACK') {
      const entryId = uuidv4();
      const actorName = getActorName(req, room, req.user);
      db.run(
        `INSERT INTO ledger_entries
           (id, room_id, player_id, type, amount_units, status, note, created_by_player_id, created_by_username, created_by_name, reviewed_by_username, created_at)
         VALUES (?, ?, ?, 'BUY_IN', ?, 'APPROVED', '', ?, ?, ?, ?, ?)`,
        [
          entryId,
          room.id,
          id,
          initialBuyIn,
          req.headers['x-player-id'] ? String(req.headers['x-player-id']) : id,
          req.user?.username || null,
          actorName,
          req.user?.username || null,
          now,
        ]
      );
      writeAudit(room.id, actorName, 'ENTRY_BUY_IN_APPROVED', 'ledger_entry', entryId, {
        player: name,
        type: 'BUY_IN',
        amountUnits: initialBuyIn,
        status: 'APPROVED',
      });
    }

    touchRoom(room.id);
    db.save();
    sse.broadcast(room.code, 'player_added');

    const player = db.get('SELECT * FROM players WHERE id = ?', [id]);
    res.status(201).json(player);
  });

  app.patch('/api/v1/rooms/:code/players/:id', withRoomAccess, (req, res) => {
    const room = req.room;
    const player = db.get('SELECT * FROM players WHERE id = ? AND room_id = ?', [req.params.id, room.id]);
    if (!player) return res.status(404).json({ error: 'Player not found' });

    const name = req.body?.name !== undefined ? String(req.body.name).trim().slice(0, 30) : player.name;
    if (!name) return res.status(400).json({ error: 'Player name cannot be empty' });
    const paymentHandle =
      req.body?.payment_handle !== undefined
        ? String(req.body.payment_handle).trim().slice(0, 60)
        : player.payment_handle;

    if (name.toLowerCase() !== player.name.toLowerCase()) {
      const clash = db.get('SELECT id FROM players WHERE room_id = ? AND LOWER(name) = LOWER(?) AND id != ?', [
        room.id,
        name,
        player.id,
      ]);
      if (clash) return res.status(409).json({ error: 'A player with that name already exists' });
    }

    db.run('UPDATE players SET name = ?, payment_handle = ? WHERE id = ?', [name, paymentHandle, player.id]);
    touchRoom(room.id);
    writeAudit(room.id, getActorName(req, room, req.user), 'PLAYER_UPDATED', 'player', player.id, { name, paymentHandle });
    db.save();
    sse.broadcast(room.code, 'player_updated');

    res.json(db.get('SELECT * FROM players WHERE id = ?', [player.id]));
  });

  app.delete('/api/v1/rooms/:code/players/:id', requireRoomManager, (req, res) => {
    const player = db.get('SELECT * FROM players WHERE id = ? AND room_id = ?', [req.params.id, req.room.id]);
    if (!player) return res.status(404).json({ error: 'Player not found' });

    const entryCount = db.get('SELECT COUNT(*) AS c FROM ledger_entries WHERE player_id = ?', [player.id])?.c || 0;
    if (entryCount > 0 && req.query.force !== 'true') {
      return res.status(409).json({ error: 'Player has ledger entries. Pass force=true to remove anyway.' });
    }

    db.run('DELETE FROM players WHERE id = ?', [player.id]);
    touchRoom(req.room.id);
    writeAudit(req.room.id, req.user.username, 'PLAYER_REMOVED', 'player', player.id, { name: player.name });
    db.save();
    sse.broadcast(req.room.code, 'player_removed');
    res.json({ deleted: true });
  });

  // ── Ledger Entries & Approvals ──

  app.post('/api/v1/rooms/:code/entries', withRoomAccess, (req, res) => {
    const room = req.room;
    if (room.status === 'CLOSED') {
      return res.status(409).json({ error: 'Room is closed' });
    }

    const playerId = String(req.body?.player_id || '').trim();
    const player = db.get('SELECT * FROM players WHERE id = ? AND room_id = ?', [playerId, room.id]);
    if (!player) return res.status(404).json({ error: 'Player not found in this room' });

    const type = String(req.body?.type || '').toUpperCase();
    if (!ENTRY_TYPES.includes(type)) {
      return res.status(400).json({ error: `Invalid entry type. Must be one of: ${ENTRY_TYPES.join(', ')}` });
    }

    const amountUnits = Math.trunc(Number(req.body?.amount_units));
    if (!Number.isFinite(amountUnits)) {
      return res.status(400).json({ error: 'amount_units must be an integer' });
    }
    if ((type === 'BUY_IN' || type === 'REBUY') && amountUnits <= 0) {
      return res.status(400).json({ error: 'Buy-in / rebuy amount must be greater than 0' });
    }
    if (type === 'CASH_OUT' && amountUnits < 0) {
      return res.status(400).json({ error: 'Cash-out amount cannot be negative' });
    }

    const note = String(req.body?.note || '').trim().slice(0, 120);
    const id = uuidv4();
    const now = nowIso();

    // High-trust model: any room member can submit entries while OPEN; all actions are immediately APPROVED and audit-logged.
    const status = 'APPROVED';
    const createdByPlayerId = req.headers['x-player-id'] ? String(req.headers['x-player-id']) : null;
    const createdByUsername = req.user?.username || null;
    const actorName = getActorName(req, room, req.user);
    const reviewedByUsername = req.user?.username || null;

    // For CASH_OUT, replace existing approved CASH_OUT for this player if replace=true (default true for clean UX)
    if (type === 'CASH_OUT' && req.body?.replace !== false) {
      db.run("DELETE FROM ledger_entries WHERE room_id = ? AND player_id = ? AND type = 'CASH_OUT'", [
        room.id,
        player.id,
      ]);
    }

    db.run(
      `INSERT INTO ledger_entries
         (id, room_id, player_id, type, amount_units, status, note, created_by_player_id, created_by_username, created_by_name, reviewed_by_username, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, room.id, player.id, type, amountUnits, status, note, createdByPlayerId, createdByUsername, actorName, reviewedByUsername, now]
    );

    touchRoom(room.id);
    writeAudit(room.id, actorName, `ENTRY_${type}_${status}`, 'ledger_entry', id, {
      player: player.name,
      type,
      amountUnits,
      status,
      note,
    });
    db.save();
    sse.broadcast(room.code, 'entry_added');

    const created = db.get(
      `SELECT e.*, p.name AS player_name, p.color AS player_color
       FROM ledger_entries e JOIN players p ON p.id = e.player_id WHERE e.id = ?`,
      [id]
    );
    res.status(201).json(created);
  });

  app.patch('/api/v1/rooms/:code/entries/:id', requireRoomManager, (req, res) => {
    const entry = db.get('SELECT * FROM ledger_entries WHERE id = ? AND room_id = ?', [req.params.id, req.room.id]);
    if (!entry) return res.status(404).json({ error: 'Entry not found' });

    const player = db.get('SELECT name FROM players WHERE id = ?', [entry.player_id]);
    const fields = [];
    const params = [];
    const changes = { player: player?.name };

    if (req.body?.status && ['PENDING', 'APPROVED', 'REJECTED'].includes(req.body.status)) {
      fields.push('status = ?', 'reviewed_by_username = ?');
      params.push(req.body.status, req.user.username);
      changes.status = req.body.status;
    }
    if (req.body?.amount_units !== undefined) {
      const amount = Math.trunc(Number(req.body.amount_units));
      if (!Number.isFinite(amount)) return res.status(400).json({ error: 'amount_units must be an integer' });
      fields.push('amount_units = ?');
      params.push(amount);
      changes.amountUnits = amount;
    }
    if (req.body?.note !== undefined) {
      const note = String(req.body.note).trim().slice(0, 120);
      fields.push('note = ?');
      params.push(note);
      changes.note = note;
    }

    if (fields.length > 0) {
      params.push(entry.id);
      db.run(`UPDATE ledger_entries SET ${fields.join(', ')} WHERE id = ?`, params);
      touchRoom(req.room.id);
      const action =
        changes.status === 'APPROVED'
          ? 'ENTRY_APPROVED'
          : changes.status === 'REJECTED'
          ? 'ENTRY_REJECTED'
          : 'ENTRY_EDITED';
      writeAudit(req.room.id, req.user.username, action, 'ledger_entry', entry.id, changes);
      db.save();
      sse.broadcast(req.room.code, 'entry_updated');
    }

    const updated = db.get(
      `SELECT e.*, p.name AS player_name, p.color AS player_color
       FROM ledger_entries e JOIN players p ON p.id = e.player_id WHERE e.id = ?`,
      [entry.id]
    );
    res.json(updated);
  });

  app.delete('/api/v1/rooms/:code/entries/:id', withRoomAccess, (req, res) => {
    if (req.room.status === 'CLOSED' && !req.canManage) {
      return res.status(409).json({ error: 'Room is closed' });
    }
    const entry = db.get('SELECT * FROM ledger_entries WHERE id = ? AND room_id = ?', [req.params.id, req.room.id]);
    if (!entry) return res.status(404).json({ error: 'Entry not found' });
    const player = db.get('SELECT name FROM players WHERE id = ?', [entry.player_id]);
    const actorName = getActorName(req, req.room, req.user);

    db.run('DELETE FROM ledger_entries WHERE id = ?', [entry.id]);
    touchRoom(req.room.id);
    writeAudit(req.room.id, actorName, 'ENTRY_DELETED', 'ledger_entry', entry.id, {
      player: player?.name,
      type: entry.type,
      amountUnits: entry.amount_units,
    });
    db.save();
    sse.broadcast(req.room.code, 'entry_deleted');
    res.json({ deleted: true });
  });

  // ── Round-by-Round Scoring (SCORE mode: Mahjong, card/board games) ──

  app.post('/api/v1/rooms/:code/rounds', withRoomAccess, (req, res) => {
    const room = req.room;
    if (room.status === 'CLOSED') {
      return res.status(409).json({ error: 'Room is closed' });
    }

    const rawScores = Array.isArray(req.body?.scores) ? req.body.scores : [];
    const players = db.all('SELECT * FROM players WHERE room_id = ?', [room.id]);
    const playerMap = new Map(players.map((p) => [p.id, p]));

    const cleaned = [];
    const seen = new Set();
    for (const item of rawScores) {
      const playerId = String(item?.player_id || '').trim();
      const amountUnits = Math.trunc(Number(item?.amount_units));
      if (!playerId || !playerMap.has(playerId)) {
        return res.status(400).json({ error: 'All scores must reference valid players in this room' });
      }
      if (seen.has(playerId)) {
        return res.status(400).json({ error: 'Duplicate player in round scores' });
      }
      if (!Number.isFinite(amountUnits)) {
        return res.status(400).json({ error: 'All round scores must be integers' });
      }
      seen.add(playerId);
      if (amountUnits !== 0) {
        cleaned.push({ player: playerMap.get(playerId), amountUnits });
      }
    }

    if (cleaned.length < 2) {
      return res.status(400).json({ error: 'Enter non-zero scores for at least 2 players' });
    }

    const sum = cleaned.reduce((acc, s) => acc + s.amountUnits, 0);
    if (sum !== 0) {
      return res.status(400).json({
        error: `Round scores must sum to 0 (currently off by ${sum > 0 ? `+${sum}` : sum})`,
        sum,
      });
    }

    const note = String(req.body?.note || '').trim().slice(0, 120);
    const roundId = uuidv4();
    const maxRow = db.get('SELECT MAX(round_no) AS m FROM ledger_entries WHERE room_id = ?', [room.id]);
    const roundNo = (maxRow?.m || 0) + 1;
    const now = nowIso();
    const createdByPlayerId = req.headers['x-player-id'] ? String(req.headers['x-player-id']) : null;
    const createdByUsername = req.user?.username || null;
    const actorName = getActorName(req, room, req.user);

    for (const s of cleaned) {
      db.run(
        `INSERT INTO ledger_entries
           (id, room_id, player_id, type, amount_units, status, note, round_id, round_no, created_by_player_id, created_by_username, created_by_name, reviewed_by_username, created_at)
         VALUES (?, ?, ?, 'SCORE', ?, 'APPROVED', ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          uuidv4(),
          room.id,
          s.player.id,
          s.amountUnits,
          note,
          roundId,
          roundNo,
          createdByPlayerId,
          createdByUsername,
          actorName,
          createdByUsername,
          now,
        ]
      );
    }

    touchRoom(room.id);
    writeAudit(room.id, actorName, 'ROUND_ADDED', 'round', roundId, {
      roundNo,
      note,
      scores: cleaned.map((s) => ({ player: s.player.name, amountUnits: s.amountUnits })),
    });
    db.save();
    sse.broadcast(room.code, 'round_added');

    const updatedRoom = getRoomByCode(room.code);
    res.status(201).json(buildRoomPayload(updatedRoom, { canManage: req.canManage, ownerOrMaster: req.isOwnerOrMaster }));
  });

  app.delete('/api/v1/rooms/:code/rounds/:roundId', withRoomAccess, (req, res) => {
    const room = req.room;
    if (room.status === 'CLOSED' && !req.canManage) {
      return res.status(409).json({ error: 'Room is closed' });
    }
    const roundId = String(req.params.roundId || '').trim();
    const existing = db.all(
      `SELECT e.*, p.name AS player_name FROM ledger_entries e
       JOIN players p ON p.id = e.player_id
       WHERE e.room_id = ? AND e.round_id = ?`,
      [room.id, roundId]
    );
    if (existing.length === 0) {
      return res.status(404).json({ error: 'Round not found' });
    }

    const actorName = getActorName(req, room, req.user);
    db.run('DELETE FROM ledger_entries WHERE room_id = ? AND round_id = ?', [room.id, roundId]);
    touchRoom(room.id);
    writeAudit(room.id, actorName, 'ROUND_DELETED', 'round', roundId, {
      roundNo: existing[0].round_no,
      scores: existing.map((e) => ({ player: e.player_name, amountUnits: e.amount_units })),
    });
    db.save();
    sse.broadcast(room.code, 'round_deleted');

    const updatedRoom = getRoomByCode(room.code);
    res.json(buildRoomPayload(updatedRoom, { canManage: req.canManage, ownerOrMaster: req.isOwnerOrMaster }));
  });

  // ── Settlement Status & Discrepancy Reconciliation ──

  app.post('/api/v1/rooms/:code/status', requireRoomManager, (req, res) => {
    const nextStatus = String(req.body?.status || '').toUpperCase();
    if (!ROOM_STATUSES.includes(nextStatus)) {
      return res.status(400).json({ error: `Invalid status. Must be one of: ${ROOM_STATUSES.join(', ')}` });
    }

    if (nextStatus === 'CLOSED') {
      const players = db.all('SELECT * FROM players WHERE room_id = ?', [req.room.id]);
      const entries = db.all('SELECT * FROM ledger_entries WHERE room_id = ?', [req.room.id]);
      const computed = computePlayerSummaries(players, entries);
      if (computed.pendingEntriesCount > 0) {
        return res.status(409).json({
          error: 'Approve or reject all pending buy-ins before closing settlement',
          pendingEntriesCount: computed.pendingEntriesCount,
        });
      }
      if (computed.discrepancyUnits !== 0) {
        return res.status(409).json({
          error: `Bank discrepancy of ${computed.discrepancyUnits} units must be resolved before finalizing settlement`,
          discrepancyUnits: computed.discrepancyUnits,
        });
      }
    }

    db.run('UPDATE rooms SET status = ? WHERE id = ?', [nextStatus, req.room.id]);
    touchRoom(req.room.id);
    writeAudit(req.room.id, req.user.username, 'ROOM_STATUS_CHANGED', 'room', req.room.id, {
      from: req.room.status,
      to: nextStatus,
    });
    db.save();
    sse.broadcast(req.room.code, 'status_changed');

    const updatedRoom = getRoomByCode(req.room.code);
    res.json(buildRoomPayload(updatedRoom, { canManage: true, ownerOrMaster: req.isOwnerOrMaster }));
  });

  app.post('/api/v1/rooms/:code/reconcile', withRoomAccess, (req, res) => {
    const room = req.room;
    if (room.status === 'CLOSED') {
      return res.status(409).json({ error: 'Room is closed' });
    }
    const mode = String(req.body?.mode || '').toUpperCase();
    const players = db.all('SELECT * FROM players WHERE room_id = ?', [room.id]);
    const entries = db.all('SELECT * FROM ledger_entries WHERE room_id = ?', [room.id]);
    const computed = computePlayerSummaries(players, entries);

    if (mode !== 'MANUAL' && computed.discrepancyUnits === 0) {
      return res.status(400).json({ error: 'Bank is already balanced (discrepancy is 0)' });
    }

    let adjustments = [];
    try {
      if (mode === 'EVEN_SPLIT') {
        adjustments = computeEvenSplitAdjustments(computed.summaries, computed.discrepancyUnits);
      } else if (mode === 'PROPORTIONAL_WINNERS') {
        adjustments = computeProportionalWinnerAdjustments(computed.summaries, computed.discrepancyUnits);
      } else if (mode === 'MANUAL') {
        const playerId = String(req.body?.player_id || '').trim();
        const amountUnits = Math.trunc(Number(req.body?.amount_units));
        const player = players.find((p) => p.id === playerId);
        if (!player) return res.status(404).json({ error: 'Player not found' });
        if (!Number.isFinite(amountUnits) || amountUnits === 0) {
          return res.status(400).json({ error: 'Non-zero integer amount_units is required' });
        }
        adjustments = [
          {
            playerId: player.id,
            name: player.name,
            amountUnits,
            note: String(req.body?.note || 'Manual discrepancy adjustment').trim().slice(0, 120),
          },
        ];
      } else {
        return res.status(400).json({ error: 'Invalid mode. Use EVEN_SPLIT, PROPORTIONAL_WINNERS, or MANUAL' });
      }
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }

    const now = nowIso();
    const actorName = getActorName(req, room, req.user);
    const createdByPlayerId = req.headers['x-player-id'] ? String(req.headers['x-player-id']) : null;
    for (const adj of adjustments) {
      db.run(
        `INSERT INTO ledger_entries
           (id, room_id, player_id, type, amount_units, status, note, created_by_player_id, created_by_username, created_by_name, reviewed_by_username, created_at)
         VALUES (?, ?, ?, 'ADJUSTMENT', ?, 'APPROVED', ?, ?, ?, ?, ?, ?)`,
        [uuidv4(), room.id, adj.playerId, adj.amountUnits, adj.note, createdByPlayerId, req.user?.username || null, actorName, req.user?.username || null, now]
      );
    }

    touchRoom(room.id);
    writeAudit(room.id, actorName, `RECONCILE_${mode}`, 'room', room.id, {
      mode,
      previousDiscrepancy: computed.discrepancyUnits,
      adjustments,
    });
    db.save();
    sse.broadcast(room.code, 'reconciled');

    const updatedRoom = getRoomByCode(room.code);
    res.json(buildRoomPayload(updatedRoom, { canManage: req.canManage, ownerOrMaster: req.isOwnerOrMaster }));
  });

  return app;
}

// Start server when executed directly
const isDirectRun = process.argv[1] && new URL(`file://${process.argv[1]}`).href === import.meta.url;
if (isDirectRun) {
  const PORT = parseInt(process.env.PORT, 10) || 3003;
  const HOST = process.env.HOST || '127.0.0.1';
  createDatabase()
    .then((db) => {
      const app = createApp({ db });
      app.listen(PORT, HOST, () => {
        console.log(`GameLedger backend listening on http://${HOST}:${PORT}`);
      });
    })
    .catch((err) => {
      console.error('Failed to start GameLedger backend:', err);
      process.exit(1);
    });
}
