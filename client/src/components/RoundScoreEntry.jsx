import { useState, useMemo, useEffect } from 'react';
import { ArrowRightIcon, CheckIcon } from './Icons';
import { formatUnits, formatUnitsToCash } from '@gameledger/core';
import { useI18n } from '../i18n';

export default function RoundScoreEntry({ players, ratio, currency, roundNumber, onSubmit }) {
  const { t } = useI18n();
  const [tab, setTab] = useState('all_pay'); // 'all_pay' (1 Winner) | 'one_on_one' | 'custom'
  const [winnerId, setWinnerId] = useState(players[0]?.id || '');
  const [loserId, setLoserId] = useState(players[1]?.id || '');
  const [sameForAll, setSameForAll] = useState('');
  const [loserDrafts, setLoserDrafts] = useState({}); // { [playerId]: string } positive amounts paid to winner
  const [pts, setPts] = useState(''); // for 1-on-1 tab
  const [customDrafts, setCustomDrafts] = useState({});
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (players.length > 0 && !players.some((p) => p.id === winnerId)) {
      setWinnerId(players[0].id);
    }
    if (players.length > 1 && (!players.some((p) => p.id === loserId) || loserId === winnerId)) {
      const other = players.find((p) => p.id !== (winnerId || players[0]?.id));
      if (other) setLoserId(other.id);
    }
  }, [players, winnerId, loserId]);

  const parsedPts = Math.trunc(Number(pts));
  const validPts = Number.isFinite(parsedPts) && parsedPts > 0;

  const otherPlayers = useMemo(
    () => players.filter((p) => p.id !== winnerId),
    [players, winnerId]
  );

  const handleSameForAllChange = (val) => {
    setSameForAll(val);
    const next = {};
    for (const p of otherPlayers) {
      next[p.id] = val;
    }
    setLoserDrafts(next);
  };

  const handleSelectWinner = (newWinnerId) => {
    setWinnerId(newWinnerId);
    if (sameForAll !== '') {
      const next = {};
      for (const p of players) {
        if (p.id !== newWinnerId) next[p.id] = sameForAll;
      }
      setLoserDrafts(next);
    }
  };

  const oneWinnerCalc = useMemo(() => {
    if (!winnerId || otherPlayers.length === 0) return { scores: [], totalWin: 0 };
    const payments = [];
    let totalWin = 0;
    for (const p of otherPlayers) {
      const raw = loserDrafts[p.id];
      if (raw === undefined || raw === '') continue;
      const n = Math.trunc(Number(raw));
      if (!Number.isFinite(n) || n < 0) return { scores: [], totalWin: 0, invalid: true };
      if (n > 0) {
        payments.push({ player_id: p.id, amount_units: -n });
        totalWin += n;
      }
    }
    if (totalWin <= 0 || payments.length === 0) return { scores: [], totalWin: 0 };
    return {
      scores: [{ player_id: winnerId, amount_units: totalWin }, ...payments],
      totalWin,
      invalid: false,
    };
  }, [winnerId, otherPlayers, loserDrafts]);

  const customCalc = useMemo(() => {
    const filled = [];
    const blanks = [];
    for (const p of players) {
      const raw = customDrafts[p.id];
      if (raw === undefined || raw === '' || raw === '-') {
        blanks.push(p);
      } else {
        const n = Math.trunc(Number(raw));
        if (Number.isFinite(n)) filled.push({ player: p, amount: n });
        else blanks.push(p);
      }
    }
    const filledSum = filled.reduce((acc, f) => acc + f.amount, 0);
    let autoFillPlayerId = null;
    let autoFillAmount = 0;
    if (blanks.length === 1 && filled.length >= 1 && filledSum !== 0) {
      autoFillPlayerId = blanks[0].id;
      autoFillAmount = -filledSum;
    }

    const scores = players
      .map((p) => {
        if (p.id === autoFillPlayerId) return { player_id: p.id, amount_units: autoFillAmount };
        const found = filled.find((f) => f.player.id === p.id);
        return { player_id: p.id, amount_units: found ? found.amount : 0 };
      })
      .filter((s) => s.amount_units !== 0);

    const sum = scores.reduce((acc, s) => acc + s.amount_units, 0);
    return { scores, sum, autoFillPlayerId, autoFillAmount, isValid: scores.length >= 2 && sum === 0 };
  }, [players, customDrafts]);

  const resolvedScores = useMemo(() => {
    if (tab === 'all_pay') {
      return oneWinnerCalc.invalid ? [] : oneWinnerCalc.scores;
    }
    if (tab === 'one_on_one') {
      if (!validPts || !winnerId || !loserId || winnerId === loserId) return [];
      return [
        { player_id: winnerId, amount_units: parsedPts },
        { player_id: loserId, amount_units: -parsedPts },
      ];
    }
    return customCalc.isValid ? customCalc.scores : [];
  }, [tab, oneWinnerCalc, validPts, parsedPts, winnerId, loserId, customCalc]);

  const canSave = resolvedScores.length >= 2 && !submitting;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!canSave) return;
    setSubmitting(true);
    try {
      await onSubmit({ scores: resolvedScores, note: note.trim() });
      setSameForAll('');
      setLoserDrafts({});
      setPts('');
      setCustomDrafts({});
      setNote('');
    } finally {
      setSubmitting(false);
    }
  };

  const toggleSign = (playerId) => {
    setCustomDrafts((prev) => {
      const cur = prev[playerId] ?? '';
      if (cur === '' || cur === '0') return { ...prev, [playerId]: '-' };
      if (cur.startsWith('-')) return { ...prev, [playerId]: cur.slice(1) };
      return { ...prev, [playerId]: `-${cur}` };
    });
  };

  const winnerPlayer = players.find((p) => p.id === winnerId);
  const loserPlayer = players.find((p) => p.id === loserId);

  const tabHint =
    tab === 'all_pay'
      ? t('round.allPayHint')
      : tab === 'one_on_one'
      ? t('round.oneOnOneHint')
      : t('round.customHint');

  return (
    <div className="card">
      <div style={{ marginBottom: 8 }}>
        <div style={{ fontSize: '0.95rem', fontWeight: 650, marginBottom: 8 }}>
          {t('room.logRound', { n: roundNumber })}
        </div>
        <div className="row-gap" style={{ gap: 6 }}>
          <button
            type="button"
            className={`btn btn-pill ${tab === 'all_pay' ? 'btn-primary' : 'btn-secondary'}`}
            style={{ padding: '5px 11px', fontSize: '0.8rem' }}
            onClick={() => setTab('all_pay')}
          >
            {t('round.allPay')}
          </button>
          <button
            type="button"
            className={`btn btn-pill ${tab === 'one_on_one' ? 'btn-primary' : 'btn-secondary'}`}
            style={{ padding: '5px 11px', fontSize: '0.8rem' }}
            onClick={() => setTab('one_on_one')}
          >
            {t('round.oneOnOne')}
          </button>
          <button
            type="button"
            className={`btn btn-pill ${tab === 'custom' ? 'btn-primary' : 'btn-secondary'}`}
            style={{ padding: '5px 11px', fontSize: '0.8rem' }}
            onClick={() => setTab('custom')}
          >
            {t('round.custom')}
          </button>
        </div>
      </div>
      <p className="muted" style={{ fontSize: '0.8rem', marginBottom: 12 }}>
        {tabHint}
      </p>

      <form onSubmit={handleSubmit}>
        {tab === 'all_pay' && (
          <div>
            <div className="form-group" style={{ marginBottom: 10 }}>
              <label className="form-label">1. Pick Winner (+)</label>
              <div className="row-gap">
                {players.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={`btn btn-pill ${winnerId === p.id ? 'btn-primary' : 'btn-secondary'}`}
                    onClick={() => handleSelectWinner(p.id)}
                  >
                    <span className="member-dot" style={{ background: p.color }} />
                    {p.name}
                  </button>
                ))}
              </div>
            </div>

            <div className="form-group" style={{ marginBottom: 10 }}>
              <div className="row-between" style={{ marginBottom: 6 }}>
                <label className="form-label" style={{ margin: 0 }} htmlFor="round-allpay-pts">
                  2. How Much Each Player Pays (−)
                </label>
                {oneWinnerCalc.totalWin > 0 && winnerPlayer && (
                  <span style={{ fontSize: '0.82rem', fontWeight: 650 }}>
                    {winnerPlayer.name}{' '}
                    <span className="pos mono">+{formatUnits(oneWinnerCalc.totalWin)}</span>
                    {ratio !== 1 && (
                      <span className="muted mono">
                        {' '}
                        ({formatUnitsToCash(oneWinnerCalc.totalWin, ratio, currency, { signed: true })})
                      </span>
                    )}
                  </span>
                )}
              </div>

              {/* Optional 1-box quick-fill for equal payments */}
              <div className="row-gap" style={{ marginBottom: 8, alignItems: 'center' }}>
                <input
                  id="round-allpay-pts"
                  className="form-input mono"
                  type="number"
                  min="0"
                  step="1"
                  style={{ width: 145, padding: '7px 10px' }}
                  placeholder="Same for all…"
                  value={sameForAll}
                  onChange={(e) => handleSameForAllChange(e.target.value)}
                />
                <span className="muted" style={{ fontSize: '0.78rem' }}>
                  Optional: fill all at once, or enter different amounts below
                </span>
              </div>

              {/* Per-loser editable inputs (positive amounts paid to winner) */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(175px, 1fr))', gap: 8 }}>
                {otherPlayers.map((p) => (
                  <div
                    key={p.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      background: 'var(--surface2)',
                      padding: '6px 9px',
                      borderRadius: 'var(--radius-sm)',
                    }}
                  >
                    <span className="member-dot" style={{ background: p.color, flexShrink: 0 }} />
                    <span
                      style={{
                        flex: 1,
                        fontSize: '0.86rem',
                        fontWeight: 600,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {p.name}
                    </span>
                    <span className="muted mono" style={{ fontSize: '0.8rem' }}>−</span>
                    <input
                      className="form-input mono"
                      type="number"
                      min="0"
                      step="1"
                      aria-label={`Amount ${p.name} pays`}
                      style={{ width: 76, padding: '5px 7px', textAlign: 'right' }}
                      placeholder="0"
                      value={loserDrafts[p.id] ?? ''}
                      onChange={(e) => {
                        setSameForAll('');
                        setLoserDrafts((prev) => ({ ...prev, [p.id]: e.target.value }));
                      }}
                    />
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {tab === 'one_on_one' && (
          <div>
            <div className="form-group" style={{ marginBottom: 10 }}>
              <label className="form-label">1. Winner (+)</label>
              <div className="row-gap">
                {players.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={`btn btn-pill ${winnerId === p.id ? 'btn-primary' : 'btn-secondary'}`}
                    onClick={() => {
                      setWinnerId(p.id);
                      if (loserId === p.id) {
                        const other = players.find((x) => x.id !== p.id);
                        if (other) setLoserId(other.id);
                      }
                    }}
                  >
                    <span className="member-dot" style={{ background: p.color }} />
                    {p.name}
                  </button>
                ))}
              </div>
            </div>
            <div className="form-group" style={{ marginBottom: 10 }}>
              <label className="form-label">2. Paid By (−)</label>
              <div className="row-gap">
                {players
                  .filter((p) => p.id !== winnerId)
                  .map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className={`btn btn-pill ${loserId === p.id ? 'btn-danger' : 'btn-secondary'}`}
                      onClick={() => setLoserId(p.id)}
                    >
                      <span className="member-dot" style={{ background: p.color }} />
                      {p.name}
                    </button>
                  ))}
              </div>
            </div>
            <div className="form-group" style={{ marginBottom: 10 }}>
              <label className="form-label" htmlFor="round-1v1-pts">
                3. Points Transferred
              </label>
              <div className="row-gap" style={{ alignItems: 'center' }}>
                <input
                  id="round-1v1-pts"
                  className="form-input mono"
                  type="number"
                  min="1"
                  step="1"
                  style={{ width: 140, padding: '8px 10px' }}
                  placeholder="e.g. 20"
                  value={pts}
                  onChange={(e) => setPts(e.target.value)}
                />
                {validPts && winnerPlayer && loserPlayer && (
                  <span className="muted inline-icon" style={{ fontSize: '0.84rem' }}>
                    <strong>{loserPlayer.name}</strong>
                    <ArrowRightIcon size={13} />
                    <strong>{winnerPlayer.name}</strong>
                    <span className="mono">{formatUnits(parsedPts)}</span> (
                    {formatUnitsToCash(parsedPts, ratio, currency)})
                  </span>
                )}
              </div>
            </div>
          </div>
        )}

        {tab === 'custom' && (
          <div style={{ marginBottom: 10 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: 8 }}>
              {players.map((p) => {
                const rawVal = customDrafts[p.id] ?? '';
                const isNeg = rawVal.startsWith('-');
                const isAuto = customCalc.autoFillPlayerId === p.id;
                return (
                  <div
                    key={p.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      background: 'var(--surface2)',
                      padding: '6px 8px',
                      borderRadius: 'var(--radius-sm)',
                    }}
                  >
                    <span className="member-dot" style={{ background: p.color, flexShrink: 0 }} />
                    <span
                      style={{
                        flex: 1,
                        fontSize: '0.86rem',
                        fontWeight: 600,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {p.name}
                    </span>
                    <button
                      type="button"
                      className="btn btn-secondary btn-pill"
                      style={{
                        padding: '3px 8px',
                        fontSize: '0.78rem',
                        fontWeight: 700,
                        color: isNeg ? 'var(--red)' : 'var(--green)',
                      }}
                      onClick={() => toggleSign(p.id)}
                      title="Switch between positive (+) and negative (−)"
                    >
                      {isNeg ? '−' : '+'}
                    </button>
                    <input
                      className="form-input mono"
                      type="number"
                      step="1"
                      aria-label={`Score for ${p.name}`}
                      style={{ width: 78, padding: '5px 7px', textAlign: 'right' }}
                      placeholder={
                        isAuto
                          ? `Auto ${customCalc.autoFillAmount > 0 ? '+' : ''}${customCalc.autoFillAmount}`
                          : '0'
                      }
                      value={rawVal}
                      onChange={(e) => setCustomDrafts((prev) => ({ ...prev, [p.id]: e.target.value }))}
                    />
                  </div>
                );
              })}
            </div>
            <div className="row-between" style={{ marginTop: 8, fontSize: '0.82rem' }}>
              <span className="muted">Tip: tap +/− to flip sign.</span>
              {customCalc.scores.length > 0 && (
                <span className={customCalc.sum === 0 ? 'pos mono inline-icon' : 'neg mono'} style={{ fontWeight: 650 }}>
                  {customCalc.sum === 0
                    ? <><CheckIcon size={13} /><span>Balanced (Sum = 0)</span></>
                    : `Off by ${customCalc.sum > 0 ? `+${customCalc.sum}` : customCalc.sum}`}
                </span>
              )}
            </div>
          </div>
        )}

        <div className="row-gap" style={{ alignItems: 'center' }}>
          <input
            className="form-input"
            style={{ flex: '1 1 160px', padding: '8px 10px' }}
            placeholder="Note (optional, e.g. East 2 / Zimo)"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={120}
          />
          <button type="submit" className="btn btn-primary btn-inline" disabled={!canSave}>
            {submitting ? (
              'Saving…'
            ) : (
              <>
                <CheckIcon size={15} /> {t('round.save')}
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  );
}
