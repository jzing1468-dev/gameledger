/**
 * Formatting helpers and plain-text group chat summary generator.
 */

export const CURRENCY_SYMBOLS = {
  USD: '$',
  CAD: 'CA$',
  CNY: '¥',
  EUR: '€',
  GBP: '£',
  JPY: '¥',
  HKD: 'HK$',
  AUD: 'A$',
  SGD: 'S$',
  TWD: 'NT$',
};

export function getCurrencySymbol(currency = 'USD') {
  return CURRENCY_SYMBOLS[currency] || `${currency} `;
}

export function formatCents(cents, currency = 'USD', { signed = false } = {}) {
  const sym = getCurrencySymbol(currency);
  const abs = Math.abs(cents);
  const dollars = (abs / 100).toFixed(2);
  if (cents < 0) return `-${sym}${dollars}`;
  if (signed && cents > 0) return `+${sym}${dollars}`;
  return `${sym}${dollars}`;
}

export function formatUnitsToCash(units, unitsPerCurrency = 1, currency = 'USD', { signed = false } = {}) {
  const cents = Math.round(((units || 0) * 100) / (unitsPerCurrency || 1));
  return formatCents(cents, currency, { signed });
}

export function formatUnits(units, { signed = false } = {}) {
  const n = Math.trunc(units || 0);
  const formatted = Math.abs(n).toLocaleString('en-US');
  if (n < 0) return `-${formatted}`;
  if (signed && n > 0) return `+${formatted}`;
  return formatted;
}

/**
 * Format a clean plain-text settlement recap for group chats (WeChat / iMessage / WhatsApp).
 */
export function formatSettlementForChat({
  roomName,
  gameType = 'POKER',
  ledgerMode = 'STACK',
  roundsCount = 0,
  date = new Date().toISOString().slice(0, 10),
  currency = 'USD',
  unitsPerCurrency = 1,
  balances = [],
  transfers = [],
}) {
  const lines = [];
  lines.push(`🎲 ${roomName} (${gameType})`);
  lines.push(`📅 ${date}${ledgerMode === 'SCORE' && roundsCount > 0 ? ` · ${roundsCount} rounds` : ''}`);
  if (unitsPerCurrency !== 1) {
    lines.push(`💱 ${unitsPerCurrency} pts = ${getCurrencySymbol(currency)}1.00`);
  }
  lines.push('');
  lines.push('Net P&L:');

  const sorted = [...balances].sort((a, b) => b.balanceCents - a.balanceCents);
  for (const b of sorted) {
    const cashStr = formatCents(b.balanceCents, currency, { signed: true });
    const unitPart = unitsPerCurrency !== 1 ? ` (${formatUnits(b.netUnits, { signed: true })} pts)` : '';
    lines.push(`  • ${b.name}: ${cashStr}${unitPart}`);
  }

  lines.push('');
  if (transfers.length === 0) {
    lines.push('✅ Everyone is even — no transfers needed.');
  } else {
    lines.push('Transfers:');
    for (const tr of transfers) {
      const handle = tr.toPaymentHandle ? ` (${tr.toPaymentHandle})` : '';
      lines.push(`  → ${tr.fromName} pays ${tr.toName}${handle} ${formatCents(tr.amountCents, currency)}`);
    }
  }

  return lines.join('\n');
}
