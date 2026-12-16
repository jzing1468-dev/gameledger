import { describe, it, expect } from 'vitest';
import {
  computePlayerSummaries,
  groupScoreRounds,
  convertUnitsToCentsBalances,
  calculateSettlements,
  computeEvenSplitAdjustments,
  computeProportionalWinnerAdjustments,
} from '../src/ledgerCalc.js';
import { formatSettlementForChat } from '../src/formatters.js';

describe('calculateSettlements', () => {
  it('computes minimum transfers for a standard multi-player poker session', () => {
    const balances = [
      { playerId: 'p1', name: 'Alice', balanceCents: 4500, paymentHandle: '@alice' },
      { playerId: 'p2', name: 'Bob', balanceCents: 1500, paymentHandle: '@bob' },
      { playerId: 'p3', name: 'Charlie', balanceCents: -2500 },
      { playerId: 'p4', name: 'Dave', balanceCents: -3500 },
    ];

    const transfers = calculateSettlements(balances);

    // Total transferred equals total credits (6000) and total debits (6000)
    const totalTransferred = transfers.reduce((sum, t) => sum + t.amountCents, 0);
    expect(totalTransferred).toBe(6000);
    expect(transfers.length).toBeLessThanOrEqual(3);

    // Verify net flow matches every player's exact balance
    const net = new Map(balances.map((b) => [b.playerId, 0]));
    for (const t of transfers) {
      net.set(t.fromPlayerId, net.get(t.fromPlayerId) - t.amountCents);
      net.set(t.toPlayerId, net.get(t.toPlayerId) + t.amountCents);
    }
    for (const b of balances) {
      expect(net.get(b.playerId)).toBe(b.balanceCents);
    }
  });

  it('handles 4-player mahjong session with point conversion (100 pts = $1.00)', () => {
    const players = [
      { id: 'a', name: 'East', payment_handle: 'east@zelle' },
      { id: 'b', name: 'South' },
      { id: 'c', name: 'West' },
      { id: 'd', name: 'North' },
    ];
    const entries = [
      { player_id: 'a', type: 'BUY_IN', amount_units: 25000, status: 'APPROVED' },
      { player_id: 'b', type: 'BUY_IN', amount_units: 25000, status: 'APPROVED' },
      { player_id: 'c', type: 'BUY_IN', amount_units: 25000, status: 'APPROVED' },
      { player_id: 'd', type: 'BUY_IN', amount_units: 25000, status: 'APPROVED' },
      { player_id: 'a', type: 'CASH_OUT', amount_units: 38200, status: 'APPROVED' },
      { player_id: 'b', type: 'CASH_OUT', amount_units: 26800, status: 'APPROVED' },
      { player_id: 'c', type: 'CASH_OUT', amount_units: 20000, status: 'APPROVED' },
      { player_id: 'd', type: 'CASH_OUT', amount_units: 15000, status: 'APPROVED' },
    ];

    const summary = computePlayerSummaries(players, entries);
    expect(summary.discrepancyUnits).toBe(0);
    expect(summary.isBalanced).toBe(true);

    const balances = convertUnitsToCentsBalances(summary.summaries, 100);
    expect(balances.find((x) => x.playerId === 'a').balanceCents).toBe(13200);
    expect(balances.find((x) => x.playerId === 'b').balanceCents).toBe(1800);
    expect(balances.find((x) => x.playerId === 'c').balanceCents).toBe(-5000);
    expect(balances.find((x) => x.playerId === 'd').balanceCents).toBe(-10000);

    const transfers = calculateSettlements(balances);
    expect(transfers).toEqual([
      {
        fromPlayerId: 'd',
        fromName: 'North',
        toPlayerId: 'a',
        toName: 'East',
        toPaymentHandle: 'east@zelle',
        amountCents: 10000,
      },
      {
        fromPlayerId: 'c',
        fromName: 'West',
        toPlayerId: 'a',
        toName: 'East',
        toPaymentHandle: 'east@zelle',
        amountCents: 3200,
      },
      {
        fromPlayerId: 'c',
        fromName: 'West',
        toPlayerId: 'b',
        toName: 'South',
        toPaymentHandle: '',
        amountCents: 1800,
      },
    ]);
  });

  it('strictly preserves zero-sum under sub-cent fractional rounding (e.g. 3 units = $1.00)', () => {
    const summaries = [
      { playerId: 'p1', name: 'Alice', netUnits: 2 },
      { playerId: 'p2', name: 'Bob', netUnits: -1 },
      { playerId: 'p3', name: 'Charlie', netUnits: -1 },
      { playerId: 'p4', name: 'EvenPlayer', netUnits: 0 },
    ];

    const balances = convertUnitsToCentsBalances(summaries, 3);
    const total = balances.reduce((acc, b) => acc + b.balanceCents, 0);
    expect(total).toBe(0);
    expect(balances.find((b) => b.playerId === 'p4').balanceCents).toBe(0);

    // Every player is within 1 cent of their exact value
    expect(balances.find((b) => b.playerId === 'p1').balanceCents).toBe(67);
    const transfers = calculateSettlements(balances);
    const totalCredits = balances.filter((b) => b.balanceCents > 0).reduce((s, b) => s + b.balanceCents, 0);
    const totalDebits = balances.filter((b) => b.balanceCents < 0).reduce((s, b) => s - b.balanceCents, 0);
    expect(totalCredits).toBe(totalDebits);
    expect(transfers.reduce((s, t) => s + t.amountCents, 0)).toBe(totalCredits);
  });

  it('strictly preserves zero-sum for ugly prime ratios (7 units = $1.00 across 5 players)', () => {
    const summaries = [
      { playerId: 'p1', name: 'A', netUnits: 10 },
      { playerId: 'p2', name: 'B', netUnits: 3 },
      { playerId: 'p3', name: 'C', netUnits: -4 },
      { playerId: 'p4', name: 'D', netUnits: -4 },
      { playerId: 'p5', name: 'E', netUnits: -5 },
    ];

    const balances = convertUnitsToCentsBalances(summaries, 7);
    expect(balances.reduce((s, b) => s + b.balanceCents, 0)).toBe(0);

    const transfers = calculateSettlements(balances);
    const totalTransferred = transfers.reduce((s, t) => s + t.amountCents, 0);
    const totalPositive = balances.filter((b) => b.balanceCents > 0).reduce((s, b) => s + b.balanceCents, 0);
    expect(totalTransferred).toBe(totalPositive);
  });

  it('throws on non-zero-sum balances or non-integer cents', () => {
    expect(() =>
      calculateSettlements([
        { playerId: 'p1', name: 'Alice', balanceCents: 100 },
        { playerId: 'p2', name: 'Bob', balanceCents: -50 },
      ])
    ).toThrow(/sum to zero/i);

    expect(() =>
      calculateSettlements([
        { playerId: 'p1', name: 'Alice', balanceCents: 10.5 },
        { playerId: 'p2', name: 'Bob', balanceCents: -10.5 },
      ])
    ).toThrow(/integer/i);
  });
});

