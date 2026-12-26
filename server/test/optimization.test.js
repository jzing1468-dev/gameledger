import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { createDatabase } from '../db.js';
import { createApp } from '../index.js';
import { createSseHub } from '../sse.js';
import { createProxyServer } from '../../proxy.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_JS = path.resolve(__dirname, '..', 'db.js');
const INDEX_JS = path.resolve(__dirname, '..', 'index.js');
const BACKUP_SCRIPT = path.resolve(__dirname, '..', '..', 'scripts', 'backup-db.js');
const TEST_SECRET = 'test-auth-secret-gameledger-opt';
process.env.AUTH_SECRET = TEST_SECRET;

async function makeSessionCookie(username, role = 'admin') {
  const secret = new TextEncoder().encode(TEST_SECRET);
  const token = await new SignJWT({ username, role })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(secret);
  return `johnzhong_session=${token}`;
}

function waitForLine(stream, pattern, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Timed out waiting for ${pattern}; got: ${buf}`));
    }, timeoutMs);
    const onData = (chunk) => {
      buf += chunk.toString('utf8');
      if (pattern.test(buf)) {
        cleanup();
        resolve(buf);
      }
    };
    const cleanup = () => {
      clearTimeout(timer);
      stream.off('data', onData);
    };
    stream.on('data', onData);
  });
}

describe('DB & WAL resilience', () => {
  it('enforces foreign_keys ON cascades, validates headers, and supports nested SAVEPOINT transactions', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gameledger-fk-'));
    const dbPath = path.join(dir, 'fk.db');
    const badPath = path.join(dir, 'bad.db');
    let db = null;

    try {
      fs.writeFileSync(badPath, 'not a sqlite database file');
      await expect(createDatabase(badPath)).rejects.toThrow(/Invalid SQLite database header/i);

      db = await createDatabase(dbPath);
      expect(db.get('PRAGMA foreign_keys')?.foreign_keys).toBe(1);
      expect(String(db.get('PRAGMA journal_mode')?.journal_mode).toLowerCase()).toBe('wal');

      // Nested transaction rollback leaves outer insert intact
      db.transaction(() => {
        db.run(
          "INSERT INTO rooms (id, name, code, invite_token) VALUES ('r1', 'Room 1', 'ROOM01', 'tok1')"
        );
        db.run(
          "INSERT INTO room_admins (room_id, username, role) VALUES ('r1', 'owner1', 'owner')"
        );
        expect(() => {
          db.transaction(() => {
            db.run(
              "INSERT INTO players (id, room_id, name, color) VALUES ('p-rollback', 'r1', 'Rollback', '#111')"
            );
            throw new Error('force savepoint rollback');
          });
        }).toThrow('force savepoint rollback');

        db.run(
          "INSERT INTO players (id, room_id, name, color) VALUES ('p1', 'r1', 'Alice', '#222')"
        );
        db.run(
          "INSERT INTO ledger_entries (id, room_id, player_id, type, amount_units) VALUES ('e1', 'r1', 'p1', 'BUY_IN', 100)"
        );
        db.run(
          "INSERT INTO audit_log (room_id, actor_name, action, entity_type) VALUES ('r1', 'owner1', 'TEST', 'room')"
        );
      });

      expect(db.get("SELECT id FROM players WHERE id = 'p-rollback'")).toBeNull();
      expect(db.get("SELECT id FROM players WHERE id = 'p1'")).toEqual({ id: 'p1' });

      // Deleting player cascades to ledger_entries
      db.run("DELETE FROM players WHERE id = 'p1'");
      expect(db.get("SELECT COUNT(*) AS c FROM ledger_entries WHERE room_id = 'r1'").c).toBe(0);

      // Deleting room cascades to room_admins, players, ledger_entries, audit_log
      db.run(
        "INSERT INTO players (id, room_id, name, color) VALUES ('p2', 'r1', 'Bob', '#333')"
      );
      db.run(
        "INSERT INTO ledger_entries (id, room_id, player_id, type, amount_units) VALUES ('e2', 'r1', 'p2', 'BUY_IN', 50)"
      );
      db.run("DELETE FROM rooms WHERE id = 'r1'");
      expect(db.get("SELECT COUNT(*) AS c FROM room_admins WHERE room_id = 'r1'").c).toBe(0);
      expect(db.get("SELECT COUNT(*) AS c FROM players WHERE room_id = 'r1'").c).toBe(0);
      expect(db.get("SELECT COUNT(*) AS c FROM ledger_entries WHERE room_id = 'r1'").c).toBe(0);
      expect(db.get("SELECT COUNT(*) AS c FROM audit_log WHERE room_id = 'r1'").c).toBe(0);

      db.close();
      db = null;
      expect(fs.existsSync(`${dbPath}-wal`)).toBe(false);
      expect(fs.existsSync(`${dbPath}-shm`)).toBe(false);
    } finally {
      try { db?.close(); } catch { /* ignore */ }
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('captures uncheckpointed WAL writes via scripts/backup-db.js and recovers 100% after SIGKILL', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gameledger-wal-'));
    const liveDb = path.join(dir, 'live.db');
    const onlineSnap = path.join(dir, 'online.db');
    const child = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
          import { createDatabase } from ${JSON.stringify(`file://${DB_JS}`)};
          const db = await createDatabase(${JSON.stringify(liveDb)});
          db.transaction(() => {
            db.run("INSERT INTO rooms (id, name, code, invite_token) VALUES ('r-wal', 'WalRoom', 'WAL999', 'tok-wal')");
          });
          console.log('LIVE_READY');
          setInterval(() => {}, 1000);
        `,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );

    try {
      await waitForLine(child.stdout, /LIVE_READY/);
      expect(fs.existsSync(`${liveDb}-wal`)).toBe(true);

      execFileSync(process.execPath, [BACKUP_SCRIPT, liveDb, onlineSnap], { encoding: 'utf8' });

      const exited = new Promise((resolve) => child.once('exit', (code, sig) => resolve({ code, sig })));
      child.kill('SIGKILL');
      const exitInfo = await exited;
      expect(exitInfo.sig).toBe('SIGKILL');

      const snap = new DatabaseSync(onlineSnap, { readOnly: true });
      try {
        expect(snap.prepare('PRAGMA integrity_check').get().integrity_check).toBe('ok');
        expect(snap.prepare("SELECT code FROM rooms WHERE id = 'r-wal'").get()?.code).toBe('WAL999');
      } finally {
        snap.close();
      }
      expect(fs.existsSync(`${onlineSnap}.tmp`)).toBe(false);

      const recovered = await createDatabase(liveDb);
      expect(recovered.get("SELECT code FROM rooms WHERE id = 'r-wal'")?.code).toBe('WAL999');
      recovered.close();
      expect(fs.existsSync(`${liveDb}-wal`)).toBe(false);
      expect(fs.existsSync(`${liveDb}-shm`)).toBe(false);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fast-fails writes with 503 during external BEGIN IMMEDIATE while WAL reads return 200', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gameledger-busy-'));
    const dbPath = path.join(dir, 'busy.db');
    const adminCookie = await makeSessionCookie('john', 'admin');

    const serverChild = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
          process.env.DB_PATH = ${JSON.stringify(dbPath)};
          process.env.AUTH_SECRET = ${JSON.stringify(TEST_SECRET)};
          process.env.DB_BUSY_TIMEOUT_MS = '150';
          import { createDatabase } from ${JSON.stringify(`file://${DB_JS}`)};
          import { createApp } from ${JSON.stringify(`file://${INDEX_JS}`)};
          const db = await createDatabase(process.env.DB_PATH);
          const app = createApp({ db });
          const server = app.listen(0, '127.0.0.1', () => {
            console.log('PORT=' + server.address().port);
          });
        `,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );

    let locker = null;
    try {
      const out = await waitForLine(serverChild.stdout, /PORT=\d+/);
      const port = Number(out.match(/PORT=(\d+)/)[1]);
      const base = `http://127.0.0.1:${port}/api/v1`;
      const api = async (method, url, body) => {
        const res = await fetch(`${base}${url}`, {
          method,
          headers: {
            Cookie: adminCookie,
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        const json = await res.json().catch(() => null);
        return { status: res.status, json };
      };

      const created = await api('POST', '/rooms', { name: 'BusyPoker' });
      expect(created.status).toBe(201);
      const code = created.json.code;

      const alice = await api('POST', `/rooms/${code}/players`, { name: 'Alice' });
      expect(alice.status).toBe(201);

      locker = spawn(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `
            import { DatabaseSync } from 'node:sqlite';
            const d = new DatabaseSync(${JSON.stringify(dbPath)});
            d.exec('BEGIN IMMEDIATE');
            d.prepare('UPDATE rooms SET name = name WHERE code = ?').run(${JSON.stringify(code)});
            console.log('LOCKED');
            process.stdin.resume();
            process.stdin.on('end', () => {
              try { d.exec('ROLLBACK'); } catch {}
              d.close();
              process.exit(0);
            });
          `,
        ],
        { stdio: ['pipe', 'pipe', 'pipe'] }
      );
      await waitForLine(locker.stdout, /LOCKED/);

      const readRes = await api('GET', `/rooms/${code}`);
      expect(readRes.status).toBe(200);

      const t0 = Date.now();
      const writeRes = await api('POST', `/rooms/${code}/entries`, {
        player_id: alice.json.id,
        type: 'BUY_IN',
        amount_units: 100,
      });
      expect(writeRes.status).toBe(503);
      expect(writeRes.json.error).toMatch(/busy/i);
      expect(Date.now() - t0).toBeLessThan(1000);

      const lockerExit = new Promise((resolve) => locker.once('exit', resolve));
      locker.stdin.end();
      await lockerExit;
      locker = null;

      const retryRes = await api('POST', `/rooms/${code}/entries`, {
        player_id: alice.json.id,
        type: 'BUY_IN',
        amount_units: 100,
      });
      expect(retryRes.status).toBe(201);
    } finally {
      if (locker && locker.exitCode === null) locker.kill('SIGKILL');
      if (serverChild.exitCode === null) serverChild.kill('SIGTERM');
      await new Promise((resolve) => (serverChild.exitCode !== null ? resolve() : serverChild.once('exit', resolve)));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Query optimizations, proxy caching, and SSE isolation', () => {
  let db;
  let sse;
  let backendServer;
  let proxyServer;
  let backendPort;
  let proxyBase;
  let staticDir;
  let adminCookie;
  let hostCookie;
  let coHostCookie;

  beforeAll(async () => {
    staticDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gameledger-static-'));
    const assetsDir = path.join(staticDir, 'assets');
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.writeFileSync(path.join(staticDir, 'index.html'), `<!doctype html><html><body>${'PlayDumb '.repeat(40)}</body></html>`);
    fs.writeFileSync(path.join(assetsDir, 'app-abc123.js'), 'console.log("playdumb");'.repeat(40));
    fs.writeFileSync(path.join(assetsDir, 'app-abc123.js.map'), '{"version":3}');

    db = await createDatabase(':memory:');
    sse = createSseHub();
    const app = createApp({ db, sse });
    await new Promise((resolve) => {
      backendServer = app.listen(0, '127.0.0.1', () => {
        backendPort = backendServer.address().port;
        resolve();
      });
    });

    proxyServer = createProxyServer({ backendPort, staticDir });
    await new Promise((resolve) => {
      proxyServer.listen(0, '127.0.0.1', () => {
        proxyBase = `http://127.0.0.1:${proxyServer.address().port}`;
        resolve();
      });
    });

    adminCookie = await makeSessionCookie('john', 'admin');
    hostCookie = await makeSessionCookie('host1', 'group_admin');
    coHostCookie = await makeSessionCookie('cohost1', 'group_admin');
  });

  afterAll(async () => {
    sse.closeAll();
    await new Promise((resolve) => proxyServer.close(resolve));
    await new Promise((resolve) => backendServer.close(resolve));
    db.close();
    fs.rmSync(staticDir, { recursive: true, force: true });
  });

  it('supports rooms-summary, include_audit=0, aggregated admin/rooms, and lowercase room codes', async () => {
    const create = async (cookie, body) => {
      const r = await fetch(`${proxyBase}/api/v1/rooms`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify(body),
      });
      expect(r.status).toBe(201);
      return r.json();
    };

    const room1 = await create(hostCookie, { name: 'Alpha', game_type: 'POKER' });
    const room2 = await create(adminCookie, { name: 'Beta', game_type: 'MAHJONG' });

    // Add cohost1 to room1
    const chRes = await fetch(`${proxyBase}/api/v1/rooms/${room1.code}/cohosts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: hostCookie },
      body: JSON.stringify({ username: 'cohost1' }),
    });
    expect(chRes.status).toBe(201);

    // Redeem invite for room1 as anonymous player
    const redeemRes = await fetch(`${proxyBase}/api/v1/invite/${room1.invite_token}/redeem`, { method: 'POST' });
    const playerCookie = redeemRes.headers.get('set-cookie').split(';')[0];

    // Add players and entries (including 1 PENDING entry inserted directly to verify pending_count)
    const p1Res = await fetch(`${proxyBase}/api/v1/rooms/${room1.code}/players`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: hostCookie },
      body: JSON.stringify({ name: 'Alice', initial_buy_in_units: 100 }),
    });
    const p1 = await p1Res.json();
    await fetch(`${proxyBase}/api/v1/rooms/${room1.code}/players`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: hostCookie },
      body: JSON.stringify({ name: 'Bob' }),
    });
    db.run(
      "INSERT INTO ledger_entries (id, room_id, player_id, type, amount_units, status) VALUES ('pend-1', ?, ?, 'REBUY', 50, 'PENDING')",
      [room1.id, p1.id]
    );

    // rooms-summary auth matrix
    const playerSummary = await fetch(
      `${proxyBase}/api/v1/rooms-summary?codes=${room1.code.toLowerCase()},${room2.code},NOPE99`,
      { headers: { Cookie: playerCookie } }
    ).then((r) => r.json());
    expect(playerSummary.results[room1.code]).toMatchObject({
      status: 200,
      code: room1.code,
      name: 'Alpha',
      game_type: 'POKER',
      ledger_mode: 'STACK',
      room_status: 'OPEN',
    });
    expect(playerSummary.results[room2.code]).toEqual({ status: 401 });
    expect(playerSummary.results.NOPE99).toEqual({ status: 401 });

    const coHostSummary = await fetch(
      `${proxyBase}/api/v1/rooms-summary?codes=${room1.code},${room2.code}`,
      { headers: { Cookie: coHostCookie } }
    ).then((r) => r.json());
    expect(coHostSummary.results[room1.code].status).toBe(200);
    expect(coHostSummary.results[room2.code]).toEqual({ status: 401 });

    const masterSummary = await fetch(
      `${proxyBase}/api/v1/rooms-summary?codes=${room1.code},${room2.code},NOPE99`,
      { headers: { Cookie: adminCookie } }
    ).then((r) => r.json());
    expect(masterSummary.results[room1.code].status).toBe(200);
    expect(masterSummary.results[room2.code].status).toBe(200);
    expect(masterSummary.results.NOPE99).toEqual({ status: 404 });

    // Archive room1 -> player gets 410, then reopen
    await fetch(`${proxyBase}/api/v1/rooms/${room1.code}/archive`, {
      method: 'POST',
      headers: { Cookie: hostCookie },
    });
    const archSummary = await fetch(`${proxyBase}/api/v1/rooms-summary?codes=${room1.code}`, {
      headers: { Cookie: playerCookie },
    }).then((r) => r.json());
    expect(archSummary.results[room1.code]).toEqual({ status: 410 });
    await fetch(`${proxyBase}/api/v1/rooms/${room1.code}/reopen`, {
      method: 'POST',
      headers: { Cookie: hostCookie },
    });

    // Lowercase room code + include_audit=0 vs default vs /audit?limit=2
    const noAudit = await fetch(`${proxyBase}/api/v1/rooms/${room1.code.toLowerCase()}?include_audit=0`, {
      headers: { Cookie: playerCookie },
    }).then((r) => r.json());
    expect(noAudit.room.code).toBe(room1.code);
    expect('auditLog' in noAudit).toBe(false);

    const withAudit = await fetch(`${proxyBase}/api/v1/rooms/${room1.code}`, {
      headers: { Cookie: playerCookie },
    }).then((r) => r.json());
    expect(Array.isArray(withAudit.auditLog)).toBe(true);
    expect(withAudit.auditLog.length).toBeGreaterThan(0);

    const limitedAudit = await fetch(`${proxyBase}/api/v1/rooms/${room1.code}/audit?limit=2`, {
      headers: { Cookie: playerCookie },
    }).then((r) => r.json());
    expect(limitedAudit).toHaveLength(2);

    // Aggregated /admin/rooms counts & roles
    const adminRooms = await fetch(`${proxyBase}/api/v1/admin/rooms`, {
      headers: { Cookie: hostCookie },
    }).then((r) => r.json());
    expect(adminRooms).toHaveLength(1);
    expect(adminRooms[0]).toMatchObject({
      code: room1.code,
      player_count: 2,
      entry_count: 2,
      pending_count: 1,
      owner_username: 'host1',
      co_hosts: ['cohost1'],
    });
  });

  it('serves gzip, ETag 304, immutable assets, blocks traversal/.map, and isolates SSE', async () => {
    const assetRes = await fetch(`${proxyBase}/assets/app-abc123.js`, {
      headers: { 'Accept-Encoding': 'gzip' },
    });
    expect(assetRes.status).toBe(200);
    expect(assetRes.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(assetRes.headers.get('content-encoding')).toBe('gzip');
    expect(assetRes.headers.get('vary')).toMatch(/Accept-Encoding/i);
    const etag = assetRes.headers.get('etag');
    expect(etag).toBeTruthy();

    const notMod = await fetch(`${proxyBase}/assets/app-abc123.js`, {
      headers: { 'If-None-Match': etag },
    });
    expect(notMod.status).toBe(304);

    const htmlRes = await fetch(`${proxyBase}/`, {
      headers: { 'Accept-Encoding': 'gzip' },
    });
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get('cache-control')).toBe('no-cache');
    expect(htmlRes.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(htmlRes.headers.get('content-encoding')).toBe('gzip');

    const mapRes = await fetch(`${proxyBase}/assets/app-abc123.js.map`);
    expect(mapRes.status).toBe(404);

    const travRes = await fetch(`${proxyBase}/..%2Fpackage.json`);
    expect(travRes.status).toBe(403);

    // SSE stream test + concurrent REST request + clean client abort
    const room = await fetch(`${proxyBase}/api/v1/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ name: 'SseRoom' }),
    }).then((r) => r.json());

    const parsed = new URL(`${proxyBase}/api/v1/rooms/${room.code}/events`);
    const sseReq = http.request({
      hostname: parsed.hostname,
      port: parsed.port,
      path: parsed.pathname,
      headers: { Cookie: adminCookie },
    });

    const events = [];
    await new Promise((resolve, reject) => {
      let headersChecked = false;
      sseReq.on('response', (res) => {
        try {
          expect(res.statusCode).toBe(200);
          expect(res.headers['content-type']).toContain('text/event-stream');
          expect(res.headers['cache-control']).toBe('no-cache, no-transform');
          expect(res.headers['x-accel-buffering']).toBe('no');
          headersChecked = true;
        } catch (err) {
          reject(err);
          return;
        }

        let buf = '';
        res.on('data', (chunk) => {
          buf += chunk.toString('utf8');
          if (buf.includes('event: connected') && events.length === 0) {
            events.push('connected');
            // Concurrent REST call succeeds while SSE stream stays open
            fetch(`${proxyBase}/api/v1/rooms/${room.code}/players`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
              body: JSON.stringify({ name: 'StreamPlayer' }),
            })
              .then((r) => expect(r.status).toBe(201))
              .catch(reject);
          }
          if (buf.includes('event: update')) {
            events.push('update');
            sseReq.destroy();
            resolve();
          }
        });
        res.on('error', () => {
          if (headersChecked) resolve();
        });
      });
      sseReq.on('error', (err) => {
        if (!headersChecked) reject(err);
      });
      sseReq.end();
    });

    expect(events).toEqual(['connected', 'update']);
  });
});
