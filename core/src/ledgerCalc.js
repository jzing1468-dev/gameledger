/**
 * Pure tabletop game accounting & minimum-transfer settlement engine.
 * All monetary settlement calculations operate strictly in integer cents.
 */

export const ENTRY_TYPES = ['BUY_IN', 'REBUY', 'CASH_OUT', 'SCORE', 'ADJUSTMENT'];
export const ENTRY_STATUSES = ['PENDING', 'APPROVED', 'REJECTED'];
export const ROOM_STATUSES = ['OPEN', 'SETTLING', 'CLOSED'];
export const GAME_TYPES = ['POKER', 'MAHJONG', 'CUSTOM'];
export const LEDGER_MODES = ['STACK', 'SCORE'];

/**
 * Compute per-player and room-wide ledger summaries from players and entries.
 * Only APPROVED entries affect balances and discrepancy.
 */
export function computePlayerSummaries(players = [], entries = []) {
  const byPlayer = new Map();
  for (const p of players) {
    byPlayer.set(p.id, {
      playerId: p.id,
      name: p.name,
      color: p.color || '#0075de',
      paymentHandle: p.payment_handle ?? p.paymentHandle ?? '',
      buyInUnits: 0,
      cashOutUnits: 0,
      scoreUnits: 0,
      adjustmentUnits: 0,
      netUnits: 0,
      hasCashOut: false,
      hasScore: false,
      pendingCount: 0,
      pendingBuyInUnits: 0,
    });
  }

  let totalBuyInUnits = 0;
  let totalCashOutUnits = 0;
  let totalScoreUnits = 0;
  let totalAdjustmentUnits = 0;
  let pendingEntriesCount = 0;

  for (const e of entries) {
    const playerId = e.player_id ?? e.playerId;
    const amount = Number(e.amount_units ?? e.amountUnits ?? 0);
    const status = e.status;
    const type = e.type;
    const summary = byPlayer.get(playerId);
    if (!summary) continue;

    if (status === 'PENDING') {
      pendingEntriesCount += 1;
      summary.pendingCount += 1;
      if (type === 'BUY_IN' || type === 'REBUY') {
        summary.pendingBuyInUnits += amount;
      }
      continue;
    }

    if (status !== 'APPROVED') continue;

    if (type === 'BUY_IN' || type === 'REBUY') {
      summary.buyInUnits += amount;
      totalBuyInUnits += amount;
    } else if (type === 'CASH_OUT') {
      summary.cashOutUnits += amount;
      summary.hasCashOut = true;
      totalCashOutUnits += amount;
    } else if (type === 'SCORE') {
      summary.scoreUnits += amount;
      summary.hasScore = true;
      totalScoreUnits += amount;
    } else if (type === 'ADJUSTMENT') {
      summary.adjustmentUnits += amount;
      totalAdjustmentUnits += amount;
    }
  }

  const summaries = [];
  for (const s of byPlayer.values()) {
    s.netUnits = s.cashOutUnits - s.buyInUnits + s.scoreUnits + s.adjustmentUnits;
    summaries.push(s);
  }

  // discrepancy = Sum(CASH_OUT) - Sum(BUY_IN + REBUY) + Sum(SCORE) + Sum(ADJUSTMENT) = Sum(netUnits)
  // > 0 means cash-outs exceed buy-ins (bank shortage); < 0 means buy-ins exceed cash-outs (bank overage).
  const discrepancyUnits = totalCashOutUnits - totalBuyInUnits + totalScoreUnits + totalAdjustmentUnits;

  return {
    summaries,
    totalBuyInUnits,
    totalCashOutUnits,
    totalScoreUnits,
    totalAdjustmentUnits,
    discrepancyUnits,
    pendingEntriesCount,
    isBalanced: discrepancyUnits === 0,
  };
}

/**
 * Group approved SCORE entries by round_id into ordered rounds (R1..RN).
 */