describe('discrepancy detection and resolution helpers', () => {
  const players = [
    { id: 'p1', name: 'Alice' },
    { id: 'p2', name: 'Bob' },
    { id: 'p3', name: 'Charlie' },
  ];

  it('ignores PENDING and REJECTED entries when computing discrepancy', () => {
    const entries = [
      { player_id: 'p1', type: 'BUY_IN', amount_units: 100, status: 'APPROVED' },
      { player_id: 'p2', type: 'BUY_IN', amount_units: 100, status: 'APPROVED' },
      { player_id: 'p2', type: 'REBUY', amount_units: 50, status: 'PENDING' },
      { player_id: 'p3', type: 'BUY_IN', amount_units: 100, status: 'REJECTED' },
      { player_id: 'p1', type: 'CASH_OUT', amount_units: 140, status: 'APPROVED' },
      { player_id: 'p2', type: 'CASH_OUT', amount_units: 60, status: 'APPROVED' },
    ];
    const res = computePlayerSummaries(players, entries);
    expect(res.pendingEntriesCount).toBe(1);
    expect(res.discrepancyUnits).toBe(0);
    expect(res.isBalanced).toBe(true);
  });

  it('resolves discrepancy via Even Split to exact zero sum', () => {
    const entries = [
      { player_id: 'p1', type: 'BUY_IN', amount_units: 100, status: 'APPROVED' },
      { player_id: 'p2', type: 'BUY_IN', amount_units: 100, status: 'APPROVED' },
      { player_id: 'p3', type: 'BUY_IN', amount_units: 100, status: 'APPROVED' },
      // Total buy-in = 300, total cash-out = 310 -> discrepancy = +10 (bank shortage)
      { player_id: 'p1', type: 'CASH_OUT', amount_units: 180, status: 'APPROVED' },
      { player_id: 'p2', type: 'CASH_OUT', amount_units: 110, status: 'APPROVED' },
      { player_id: 'p3', type: 'CASH_OUT', amount_units: 20, status: 'APPROVED' },
    ];
    const before = computePlayerSummaries(players, entries);
    expect(before.discrepancyUnits).toBe(10);

    const adjustments = computeEvenSplitAdjustments(before.summaries, before.discrepancyUnits);
    expect(adjustments.reduce((s, a) => s + a.amountUnits, 0)).toBe(-10);

    const afterEntries = [
      ...entries,
      ...adjustments.map((a) => ({
        player_id: a.playerId,
        type: 'ADJUSTMENT',
        amount_units: a.amountUnits,
        status: 'APPROVED',
      })),
    ];
    const after = computePlayerSummaries(players, afterEntries);
    expect(after.discrepancyUnits).toBe(0);
    expect(after.isBalanced).toBe(true);
  });

  it('resolves discrepancy via Proportional to Winners to exact zero sum', () => {
    const entries = [
      { player_id: 'p1', type: 'BUY_IN', amount_units: 100, status: 'APPROVED' },
      { player_id: 'p2', type: 'BUY_IN', amount_units: 100, status: 'APPROVED' },
      { player_id: 'p3', type: 'BUY_IN', amount_units: 100, status: 'APPROVED' },
      // Alice +80, Bob +20, Charlie -90 -> discrepancy = +10
      { player_id: 'p1', type: 'CASH_OUT', amount_units: 180, status: 'APPROVED' },
      { player_id: 'p2', type: 'CASH_OUT', amount_units: 120, status: 'APPROVED' },
      { player_id: 'p3', type: 'CASH_OUT', amount_units: 10, status: 'APPROVED' },
    ];
    const before = computePlayerSummaries(players, entries);
    expect(before.discrepancyUnits).toBe(10);

    const adjustments = computeProportionalWinnerAdjustments(before.summaries, before.discrepancyUnits);
    expect(adjustments).toEqual([
      { playerId: 'p1', name: 'Alice', amountUnits: -8, note: 'Discrepancy resolution (Proportional to Winners)' },
      { playerId: 'p2', name: 'Bob', amountUnits: -2, note: 'Discrepancy resolution (Proportional to Winners)' },
    ]);

    const afterEntries = [
      ...entries,
      ...adjustments.map((a) => ({
        player_id: a.playerId,
        type: 'ADJUSTMENT',
        amount_units: a.amountUnits,
        status: 'APPROVED',
      })),
    ];
    const after = computePlayerSummaries(players, afterEntries);
    expect(after.discrepancyUnits).toBe(0);
    expect(after.isBalanced).toBe(true);
  });

  it('formats a clean plain-text settlement summary for group chat', () => {
    const text = formatSettlementForChat({
      roomName: 'Friday Holdem',
      gameType: 'POKER',
      date: '2026-12-12',
      currency: 'USD',
      unitsPerCurrency: 100,
      balances: [
        { playerId: 'p1', name: 'Alice', netUnits: 2500, balanceCents: 2500 },
        { playerId: 'p2', name: 'Bob', netUnits: -2500, balanceCents: -2500 },
      ],
      transfers: [
        {
          fromPlayerId: 'p2',
          fromName: 'Bob',
          toPlayerId: 'p1',
          toName: 'Alice',
          toPaymentHandle: '@alice',
          amountCents: 2500,
        },
      ],
    });

    expect(text).toContain('Friday Holdem (POKER)');
    expect(text).toContain('Alice: +$25.00 (+2,500 pts)');
    expect(text).toContain('Bob pays Alice (@alice) $25.00');
  });

  it('computes round-by-round SCORE summaries and groups rounds in order', () => {
    const players = [
      { id: 'p1', name: 'Alice', payment_handle: '@alice' },
      { id: 'p2', name: 'Bob' },
      { id: 'p3', name: 'Carol' },
      { id: 'p4', name: 'Dave' },
    ];
    const entries = [
      { id: 'e1', player_id: 'p1', player_name: 'Alice', type: 'SCORE', amount_units: 30, status: 'APPROVED', round_id: 'r1', round_no: 1, note: 'Zimo', created_by_name: 'Bob' },
      { id: 'e2', player_id: 'p2', player_name: 'Bob', type: 'SCORE', amount_units: -10, status: 'APPROVED', round_id: 'r1', round_no: 1, note: 'Zimo', created_by_name: 'Bob' },
      { id: 'e3', player_id: 'p3', player_name: 'Carol', type: 'SCORE', amount_units: -10, status: 'APPROVED', round_id: 'r1', round_no: 1, note: 'Zimo', created_by_name: 'Bob' },
      { id: 'e4', player_id: 'p4', player_name: 'Dave', type: 'SCORE', amount_units: -10, status: 'APPROVED', round_id: 'r1', round_no: 1, note: 'Zimo', created_by_name: 'Bob' },
      { id: 'e5', player_id: 'p2', player_name: 'Bob', type: 'SCORE', amount_units: 20, status: 'APPROVED', round_id: 'r2', round_no: 2, note: 'Dianpao', created_by_name: 'Alice' },
      { id: 'e6', player_id: 'p4', player_name: 'Dave', type: 'SCORE', amount_units: -20, status: 'APPROVED', round_id: 'r2', round_no: 2, note: 'Dianpao', created_by_name: 'Alice' },
    ];

    const computed = computePlayerSummaries(players, entries);
    expect(computed.isBalanced).toBe(true);
    expect(computed.totalScoreUnits).toBe(0);
    expect(computed.summaries.map((s) => [s.name, s.netUnits])).toEqual([
      ['Alice', 30],
      ['Bob', 10],
      ['Carol', -10],
      ['Dave', -30],
    ]);

    const rounds = groupScoreRounds(entries);
    expect(rounds).toHaveLength(2);
    expect(rounds[0].roundNo).toBe(1);
    expect(rounds[0].createdBy).toBe('Bob');
    expect(rounds[0].scores).toHaveLength(4);
    expect(rounds[1].roundNo).toBe(2);
    expect(rounds[1].scores).toHaveLength(2);

    const balances = convertUnitsToCentsBalances(computed.summaries, 1);
    const transfers = calculateSettlements(balances);
    expect(transfers).toEqual([
      { fromPlayerId: 'p4', fromName: 'Dave', toPlayerId: 'p1', toName: 'Alice', toPaymentHandle: '@alice', amountCents: 3000 },
      { fromPlayerId: 'p3', fromName: 'Carol', toPlayerId: 'p2', toName: 'Bob', toPaymentHandle: '', amountCents: 1000 },
    ]);
  });
});
