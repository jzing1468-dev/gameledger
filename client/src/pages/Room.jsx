import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { QrCode, Plus, Copy, ChevronDown, ChevronUp, CheckCircle2 } from 'lucide-react';
import { formatCents, formatUnits, formatUnitsToCash, formatSettlementForChat } from '@gameledger/core';
import {
  api,
  API_BASE,
  saveRecentRoom,
  getSelectedPlayer,
  setSelectedPlayer,
  clearSelectedPlayer,
} from '../api';
import { useI18n } from '../i18n';
import IdentityPicker from '../components/IdentityPicker';
import QrShareModal from '../components/QrShareModal';
import ConfirmDialog from '../components/ConfirmDialog';
import RoundScoreEntry from '../components/RoundScoreEntry';
import { AlertTriangleIcon, CheckIcon, CloseIcon } from '../components/Icons';

export default function Room() {
  const { code } = useParams();
  const navigate = useNavigate();
  const { t, applyDefaultLang } = useI18n();

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [sseConnected, setSseConnected] = useState(false);

  const [selectedPlayer, setSelectedPlayerState] = useState(() => getSelectedPlayer(code));
  const [showIdentityPicker, setShowIdentityPicker] = useState(false);
  const [showQr, setShowQr] = useState(false);

  // One-step inline "Seat & Buy In" bar for Host/Co-Host
  const [quickName, setQuickName] = useState('');
  const [quickBuyIn, setQuickBuyIn] = useState('');
  const [quickAdding, setQuickAdding] = useState(false);

  // Custom entry modal (only when clicking ± on a player row or custom player request)
  const [customEntry, setCustomEntry] = useState(null);
  const [submittingEntry, setSubmittingEntry] = useState(false);

  // Inline cash-out drafts per player (always editable by host, no settlement gate needed)
  const [cashOutDrafts, setCashOutDrafts] = useState({});

  // Manual reconciliation modal
  const [showManualAdj, setShowManualAdj] = useState(false);
  const [adjPlayerId, setAdjPlayerId] = useState('');
  const [adjAmount, setAdjAmount] = useState('');
  const [adjNote, setAdjNote] = useState('');

  // UI state
  const [showAudit, setShowAudit] = useState(false);
  const [auditLog, setAuditLog] = useState([]);
  const [copiedChat, setCopiedChat] = useState(false);
  const [confirmState, setConfirmState] = useState(null);
  const [actionError, setActionError] = useState('');

  const refreshSeqRef = useRef({ room: 0, audit: 0 });
  const roomInFlightRef = useRef(false);
  const pendingRoomRefreshRef = useRef(false);
  const sseRefreshTimerRef = useRef(null);
  const showAuditRef = useRef(false);
  const fetchRoomRef = useRef(null);
  const prevCodeRef = useRef(code);

  const fetchAudit = useCallback(async () => {
    const seq = ++refreshSeqRef.current.audit;
    try {
      const rows = await api.getAuditLog(code, 50);
      if (seq !== refreshSeqRef.current.audit) return;
      setAuditLog(Array.isArray(rows) ? rows : []);
    } catch {
      // Keep previous audit entries on transient errors
    }
  }, [code]);

  const fetchRoom = useCallback(async () => {
    if (roomInFlightRef.current) {
      pendingRoomRefreshRef.current = true;
      return;
    }
    roomInFlightRef.current = true;
    const seq = ++refreshSeqRef.current.room;
    try {
      const payload = await api.getRoom(code, { includeAudit: false });
      if (seq !== refreshSeqRef.current.room) return;
      setData(payload);
      saveRecentRoom(payload.room);
      if (payload.room?.default_lang) applyDefaultLang(payload.room.default_lang);
      setQuickBuyIn((prev) => (prev === '' ? String(payload.room.default_buy_in_units || 100) : prev));
      setError('');
    } catch (err) {
      if (seq !== refreshSeqRef.current.room) return;
      setError(err.message || 'Unable to load room');
    } finally {
      if (seq === refreshSeqRef.current.room) {
        roomInFlightRef.current = false;
        setLoading(false);
        if (pendingRoomRefreshRef.current) {
          pendingRoomRefreshRef.current = false;
          fetchRoomRef.current?.();
        }
      }
    }
  }, [code]);

  useEffect(() => {
    fetchRoomRef.current = fetchRoom;
  }, [fetchRoom]);

  const applyRoomPayload = useCallback(
    (updated) => {
      refreshSeqRef.current.room += 1;
      roomInFlightRef.current = false;
      pendingRoomRefreshRef.current = false;
      if (sseRefreshTimerRef.current) {
        clearTimeout(sseRefreshTimerRef.current);
        sseRefreshTimerRef.current = null;
      }
      setData(updated);
      if (showAuditRef.current) fetchAudit();
    },
    [fetchAudit]
  );

  const refreshAfterMutation = useCallback(async () => {
    await fetchRoom();
    if (showAuditRef.current) await fetchAudit();
  }, [fetchRoom, fetchAudit]);

  useEffect(() => {
    const seq = refreshSeqRef.current;
    if (prevCodeRef.current !== code) {
      prevCodeRef.current = code;
      showAuditRef.current = false;
      setShowAudit(false);
      setAuditLog([]);
    }
    return () => {
      seq.room += 1;
      seq.audit += 1;
      roomInFlightRef.current = false;
      pendingRoomRefreshRef.current = false;
      if (sseRefreshTimerRef.current) {
        clearTimeout(sseRefreshTimerRef.current);
        sseRefreshTimerRef.current = null;
      }
    };
  }, [code]);

  useEffect(() => {
    fetchRoom();
  }, [fetchRoom]);

  // Live Sync: SSE with 150ms event coalescing and automatic 3-second polling fallback
  useEffect(() => {
    let pollTimer = null;
    let es = null;

    const startPolling = () => {
      if (!pollTimer) pollTimer = setInterval(fetchRoom, 3000);
    };
    const stopPolling = () => {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    try {
      es = new EventSource(`${API_BASE}/rooms/${code}/events`, { withCredentials: true });
      es.addEventListener('connected', () => {
        setSseConnected(true);
        stopPolling();
      });
      es.addEventListener('update', () => {
        if (sseRefreshTimerRef.current) clearTimeout(sseRefreshTimerRef.current);
        sseRefreshTimerRef.current = setTimeout(() => {
          sseRefreshTimerRef.current = null;
          fetchRoom();
          if (showAuditRef.current) fetchAudit();
        }, 150);
      });
      es.onerror = () => {
        setSseConnected(false);
        startPolling();
      };
    } catch {
      startPolling();
    }

    return () => {
      if (sseRefreshTimerRef.current) {
        clearTimeout(sseRefreshTimerRef.current);
        sseRefreshTimerRef.current = null;
      }
      if (es) es.close();
      stopPolling();
    };
  }, [code, fetchRoom, fetchAudit]);

  useEffect(() => {
    if (!data) return;
    if (selectedPlayer) {
      const exists = data.players.find((p) => p.id === selectedPlayer.id);
      if (!exists) {
        clearSelectedPlayer(code);
        setSelectedPlayerState(null);
      }
    } else if (!data.canManage) {
      setShowIdentityPicker(true);
    }
  }, [data, selectedPlayer, code]);

  const pendingEntries = useMemo(
    () => (data?.entries || []).filter((e) => e.status === 'PENDING'),
    [data]
  );

  const hasAnyCashOut = useMemo(
    () => (data?.summaries || []).some((s) => s.hasCashOut),
    [data]
  );

  const handleSelectPlayer = (player) => {
    setSelectedPlayer(code, player);
    setSelectedPlayerState(player);
    setShowIdentityPicker(false);
  };

  const handleJoinAsNew = async (name, paymentHandle) => {
    const player = await api.addPlayer(code, { name, payment_handle: paymentHandle });
    await refreshAfterMutation();
    return player;
  };

  // One-step: seat player + initial buy-in in a single submit
  const handleQuickSeatAndBuyIn = async (e) => {
    e.preventDefault();
    if (!quickName.trim() || quickAdding) return;
    setQuickAdding(true);
    setActionError('');
    try {
      const units = Math.trunc(Number(quickBuyIn) || 0);
      await api.addPlayer(code, {
        name: quickName.trim(),
        initial_buy_in_units: units > 0 ? units : 0,
      });
      setQuickName('');
      await refreshAfterMutation();
    } catch (err) {
      setActionError(err.message || 'Failed to add player');
    } finally {
      setQuickAdding(false);
    }
  };

  // One-tap standard buy-in/rebuy for a player (instant for host, PENDING request for player)
  const handleQuickRebuy = async (playerId, isFirstBuyIn = false) => {
    setActionError('');
    try {
      await api.addEntry(code, {
        player_id: playerId,
        type: isFirstBuyIn ? 'BUY_IN' : 'REBUY',
        amount_units: data.room.default_buy_in_units || 100,
      });
      await refreshAfterMutation();
    } catch (err) {
      setActionError(err.message || 'Failed to record buy-in');
    }
  };

  const submitCustomEntry = async (e) => {
    e.preventDefault();
    if (!customEntry || submittingEntry) return;
    setSubmittingEntry(true);
    setActionError('');
    try {
      await api.addEntry(code, {
        player_id: customEntry.playerId,
        type: customEntry.type,
        amount_units: Math.trunc(Number(customEntry.amount)),
        note: customEntry.note,
      });
      setCustomEntry(null);
      await refreshAfterMutation();
    } catch (err) {
      setActionError(err.message || 'Failed to save entry');
    } finally {
      setSubmittingEntry(false);
    }
  };

  const saveCashOut = async (playerId, rawValue) => {
    const val = rawValue !== undefined ? rawValue : cashOutDrafts[playerId];
    if (val === undefined || val === '') return;
    const parsed = Math.trunc(Number(val));
    if (!Number.isFinite(parsed) || parsed < 0) return;
    setActionError('');
    try {
      await api.addEntry(code, {
        player_id: playerId,
        type: 'CASH_OUT',
        amount_units: parsed,
        replace: true,
      });
      setCashOutDrafts((prev) => {
        const next = { ...prev };
        delete next[playerId];
        return next;
      });
      await refreshAfterMutation();
    } catch (err) {
      setActionError(err.message || 'Failed to save cash-out');
    }
  };

  const handleApproveReject = async (entryId, status) => {
    setActionError('');
    try {
      await api.updateEntry(code, entryId, { status });
      await refreshAfterMutation();
    } catch (err) {
      setActionError(err.message || 'Action failed');
    }
  };

  const handleStatusChange = async (nextStatus) => {
    setActionError('');
    try {
      const updated = await api.setRoomStatus(code, nextStatus, { includeAudit: false });
      applyRoomPayload(updated);
    } catch (err) {
      setActionError(err.message || 'Failed to update status');
    }
  };

  const handleReconcile = async (mode, extra = {}) => {
    setActionError('');
    try {
      const updated = await api.reconcile(code, { mode, ...extra }, { includeAudit: false });
      applyRoomPayload(updated);
      setShowManualAdj(false);
      setAdjAmount('');
      setAdjNote('');
    } catch (err) {
      setActionError(err.message || 'Reconciliation failed');
    }
  };

  const handleAddRound = async ({ scores, note }) => {
    setActionError('');
    try {
      const updated = await api.addRound(code, { scores, note }, { includeAudit: false });
      applyRoomPayload(updated);
    } catch (err) {
      setActionError(err.message || 'Failed to save round');
      throw err;
    }
  };

  const handleDeleteRound = async (roundId) => {
    setActionError('');
    try {
      const updated = await api.deleteRound(code, roundId, { includeAudit: false });
      applyRoomPayload(updated);
    } catch (err) {
      setActionError(err.message || 'Failed to delete round');
    }
  };

  const copyChatSummary = async () => {
    const text = formatSettlementForChat({
      roomName: data.room.name,
      gameType: data.room.game_type,
      ledgerMode: data.room.ledger_mode || 'STACK',
      roundsCount: (data.rounds || []).length,
      currency: data.room.currency,
      unitsPerCurrency: data.room.units_per_currency,
      balances: data.balances,
      transfers: data.transfers,
    });
    try {
      await navigator.clipboard.writeText(text);
      setCopiedChat(true);
      setTimeout(() => setCopiedChat(false), 2000);
    } catch {
      window.prompt('Settlement Summary:', text);
    }
  };

  useEffect(() => {
    if (!customEntry && !showManualAdj) return;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        if (customEntry) setCustomEntry(null);
        else if (showManualAdj) setShowManualAdj(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [customEntry, showManualAdj]);

  if (loading) {
    return (
      <div className="loading">
        <div className="spinner" />
        <p>Loading game room...</p>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="card" style={{ textAlign: 'center', marginTop: 24 }}>
        <h2 style={{ marginBottom: 8 }}>Cannot Open Room</h2>
        <p className="muted" style={{ marginBottom: 16 }}>{error || 'Room not found'}</p>
        <button type="button" className="btn btn-secondary btn-inline" onClick={() => navigate('/')}>
          Back to Home
        </button>
      </div>
    );
  }

  const { room, players, entries, rounds = [], summaries, totals, balances, transfers, canManage } = data;
  const ratio = room.units_per_currency;
  const currency = room.currency;
  const defBuyIn = room.default_buy_in_units || 100;
  const isScoreMode = (room.ledger_mode || 'STACK') === 'SCORE';
  const isClosed = room.status === 'CLOSED';
  const canEditTable = !isClosed;
  const canAddPlayers = !isClosed && (canManage || !room.roster_locked);
  const showSettlement = isScoreMode
    ? rounds.length > 0 || isClosed
    : hasAnyCashOut || room.status === 'SETTLING' || isClosed;

  const latestRound = rounds.length > 0 ? rounds[rounds.length - 1] : null;
  const latestRoundMap = new Map();
  if (latestRound) {
    for (const s of latestRound.scores) latestRoundMap.set(s.playerId, s.amountUnits);
  }

  // For STACK mode: if exactly 1 active player is missing a cash-out, compute the exact remaining bank
  const missingCashOutIds = isScoreMode
    ? []
    : summaries.filter((s) => s.buyInUnits > 0 && !s.hasCashOut).map((s) => s.playerId);
  const remainingBankUnits = totals.totalBuyInUnits - totals.totalCashOutUnits - totals.totalAdjustmentUnits;

  return (
    <div>
      {/* Design B adaptive Room Header */}
      <div className="card shell-room-header">
        <div className="row-between">
          <div>
            <div className="row-gap">
              <h1 style={{ fontSize: '1.25rem', fontWeight: 700, letterSpacing: '-0.02em' }}>{room.name}</h1>
              <span className={`badge badge-${room.status.toLowerCase()}`}>{room.status}</span>
              <span className="badge" style={{ background: 'var(--surface3)', color: 'var(--text-dim)' }}>
                <span className={`live-dot${sseConnected ? '' : ' is-off'}`} />
                {sseConnected ? t('room.live') : t('room.polling')}
              </span>
            </div>
            <div className="muted" style={{ marginTop: 3 }}>
              <span className="mono">{room.code}</span> · {room.game_type} ·{' '}
              {isScoreMode ? t('home.modeScoreTitle') : t('home.modeStackTitle')} ·{' '}
              {ratio === 1
                ? `Direct Cash (1 = 1 ${currency})`
                : `${ratio} ${isScoreMode ? 'pts' : 'chips'} = 1 ${currency}`}
              {!isScoreMode && (
                <>
                  {' '}
                  · Default Buy-In: {formatUnits(defBuyIn)}
                  {ratio !== 1 ? ` (${formatUnitsToCash(defBuyIn, ratio, currency)})` : ` ${currency}`}
                </>
              )}
            </div>
          </div>

          <div className="shell-action-capsule">
            {selectedPlayer ? (
              <button type="button" className="shell-capsule-btn" onClick={() => setShowIdentityPicker(true)}>
                <span className="member-dot" style={{ background: selectedPlayer.color }} />
                <span>{selectedPlayer.name}</span>
              </button>
            ) : !canManage ? (
              <button type="button" className="shell-capsule-btn is-primary" onClick={() => setShowIdentityPicker(true)}>
                Join Table
              </button>
            ) : null}
            {canManage && (
              <button type="button" className="shell-capsule-btn is-primary" onClick={() => setShowQr(true)}>
                <QrCode size={14} />
                <span>{t('room.share')}</span>
              </button>
            )}
          </div>
        </div>
      </div>

      {actionError && <div className="error">{actionError}</div>}

      {/* Pending Approvals Queue */}
      {pendingEntries.length > 0 && (
        <div className="banner-warn">
          <div className="row-between" style={{ marginBottom: 8 }}>
            <div style={{ fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}>
              <AlertTriangleIcon size={16} />
              {t('room.pendingTitle')} ({pendingEntries.length})
            </div>
            {!canManage && <span className="muted">Waiting for host</span>}
          </div>
          {pendingEntries.map((e) => (
            <div
              key={e.id}
              className="row-between"
              style={{
                background: 'var(--surface)',
                padding: '9px 12px',
                borderRadius: 'var(--radius-sm)',
                marginBottom: 6,
              }}
            >
              <div>
                <span className="member-dot" style={{ background: e.player_color, marginRight: 8 }} />
                <strong>{e.player_name}</strong> +{formatUnits(e.amount_units)} (
                {formatUnitsToCash(e.amount_units, ratio, currency)})
                {e.note && <span className="muted"> — {e.note}</span>}
              </div>
              {canManage && (
                <div className="row-gap">
                  <button
                    type="button"
                    className="btn btn-success btn-pill"
                    onClick={() => handleApproveReject(e.id, 'APPROVED')}
                  >
                    <CheckIcon size={14} /> {t('room.approve')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger btn-pill"
                    onClick={() => handleApproveReject(e.id, 'REJECTED')}
                  >
                    <CloseIcon size={14} /> {t('room.reject')}
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Round-by-Round Quick Logger (SCORE mode: Mahjong / card & board games) */}
      {isScoreMode && canEditTable && (
        players.length >= 2 ? (
          <RoundScoreEntry
            players={players}
            ratio={ratio}
            currency={currency}
            roundNumber={rounds.length + 1}
            onSubmit={handleAddRound}
          />
        ) : (
          <div className="card" style={{ padding: '12px 16px', color: 'var(--text-dim)', fontSize: '0.88rem' }}>
            {t('room.scoreNeedPlayers')}
          </div>
        )
      )}

      {/* Main Live Ledger / Scoreboard Card */}
      <div className="card">
        <div className="card-title">
          {isScoreMode ? (
            <span>
              {t('room.scoreboardTitle')} ·{' '}
              <strong className="mono">{rounds.length}</strong> {rounds.length === 1 ? 'round' : 'rounds'}
            </span>
          ) : (
            <span>
              {t('room.summaryTitle')} · Pot{' '}
              <strong className="mono">{formatUnitsToCash(totals.totalBuyInUnits, ratio, currency)}</strong>
            </span>
          )}
          <span className="muted">{players.length} seated</span>
        </div>

        {/* 1-Step Seat Player (+ optional Buy-In in STACK mode) — open to everyone while OPEN */}
        {canAddPlayers && (
          <form
            onSubmit={handleQuickSeatAndBuyIn}
            style={{
              display: 'flex',
              gap: 8,
              flexWrap: 'wrap',
              marginBottom: 14,
              paddingBottom: 14,
              borderBottom: '1px solid var(--border)',
            }}
          >
            <input
              className="form-input"
              style={{ flex: '1 1 150px', padding: '8px 11px' }}
              placeholder="Player name…"
              value={quickName}
              onChange={(e) => setQuickName(e.target.value)}
              maxLength={30}
            />
            {!isScoreMode && (
              <input
                className="form-input mono"
                type="number"
                min="0"
                step="1"
                style={{ width: 120, padding: '8px 10px' }}
                placeholder="Initial buy-in"
                aria-label="Initial buy-in"
                value={quickBuyIn}
                onChange={(e) => setQuickBuyIn(e.target.value)}
                title="Initial buy-in amount (enter 0 to seat without buying in)"
              />
            )}
            <button
              type="submit"
              className="btn btn-primary btn-inline"
              disabled={quickAdding || !quickName.trim()}
            >
              <Plus size={15} /> {!isScoreMode && Number(quickBuyIn) > 0 ? t('room.seatAndBuyIn') : t('room.addPlayer')}
            </button>
          </form>
        )}

        {summaries.length === 0 ? (
          <p className="muted" style={{ textAlign: 'center', padding: '14px 0' }}>
            {canAddPlayers
              ? isScoreMode
                ? 'Add at least 2 players above to start logging rounds.'
                : 'Type a player name above and press Enter to seat & buy in.'
              : 'Waiting for players to join.'}
          </p>
        ) : isScoreMode ? (
          /* SCORE MODE TABLE (Mahjong / Round Points) */
          <div className="table-wrap">
            <table className="ledger-table">
              <thead>
                <tr>
                  <th>{t('room.player')}</th>
                  <th className="num">{t('room.lastRound')}</th>
                  {ratio !== 1 && <th className="num">{t('room.totalPts')}</th>}
                  <th className="num">{t('room.netPl')}</th>
                </tr>
              </thead>
              <tbody>
                {summaries.map((s) => {
                  const bal = balances.find((b) => b.playerId === s.playerId);
                  const lastDelta = latestRoundMap.get(s.playerId);
                  return (
                    <tr key={s.playerId}>
                      <td data-col="player">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span className="member-dot" style={{ background: s.color }} />
                          <div>
                            <div style={{ fontWeight: 600 }}>{s.name}</div>
                            {s.paymentHandle && <div className="muted">{s.paymentHandle}</div>}
                          </div>
                        </div>
                      </td>
                      <td className="num mono">
                        {lastDelta !== undefined ? (
                          <span className={lastDelta > 0 ? 'pos' : lastDelta < 0 ? 'neg' : 'muted'}>
                            {formatUnits(lastDelta, { signed: true })}
                          </span>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      {ratio !== 1 && (
                        <td className="num mono">
                          <span className={s.netUnits > 0 ? 'pos' : s.netUnits < 0 ? 'neg' : ''}>
                            {formatUnits(s.netUnits, { signed: true })}
                          </span>
                        </td>
                      )}
                      <td className="num">
                        <div className={s.netUnits > 0 ? 'pos' : s.netUnits < 0 ? 'neg' : ''}>
                          {bal
                            ? formatCents(bal.balanceCents, currency, { signed: true })
                            : formatUnitsToCash(s.netUnits, ratio, currency, { signed: true })}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          /* STACK MODE TABLE (Poker / Chips) */
          <div className="table-wrap">
            <table className="ledger-table stack-table">
              <thead>
                <tr>
                  <th>{t('room.player')}</th>
                  <th className="num">{t('room.buyIn')}</th>
                  <th className="num">{t('room.cashOut')}</th>
                  <th className="num">{t('room.netPl')}</th>
                </tr>
              </thead>
              <tbody>
                {summaries.map((s) => {
                  const bal = balances.find((b) => b.playerId === s.playerId);
                  const canEditCashOut = canEditTable;
                  const isDirty = cashOutDrafts[s.playerId] !== undefined;
                  const draftVal = isDirty
                    ? cashOutDrafts[s.playerId]
                    : s.hasCashOut
                    ? String(s.cashOutUnits)
                    : '';
                  const showAutoFill =
                    canEditCashOut &&
                    !s.hasCashOut &&
                    !isDirty &&
                    missingCashOutIds.length === 1 &&
                    missingCashOutIds[0] === s.playerId &&
                    remainingBankUnits >= 0;

                  return (
                    <tr key={s.playerId}>
                      <td data-col="player">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span className="member-dot" style={{ background: s.color }} />
                          <div>
                            <div style={{ fontWeight: 600 }}>
                              {s.name}
                              {s.pendingCount > 0 && (
                                <span className="badge badge-pending" style={{ marginLeft: 6 }}>
                                  +{formatUnits(s.pendingBuyInUnits)}
                                </span>
                              )}
                            </div>
                            {s.paymentHandle && <div className="muted">{s.paymentHandle}</div>}
                          </div>
                        </div>
                      </td>

                      {/* Buy-In + 1-Tap Rebuy (high-trust: available to anyone while OPEN) */}
                      <td className="num" data-col="buyin" data-label={t('room.buyIn')}>
                        <div className="row-gap" style={{ justifyContent: 'flex-end', gap: 6 }}>
                          <div>
                            <div>{formatUnitsToCash(s.buyInUnits, ratio, currency)}</div>
                            {ratio !== 1 && <div className="muted mono">{formatUnits(s.buyInUnits)}</div>}
                          </div>
                          {canEditTable && (
                            <div className="row-gap" style={{ gap: 6 }}>
                              <button
                                type="button"
                                className="btn btn-secondary btn-pill"
                                style={{ padding: '4px 9px', fontSize: '0.75rem' }}
                                title={`Quick +${defBuyIn} rebuy`}
                                onClick={() => handleQuickRebuy(s.playerId, s.buyInUnits === 0)}
                              >
                                +{formatUnits(defBuyIn)}
                              </button>
                              <button
                                type="button"
                                className="btn btn-secondary btn-pill"
                                style={{ padding: '4px 9px', fontSize: '0.75rem' }}
                                title="Add custom buy-in amount or adjustment"
                                onClick={() =>
                                  setCustomEntry({
                                    playerId: s.playerId,
                                    playerName: s.name,
                                    type: s.buyInUnits === 0 ? 'BUY_IN' : 'REBUY',
                                    amount: String(defBuyIn),
                                    note: '',
                                    isHost: true,
                                  })
                                }
                              >
                                {t('room.customAdd')}
                              </button>
                            </div>
                          )}
                        </div>
                      </td>

                      {/* Always-ready inline Cash-Out + 1-tap auto-fill for last player */}
                      <td className="num" data-col="cashout" data-label={t('room.cashOut')}>
                        {canEditCashOut ? (
                          <div className="row-gap" style={{ justifyContent: 'flex-end', gap: 5 }}>
                            {showAutoFill && (
                              <button
                                type="button"
                                className="btn btn-secondary btn-pill"
                                style={{ padding: '4px 8px', fontSize: '0.74rem' }}
                                onClick={() => saveCashOut(s.playerId, String(remainingBankUnits))}
                                title="Auto-fill remaining chips so the bank balances to 0"
                              >
                                {t('room.autoFill', { amount: formatUnits(remainingBankUnits) })}
                              </button>
                            )}
                            <input
                              className="form-input mono"
                              type="number"
                              min="0"
                              step="1"
                              placeholder="—"
                              style={{ width: 84, padding: '5px 8px', textAlign: 'right' }}
                              value={draftVal}
                              onChange={(e) =>
                                setCashOutDrafts((prev) => ({ ...prev, [s.playerId]: e.target.value }))
                              }
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  saveCashOut(s.playerId, e.currentTarget.value);
                                }
                              }}
                              onBlur={(e) => {
                                if (isDirty && e.currentTarget.value !== '') {
                                  saveCashOut(s.playerId, e.currentTarget.value);
                                }
                              }}
                            />
                            {isDirty && (
                              <button
                                type="button"
                                className="btn btn-primary btn-pill"
                                style={{ padding: '5px 8px' }}
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => saveCashOut(s.playerId)}
                                title="Save cash-out"
                              >
                                <CheckIcon size={13} />
                              </button>
                            )}
                          </div>
                        ) : (
                          <>
                            <div>{s.hasCashOut ? formatUnitsToCash(s.cashOutUnits, ratio, currency) : '—'}</div>
                            {s.hasCashOut && ratio !== 1 && (
                              <div className="muted mono">{formatUnits(s.cashOutUnits)}</div>
                            )}
                          </>
                        )}
                      </td>

                      {/* Net P&L */}
                      <td className="num" data-col="net">
                        <div className={s.netUnits > 0 ? 'pos' : s.netUnits < 0 ? 'neg' : ''}>
                          {s.hasCashOut || s.adjustmentUnits !== 0
                            ? bal
                              ? formatCents(bal.balanceCents, currency, { signed: true })
                              : formatUnitsToCash(s.netUnits, ratio, currency, { signed: true })
                            : '—'}
                        </div>
                        {ratio !== 1 && (s.hasCashOut || s.adjustmentUnits !== 0) && (
                          <div className="muted mono">{formatUnits(s.netUnits, { signed: true })}</div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {!hasAnyCashOut && !isClosed && (
              <p className="muted" style={{ fontSize: '0.8rem', marginTop: 10 }}>
                {t('room.cashOutHint')}
              </p>
            )}
          </div>
        )}
      </div>

      {/* Round History Card (SCORE mode) */}
      {isScoreMode && rounds.length > 0 && (
        <div className="card">
          <div className="card-title">
            <span>
              {t('room.roundHistory')} ({rounds.length})
            </span>
          </div>
          {[...rounds].reverse().map((r) => (
            <div
              key={r.roundId}
              className="row-between"
              style={{
                padding: '9px 0',
                borderBottom: '1px solid var(--border)',
                gap: 10,
                alignItems: 'flex-start',
              }}
            >
              <div style={{ flex: 1 }}>
                <div className="row-gap" style={{ gap: 8, marginBottom: 4 }}>
                  <span className="badge" style={{ background: 'var(--surface3)', color: 'var(--text)' }}>
                    R{r.roundNo}
                  </span>
                  {r.note && <span style={{ fontSize: '0.86rem', fontWeight: 500 }}>{r.note}</span>}
                  {r.createdBy && (
                    <span className="muted" style={{ fontSize: '0.78rem' }}>
                      by {r.createdBy}
                    </span>
                  )}
                </div>
                <div className="row-gap" style={{ gap: 10, fontSize: '0.86rem' }}>
                  {r.scores.map((sc) => (
                    <span key={sc.entryId} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <span className="member-dot" style={{ background: sc.playerColor }} />
                      <span>{sc.playerName}</span>
                      <span className={`mono ${sc.amountUnits > 0 ? 'pos' : 'neg'}`} style={{ fontWeight: 650 }}>
                        {formatUnits(sc.amountUnits, { signed: true })}
                      </span>
                    </span>
                  ))}
                </div>
              </div>
              {(canEditTable || canManage) && (
                <button
                  type="button"
                  className="btn btn-danger btn-pill"
                  onClick={() =>
                    setConfirmState({
                      title: `Delete Round #${r.roundNo}?`,
                      message: 'Remove all scores from this round? This will be recorded in the audit log.',
                      confirmLabel: t('room.delete'),
                      showTrash: true,
                      onConfirm: async () => {
                        await handleDeleteRound(r.roundId);
                        setConfirmState(null);
                      },
                    })
                  }
                >
                  {t('room.delete')}
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Automatic Settlement & Reconciliation Card (appears as soon as any cash-out is entered) */}
      {showSettlement && (
        <div className="card">
          <div className="card-title">
            <span>{t('room.settlementTitle')}</span>
            <div className="row-gap">
              {totals.isBalanced && (
                <button type="button" className="btn btn-primary btn-pill" onClick={copyChatSummary}>
                  {copiedChat ? <CheckIcon size={14} /> : <Copy size={14} />}
                  {copiedChat ? t('room.copied') : t('room.copyChat')}
                </button>
              )}
              {canManage && !isClosed && totals.isBalanced && totals.pendingEntriesCount === 0 && (
                <button
                  type="button"
                  className="btn btn-success btn-pill"
                  onClick={() =>
                    setConfirmState({
                      title: 'Finalize & Close Room?',
                      message: 'Lock the ledger and finalize all settlements.',
                      confirmLabel: 'Finalize & Close',
                      danger: false,
                      onConfirm: async () => {
                        await handleStatusChange('CLOSED');
                        setConfirmState(null);
                      },
                    })
                  }
                >
                  {t('room.finalizeClose')}
                </button>
              )}
              {canManage && isClosed && (
                <button
                  type="button"
                  className="btn btn-secondary btn-pill"
                  onClick={() => handleStatusChange('OPEN')}
                >
                  {t('room.reopenTable')}
                </button>
              )}
            </div>
          </div>

          {!totals.isBalanced ? (
            <div className="banner-warn" style={{ marginBottom: 0 }}>
              <div className="inline-icon" style={{ fontWeight: 700, marginBottom: 6 }}>
                <AlertTriangleIcon size={16} />
                <span>
                  Bank off by {formatUnits(totals.discrepancyUnits, { signed: true })} units (
                  {formatUnitsToCash(totals.discrepancyUnits, ratio, currency, { signed: true })})
                </span>
              </div>
              <p className="muted" style={{ marginBottom: 10 }}>
                Total Buy-In: {formatUnits(totals.totalBuyInUnits)} · Total Cash-Out:{' '}
                {formatUnits(totals.totalCashOutUnits)}. Finish entering cash-outs above or resolve:
              </p>
              {canEditTable && (
                <div className="row-gap">
                  <button
                    type="button"
                    className="btn btn-secondary btn-pill"
                    onClick={() => handleReconcile('EVEN_SPLIT')}
                  >
                    {t('room.evenSplit')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-pill"
                    onClick={() => handleReconcile('PROPORTIONAL_WINNERS')}
                  >
                    {t('room.propWinners')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-pill"
                    onClick={() => {
                      setAdjPlayerId(players[0]?.id || '');
                      setAdjAmount(String(-totals.discrepancyUnits));
                      setAdjNote('Manual chip count adjustment');
                      setShowManualAdj(true);
                    }}
                  >
                    {t('room.manualAdj')}
                  </button>
                </div>
              )}
            </div>
          ) : (
            <>
              <div className="banner-ok" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <CheckCircle2 size={17} style={{ color: 'var(--green)' }} />
                <span>
                  {isScoreMode
                    ? `Scoreboard balanced (${rounds.length} ${rounds.length === 1 ? 'round' : 'rounds'}).`
                    : `Bank balanced (${formatUnitsToCash(totals.totalBuyInUnits, ratio, currency)}).`}
                </span>
              </div>

              {transfers.length === 0 ? (
                <p className="muted" style={{ textAlign: 'center', padding: '8px 0' }}>
                  Everyone is even — no transfers needed.
                </p>
              ) : (
                transfers.map((tr, idx) => (
                  <div key={idx} className="transfer-item">
                    <div>
                      <strong>{tr.fromName}</strong> pays <strong>{tr.toName}</strong>
                      {tr.toPaymentHandle && <span className="muted"> ({tr.toPaymentHandle})</span>}
                    </div>
                    <div className="mono" style={{ fontWeight: 700, fontSize: '1rem' }}>
                      {formatCents(tr.amountCents, currency)}
                    </div>
                  </div>
                ))
              )}
            </>
          )}
        </div>
      )}

      {/* Expandable Entries & Audit Log */}
      <div className="card">
        <button
          type="button"
          className="row-between"
          style={{ width: '100%', background: 'transparent', border: 'none', color: 'inherit', cursor: 'pointer' }}
          onClick={() => {
            const next = !showAudit;
            showAuditRef.current = next;
            setShowAudit(next);
            if (next) fetchAudit();
          }}
        >
          <span style={{ fontWeight: 650, fontSize: '0.92rem' }}>
            {t('room.auditTitle')} ({entries.length})
          </span>
          {showAudit ? <ChevronUp size={17} /> : <ChevronDown size={17} />}
        </button>

        {showAudit && (
          <div style={{ marginTop: 12 }}>
            {entries.length === 0 ? (
              <p className="muted">No entries yet.</p>
            ) : (
              entries.map((e) => (
                <div
                  key={e.id}
                  className="row-between"
                  style={{ padding: '7px 0', borderBottom: '1px solid var(--border)', fontSize: '0.85rem' }}
                >
                  <div>
                    <span className="member-dot" style={{ background: e.player_color, marginRight: 7 }} />
                    <strong>{e.player_name}</strong> · <span className="mono">{e.type}</span> ·{' '}
                    <span className="mono">
                      {formatUnits(e.amount_units, { signed: e.type === 'ADJUSTMENT' || e.type === 'SCORE' })}
                    </span>{' '}
                    ({formatUnitsToCash(e.amount_units, ratio, currency)})
                    {e.created_by_name && <span className="muted"> · by {e.created_by_name}</span>}
                    {e.status !== 'APPROVED' && (
                      <span
                        className={`badge ${e.status === 'PENDING' ? 'badge-pending' : 'badge-danger'}`}
                        style={{ marginLeft: 8 }}
                      >
                        {e.status}
                      </span>
                    )}
                    {e.note && <div className="muted">{e.note}</div>}
                  </div>
                  {(canEditTable || canManage) && (
                    <button
                      type="button"
                      className="btn btn-danger btn-pill"
                      onClick={() =>
                        setConfirmState({
                          title: 'Delete Entry?',
                          message: `Remove ${e.type} of ${e.amount_units} units for ${e.player_name}?`,
                          confirmLabel: t('room.delete'),
                          showTrash: true,
                          onConfirm: async () => {
                            await api.deleteEntry(code, e.id);
                            setConfirmState(null);
                            await refreshAfterMutation();
                          },
                        })
                      }
                    >
                      {t('room.delete')}
                    </button>
                  )}
                </div>
              ))
            )}

            {auditLog.length > 0 && (
              <>
                <div className="section-label">Audit Log</div>
                {auditLog.slice(0, 25).map((a) => (
                  <div
                    key={a.id}
                    style={{ padding: '5px 0', borderBottom: '1px solid var(--border)', fontSize: '0.78rem' }}
                  >
                    <span className="muted mono">{new Date(a.created_at).toLocaleTimeString()}</span>{' '}
                    <strong>{a.actor_name}</strong> · <span className="mono">{a.action}</span>
                  </div>
                ))}
              </>
            )}
          </div>
        )}
      </div>

      {/* Modals */}
      {showIdentityPicker && (
        <IdentityPicker
          players={players}
          title={room.name}
          allowJoin={!room.roster_locked && !isClosed}
          onReady={handleSelectPlayer}
          onAddPlayer={handleJoinAsNew}
          onBack={() => (selectedPlayer || canManage ? setShowIdentityPicker(false) : navigate('/'))}
        />
      )}

      {showQr && <QrShareModal room={room} onClose={() => setShowQr(false)} />}

      {customEntry && (
        <div className="modal-backdrop" onClick={() => setCustomEntry(null)}>
          <div className="modal" role="dialog" aria-modal="true" aria-label={`Add Entry for ${customEntry.playerName}`} style={{ maxWidth: 400 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">Add Entry for {customEntry.playerName}</h3>
              <button type="button" className="modal-close" onClick={() => setCustomEntry(null)} aria-label={t('common.close')}>
                <CloseIcon size={15} />
              </button>
            </div>
            <p className="muted" style={{ fontSize: '0.82rem', marginBottom: 12 }}>
              Record a custom buy-in/rebuy amount or a signed adjustment (+ or −) to fix an error.
            </p>
            <form onSubmit={submitCustomEntry}>
              <div className="form-group">
                <label className="form-label" htmlFor="custom-entry-type">Entry Type</label>
                <select
                  id="custom-entry-type"
                  className="form-input"
                  value={customEntry.type}
                  onChange={(e) => setCustomEntry((m) => ({ ...m, type: e.target.value }))}
                >
                  <option value="BUY_IN">Buy-In (initial chips/cash added)</option>
                  <option value="REBUY">Rebuy (additional chips/cash added)</option>
                  <option value="ADJUSTMENT">Adjustment (signed + or − correction)</option>
                </select>
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="custom-entry-amount">
                  Amount ({ratio === 1 ? currency : 'chips'}) — ≈{' '}
                  <strong className="mono">{formatUnitsToCash(Number(customEntry.amount) || 0, ratio, currency)}</strong>
                </label>
                <input
                  id="custom-entry-amount"
                  className="form-input mono"
                  type="number"
                  step="1"
                  required
                  value={customEntry.amount}
                  onChange={(e) => setCustomEntry((m) => ({ ...m, amount: e.target.value }))}
                  autoFocus
                />
                {customEntry.type !== 'ADJUSTMENT' && defBuyIn > 0 && (
                  <div className="row-gap" style={{ marginTop: 6, gap: 6 }}>
                    {[0.5, 1, 2, 3]
                      .map((mult) => Math.max(1, Math.round(defBuyIn * mult)))
                      .filter((v, i, arr) => arr.indexOf(v) === i)
                      .map((presetAmt) => (
                        <button
                          key={presetAmt}
                          type="button"
                          className={`btn btn-pill ${Number(customEntry.amount) === presetAmt ? 'btn-primary' : 'btn-secondary'}`}
                          style={{ padding: '3px 9px', fontSize: '0.75rem' }}
                          onClick={() => setCustomEntry((m) => ({ ...m, amount: String(presetAmt) }))}
                        >
                          {formatUnits(presetAmt)}
                        </button>
                      ))}
                  </div>
                )}
              </div>
              <div className="form-group">
                <input
                  className="form-input"
                  placeholder="Note (optional, e.g. half rebuy)"
                  value={customEntry.note}
                  onChange={(e) => setCustomEntry((m) => ({ ...m, note: e.target.value }))}
                  maxLength={120}
                />
              </div>
              <div className="row-gap" style={{ justifyContent: 'flex-end' }}>
                <button type="button" className="btn btn-secondary btn-inline" onClick={() => setCustomEntry(null)}>
                  {t('common.cancel')}
                </button>
                <button type="submit" className="btn btn-primary btn-inline" disabled={submittingEntry}>
                  {t('common.save')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showManualAdj && (
        <div className="modal-backdrop" onClick={() => setShowManualAdj(false)}>
          <div className="modal" role="dialog" aria-modal="true" aria-label={t('room.manualAdj')} style={{ maxWidth: 380 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">{t('room.manualAdj')}</h3>
              <button type="button" className="modal-close" onClick={() => setShowManualAdj(false)} aria-label={t('common.close')}>
                <CloseIcon size={15} />
              </button>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleReconcile('MANUAL', {
                  player_id: adjPlayerId,
                  amount_units: Math.trunc(Number(adjAmount)),
                  note: adjNote,
                });
              }}
            >
              <div className="form-group">
                <label className="form-label">Player</label>
                <select className="form-input" value={adjPlayerId} onChange={(e) => setAdjPlayerId(e.target.value)}>
                  {players.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </div>
              <div className="form-group">
                <label className="form-label">Adjustment (signed units)</label>
                <input
                  className="form-input mono"
                  type="number"
                  step="1"
                  required
                  value={adjAmount}
                  onChange={(e) => setAdjAmount(e.target.value)}
                />
              </div>
              <div className="form-group">
                <input
                  className="form-input"
                  placeholder="Note"
                  value={adjNote}
                  onChange={(e) => setAdjNote(e.target.value)}
                  maxLength={120}
                />
              </div>
              <div className="row-gap" style={{ justifyContent: 'flex-end' }}>
                <button type="button" className="btn btn-secondary btn-inline" onClick={() => setShowManualAdj(false)}>
                  {t('common.cancel')}
                </button>
                <button type="submit" className="btn btn-primary btn-inline">Apply</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {confirmState && (
        <ConfirmDialog
          title={confirmState.title}
          message={confirmState.message}
          confirmLabel={confirmState.confirmLabel}
          danger={confirmState.danger !== false}
          showTrash={Boolean(confirmState.showTrash)}
          onConfirm={confirmState.onConfirm}
          onCancel={() => setConfirmState(null)}
        />
      )}
    </div>
  );
}