export function groupScoreRounds(entries = []) {
  const byRound = new Map();
  let fallbackIdx = 0;

  for (const e of entries) {
    if (e.type !== 'SCORE' || e.status !== 'APPROVED') continue;
    const roundId = e.round_id ?? e.roundId ?? `single-${++fallbackIdx}`;
    const roundNo = e.round_no ?? e.roundNo ?? null;
    if (!byRound.has(roundId)) {
      byRound.set(roundId, {
        roundId,
        roundNo,
        note: e.note || '',
        createdAt: e.created_at ?? e.createdAt ?? '',
        createdBy: e.created_by_name ?? e.created_by_username ?? '',
        scores: [],
      });
    }
    const r = byRound.get(roundId);
    if (!r.note && e.note) r.note = e.note;
    r.scores.push({
      entryId: e.id,
      playerId: e.player_id ?? e.playerId,
      playerName: e.player_name ?? e.playerName ?? '',
      playerColor: e.player_color ?? e.playerColor ?? '#0075de',
      amountUnits: Math.trunc(Number(e.amount_units ?? e.amountUnits ?? 0)),
    });
  }

  const rounds = [...byRound.values()].sort((a, b) => {
    if (a.roundNo != null && b.roundNo != null && a.roundNo !== b.roundNo) {
      return a.roundNo - b.roundNo;
    }
    return String(a.createdAt).localeCompare(String(b.createdAt));
  });

  return rounds.map((r, idx) => ({
    ...r,
    roundNo: r.roundNo ?? idx + 1,
  }));
}

/**
 * Convert net unit balances to integer cents using largest-remainder allocation
 * so Sum(balanceCents) === 0 strictly whenever Sum(netUnits) === 0.
 *
 * @param {Array<{playerId: string, name: string, netUnits: number, paymentHandle?: string}>} summaries
 * @param {number} unitsPerCurrency - How many units equal 1.00 currency unit (default 1)
 * @returns {Array<{playerId: string, name: string, paymentHandle: string, netUnits: number, balanceCents: number}>}
 */
export function convertUnitsToCentsBalances(summaries, unitsPerCurrency = 1) {
  const ratio = Number(unitsPerCurrency);
  if (!Number.isFinite(ratio) || ratio <= 0) {
    throw new Error('unitsPerCurrency must be a positive finite number');
  }

  const totalNetUnits = summaries.reduce((acc, s) => acc + Math.trunc(s.netUnits || 0), 0);

  const items = summaries.map((s) => {
    const netUnits = Math.trunc(s.netUnits || 0);
    const exactCents = (netUnits * 100) / ratio;
    const baseCents = Math.floor(exactCents);
    const remainder = exactCents - baseCents;
    return {
      playerId: s.playerId,
      name: s.name,
      paymentHandle: s.paymentHandle || '',
      netUnits,
      exactCents,
      balanceCents: baseCents,
      remainder,
    };
  });

  // Target sum in integer cents (strictly 0 when totalNetUnits === 0)
  const targetTotalCents = totalNetUnits === 0 ? 0 : Math.round((totalNetUnits * 100) / ratio);
  const currentTotalCents = items.reduce((acc, i) => acc + i.balanceCents, 0);
  const diff = targetTotalCents - currentTotalCents;

  if (diff > 0) {
    // Give +1 cent to players with largest positive fractional remainders (skipping exact-zero balances)
    const eligible = items
      .filter((i) => i.netUnits !== 0)
      .sort((a, b) => {
        if (Math.abs(b.remainder - a.remainder) > 1e-12) return b.remainder - a.remainder;
        return String(a.playerId).localeCompare(String(b.playerId));
      });
    for (let k = 0; k < diff && k < eligible.length; k++) {
      eligible[k].balanceCents += 1;
    }
  } else if (diff < 0) {
    const eligible = items
      .filter((i) => i.netUnits !== 0)
      .sort((a, b) => {
        if (Math.abs(a.remainder - b.remainder) > 1e-12) return a.remainder - b.remainder;
        return String(a.playerId).localeCompare(String(b.playerId));
      });
    for (let k = 0; k < Math.abs(diff) && k < eligible.length; k++) {
      eligible[k].balanceCents -= 1;
    }
  }

  return items.map(({ playerId, name, paymentHandle, netUnits, balanceCents }) => ({
    playerId,
    name,
    paymentHandle,
    netUnits,
    balanceCents,
  }));
}

/**
 * Pure greedy minimum-transfer settlement algorithm.
 * Matches largest debtor to largest creditor in integer cents.
 *
 * @param {Array<{playerId: string, name: string, balanceCents: number, paymentHandle?: string}>} balances
 * @returns {Array<{fromPlayerId: string, fromName: string, toPlayerId: string, toName: string, toPaymentHandle: string, amountCents: number}>}
 */
