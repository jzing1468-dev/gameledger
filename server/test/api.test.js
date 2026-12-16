import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { SignJWT } from 'jose';
import { createDatabase } from '../db.js';
import { createApp } from '../index.js';

const TEST_SECRET = 'test-auth-secret-gameledger';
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

describe('GameLedger API integration', () => {
  let db;
  let server;
  let baseUrl;
  let adminCookie;
  let groupAdminCookie;
  let regularUserCookie;

  beforeAll(async () => {
    db = await createDatabase(':memory:');
    const app = createApp({ db });
    await new Promise((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const { port } = server.address();
        baseUrl = `http://127.0.0.1:${port}/api/v1`;
        resolve();
      });
    });
    adminCookie = await makeSessionCookie('john', 'admin');
    groupAdminCookie = await makeSessionCookie('host2', 'group_admin');
    regularUserCookie = await makeSessionCookie('guest', 'user');
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  });

  it('enforces admin/group_admin auth for room creation and supports full game lifecycle', async () => {
    // 1. Unauthenticated / non-admin cannot create room
    const unauthRes = await fetch(`${baseUrl}/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Unauthorized' }),
    });
    expect(unauthRes.status).toBe(401);

    const guestRes = await fetch(`${baseUrl}/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: regularUserCookie },
      body: JSON.stringify({ name: 'Guest Room' }),
    });
    expect(guestRes.status).toBe(403);

    // 2. group_admin creates a Poker room (100 chips = $1.00, default buy-in 2000 chips)
    const createRes = await fetch(`${baseUrl}/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: groupAdminCookie },
      body: JSON.stringify({
        name: 'Friday Holdem',
        game_type: 'POKER',
        currency: 'USD',
        units_per_currency: 100,
        default_buy_in_units: 2000,
      }),
    });
    expect(createRes.status).toBe(201);
    const room = await createRes.json();
    expect(room.code).toHaveLength(6);
    expect(room.invite_token).toBeTruthy();

    // 3. Anonymous player without invite cookie cannot read room
    const blockedGet = await fetch(`${baseUrl}/rooms/${room.code}`);
    expect(blockedGet.status).toBe(401);

    // 4. Player checks & redeems invite link -> receives signed access cookie
    const statusRes = await fetch(`${baseUrl}/invite/${room.invite_token}/status`);
    expect(statusRes.status).toBe(200);
    const redeemRes = await fetch(`${baseUrl}/invite/${room.invite_token}/redeem`, { method: 'POST' });
    expect(redeemRes.status).toBe(200);
    const setCookie = redeemRes.headers.get('set-cookie');
    expect(setCookie).toContain('gameledger_access=');
    const playerAccessCookie = setCookie.split(';')[0];

    // 5. Host adds Alice; Player joins as Bob via access cookie
    const aliceRes = await fetch(`${baseUrl}/rooms/${room.code}/players`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: groupAdminCookie },
      body: JSON.stringify({ name: 'Alice', payment_handle: '@alice' }),
    });
    expect(aliceRes.status).toBe(201);
    const alice = await aliceRes.json();

    const bobRes = await fetch(`${baseUrl}/rooms/${room.code}/players`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: playerAccessCookie },
      body: JSON.stringify({ name: 'Bob' }),
    });
    expect(bobRes.status).toBe(201);
    const bob = await bobRes.json();

    // 6. Host logs direct buy-in for Alice (auto-approved)
    const aliceBuyIn = await fetch(`${baseUrl}/rooms/${room.code}/entries`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: groupAdminCookie },
      body: JSON.stringify({ player_id: alice.id, type: 'BUY_IN', amount_units: 2000 }),
    });
    expect(aliceBuyIn.status).toBe(201);
    expect((await aliceBuyIn.json()).status).toBe('APPROVED');

    // 7. High-trust: Bob records his own buy-in while OPEN (auto-approved & attributed)
    const bobReqRes = await fetch(`${baseUrl}/rooms/${room.code}/entries`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: playerAccessCookie, 'X-Player-Id': bob.id },
      body: JSON.stringify({ player_id: bob.id, type: 'BUY_IN', amount_units: 2000 }),
    });
    expect(bobReqRes.status).toBe(201);
    const bobEntry = await bobReqRes.json();
    expect(bobEntry.status).toBe('APPROVED');
    expect(bobEntry.created_by_name).toBe('Bob');

    // 8. Cash-outs work directly while OPEN (no SETTLING gate needed), with a 100-chip discrepancy
    await fetch(`${baseUrl}/rooms/${room.code}/entries`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: groupAdminCookie },
      body: JSON.stringify({ player_id: alice.id, type: 'CASH_OUT', amount_units: 3100 }),
    });
    const bobCashOut = await fetch(`${baseUrl}/rooms/${room.code}/entries`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: playerAccessCookie, 'X-Player-Id': bob.id },
      body: JSON.stringify({ player_id: bob.id, type: 'CASH_OUT', amount_units: 1000 }),
    });
    expect(bobCashOut.status).toBe(201);

    // 11. Closing settlement is blocked while discrepancy !== 0
    const blockedClose = await fetch(`${baseUrl}/rooms/${room.code}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: groupAdminCookie },
      body: JSON.stringify({ status: 'CLOSED' }),
    });
    expect(blockedClose.status).toBe(409);

    // 12. Resolve discrepancy proportionally to winners (Alice -100)
    const reconcileRes = await fetch(`${baseUrl}/rooms/${room.code}/reconcile`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: groupAdminCookie },
      body: JSON.stringify({ mode: 'PROPORTIONAL_WINNERS' }),
    });
    expect(reconcileRes.status).toBe(200);
    const reconciled = await reconcileRes.json();
    expect(reconciled.totals.discrepancyUnits).toBe(0);
    expect(reconciled.transfers).toEqual([
      {
        fromPlayerId: bob.id,
        fromName: 'Bob',
        toPlayerId: alice.id,
        toName: 'Alice',
        toPaymentHandle: '@alice',
        amountCents: 1000,
      },
    ]);

    // 13. Now host can close the room cleanly
    const closeRes = await fetch(`${baseUrl}/rooms/${room.code}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: groupAdminCookie },
      body: JSON.stringify({ status: 'CLOSED' }),
    });
    expect(closeRes.status).toBe(200);
    expect((await closeRes.json()).room.status).toBe('CLOSED');

    // 14. Master admin can see the room in /admin/rooms
    const adminList = await fetch(`${baseUrl}/admin/rooms`, {
      headers: { Cookie: adminCookie },
    });
    expect(adminList.status).toBe(200);
    const rooms = await adminList.json();
    expect(rooms.some((r) => r.code === room.code)).toBe(true);
  });

  it('supports Mahjong SCORE mode with high-trust round submission, validation, and undo', async () => {
    // 1. Creating a MAHJONG room defaults to SCORE mode with 0 buy-in
    const createRes = await fetch(`${baseUrl}/rooms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: groupAdminCookie },
      body: JSON.stringify({
        name: 'Saturday Mahjong',
        game_type: 'MAHJONG',
        currency: 'USD',
        units_per_currency: 1,
      }),
    });
    expect(createRes.status).toBe(201);
    const room = await createRes.json();
    expect(room.ledger_mode).toBe('SCORE');
    expect(room.default_buy_in_units).toBe(0);

    // 2. Redeem invite for a non-host player
    const redeemRes = await fetch(`${baseUrl}/invite/${room.invite_token}/redeem`, { method: 'POST' });
    const playerAccessCookie = redeemRes.headers.get('set-cookie').split(';')[0];

    // 3. Seat 4 players (mix of host and non-host)
    const addPlayer = async (name, cookie) => {
      const r = await fetch(`${baseUrl}/rooms/${room.code}/players`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ name }),
      });
      expect(r.status).toBe(201);
      return r.json();
    };
    const alice = await addPlayer('Alice', groupAdminCookie);
    const bob = await addPlayer('Bob', playerAccessCookie);
    const carol = await addPlayer('Carol', playerAccessCookie);
    const dave = await addPlayer('Dave', playerAccessCookie);

    // 4. Non-zero-sum round is rejected
    const badRound = await fetch(`${baseUrl}/rooms/${room.code}/rounds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: playerAccessCookie, 'X-Player-Id': bob.id },
      body: JSON.stringify({
        scores: [
          { player_id: alice.id, amount_units: 30 },
          { player_id: bob.id, amount_units: -10 },
        ],
      }),
    });
    expect(badRound.status).toBe(400);

    // 5. High-trust: non-host Bob logs Round 1 (all pay Alice 10 pts)
    const r1Res = await fetch(`${baseUrl}/rooms/${room.code}/rounds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: playerAccessCookie, 'X-Player-Id': bob.id },
      body: JSON.stringify({
        note: 'East 1 Zimo',
        scores: [
          { player_id: alice.id, amount_units: 30 },
          { player_id: bob.id, amount_units: -10 },
          { player_id: carol.id, amount_units: -10 },
          { player_id: dave.id, amount_units: -10 },
        ],
      }),
    });
    expect(r1Res.status).toBe(201);
    const afterR1 = await r1Res.json();
    expect(afterR1.rounds).toHaveLength(1);
    expect(afterR1.rounds[0].createdBy).toBe('Bob');
    expect(afterR1.totals.isBalanced).toBe(true);
    expect(afterR1.transfers).toHaveLength(3);

    // 6. Log Round 2 (1-on-1: Bob wins 20 from Dave)
    const r2Res = await fetch(`${baseUrl}/rooms/${room.code}/rounds`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: playerAccessCookie, 'X-Player-Id': carol.id },
      body: JSON.stringify({
        note: 'East 2',
        scores: [
          { player_id: bob.id, amount_units: 20 },
          { player_id: dave.id, amount_units: -20 },
        ],
      }),
    });
    expect(r2Res.status).toBe(201);
    const afterR2 = await r2Res.json();
    expect(afterR2.rounds).toHaveLength(2);
    expect(afterR2.transfers).toEqual([
      { fromPlayerId: dave.id, fromName: 'Dave', toPlayerId: alice.id, toName: 'Alice', toPaymentHandle: '', amountCents: 3000 },
      { fromPlayerId: carol.id, fromName: 'Carol', toPlayerId: bob.id, toName: 'Bob', toPaymentHandle: '', amountCents: 1000 },
    ]);

    // 7. Non-host can undo Round 2 cleanly (recorded in audit log)
    const delRes = await fetch(`${baseUrl}/rooms/${room.code}/rounds/${afterR2.rounds[1].roundId}`, {
      method: 'DELETE',
      headers: { Cookie: playerAccessCookie, 'X-Player-Id': carol.id },
    });
    expect(delRes.status).toBe(200);
    const afterDel = await delRes.json();
    expect(afterDel.rounds).toHaveLength(1);
    expect(afterDel.auditLog[0].action).toBe('ROUND_DELETED');
    expect(afterDel.auditLog[0].actor_name).toBe('Carol');
  });
});