export function calculateSettlements(balances = []) {
  let sum = 0;
  const debtors = [];
  const creditors = [];

  for (const b of balances) {
    const cents = b.balanceCents;
    if (!Number.isInteger(cents)) {
      throw new Error(`Balance for ${b.name || b.playerId} must be an integer number of cents`);
    }
    sum += cents;
    if (cents < 0) {
      debtors.push({
        playerId: b.playerId,
        name: b.name,
        remaining: -cents,
      });
    } else if (cents > 0) {
      creditors.push({
        playerId: b.playerId,
        name: b.name,
        paymentHandle: b.paymentHandle || '',
        remaining: cents,
      });
    }
  }

  if (sum !== 0) {
    throw new Error(`Balances must sum to zero (got ${sum} cents discrepancy)`);
  }

  const transfers = [];

  while (debtors.length > 0 && creditors.length > 0) {
    // Always match largest debtor with largest creditor (deterministic tie-break)
    debtors.sort((a, b) => b.remaining - a.remaining || String(a.playerId).localeCompare(String(b.playerId)));
    creditors.sort((a, b) => b.remaining - a.remaining || String(a.playerId).localeCompare(String(b.playerId)));

    const debtor = debtors[0];
    const creditor = creditors[0];
    const amountCents = Math.min(debtor.remaining, creditor.remaining);

    if (amountCents > 0) {
      transfers.push({
        fromPlayerId: debtor.playerId,
        fromName: debtor.name,
        toPlayerId: creditor.playerId,
        toName: creditor.name,
        toPaymentHandle: creditor.paymentHandle || '',
        amountCents,
      });
    }

    debtor.remaining -= amountCents;
    creditor.remaining -= amountCents;

    if (debtor.remaining === 0) debtors.shift();
    if (creditor.remaining === 0) creditors.shift();
  }

  return transfers;
}

/**
 * Even Split discrepancy resolution:
 * Divides `-discrepancyUnits` across all active players (or all players if none active).
 * Sum of returned `amountUnits` strictly equals `-discrepancyUnits`.
 */
export function computeEvenSplitAdjustments(summaries, discrepancyUnits) {
  const disc = Math.trunc(discrepancyUnits || 0);
  if (disc === 0) return [];

  const active = summaries.filter((s) => s.buyInUnits > 0 || s.cashOutUnits > 0 || s.adjustmentUnits !== 0);
  const targets = active.length > 0 ? active : summaries;
  if (targets.length === 0) return [];

  const totalAdjustment = -disc;
  const n = targets.length;
  const base = Math.trunc(totalAdjustment / n);
  const remainder = totalAdjustment - base * n;
  const step = remainder >= 0 ? 1 : -1;
  const remCount = Math.abs(remainder);

  // Deterministic ordering by netUnits descending, then playerId
  const ordered = [...targets].sort(
    (a, b) => b.netUnits - a.netUnits || String(a.playerId).localeCompare(String(b.playerId))
  );

  return ordered
    .map((p, idx) => ({
      playerId: p.playerId,
      name: p.name,
      amountUnits: base + (idx < remCount ? step : 0),
      note: 'Discrepancy resolution (Even Split)',
    }))
    .filter((adj) => adj.amountUnits !== 0);
}

/**
 * Proportional to Winners discrepancy resolution:
 * Distributes `-discrepancyUnits` proportionally among net-positive players
 * using largest-remainder integer rounding so sum strictly equals `-discrepancyUnits`.
 */
export function computeProportionalWinnerAdjustments(summaries, discrepancyUnits) {
  const disc = Math.trunc(discrepancyUnits || 0);
  if (disc === 0) return [];

  const winners = summaries.filter((s) => s.netUnits > 0);
  if (winners.length === 0) {
    throw new Error('No net-positive players available for proportional winner resolution');
  }

  const totalAdjustment = -disc;
  const totalWinnerNet = winners.reduce((acc, w) => acc + w.netUnits, 0);

  const items = winners.map((w) => {
    const exact = (totalAdjustment * w.netUnits) / totalWinnerNet;
    const base = Math.floor(exact);
    const remainder = exact - base;
    return {
      playerId: w.playerId,
      name: w.name,
      amountUnits: base,
      remainder,
    };
  });

  const currentSum = items.reduce((acc, i) => acc + i.amountUnits, 0);
  const diff = totalAdjustment - currentSum;

  items.sort((a, b) => {
    if (Math.abs(b.remainder - a.remainder) > 1e-12) return b.remainder - a.remainder;
    return String(a.playerId).localeCompare(String(b.playerId));
  });

  for (let k = 0; k < diff && k < items.length; k++) {
    items[k].amountUnits += 1;
  }

  return items
    .filter((i) => i.amountUnits !== 0)
    .map((i) => ({
      playerId: i.playerId,
      name: i.name,
      amountUnits: i.amountUnits,
      note: 'Discrepancy resolution (Proportional to Winners)',
    }));
}
