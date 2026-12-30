import { useState, useEffect, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { QrCode, Plus, Settings, Copy } from 'lucide-react';
import { api, AUTH_SERVICE } from '../api';
import { useI18n } from '../i18n';
import QrShareModal from '../components/QrShareModal';
import ConfirmDialog from '../components/ConfirmDialog';
import RoomFormFields from '../components/RoomFormFields';
import { LockIcon, CloseIcon, CheckIcon } from '../components/Icons';

const CURRENCIES = ['USD', 'CAD', 'CNY', 'EUR', 'GBP', 'HKD', 'JPY', 'AUD', 'SGD', 'TWD'];

export default function Admin() {
  const { t } = useI18n();
  const [rooms, setRooms] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [authUser, setAuthUser] = useState(null);

  const [filterTab, setFilterTab] = useState('active');
  const [search, setSearch] = useState('');
  const [showCreate, setShowCreate] = useState(false);

  const [newName, setNewName] = useState('');
  const [newGameType, setNewGameType] = useState('POKER');
  const [newLedgerMode, setNewLedgerMode] = useState('STACK');
  const [newCurrency, setNewCurrency] = useState('USD');
  const [newUnitsPerCurrency, setNewUnitsPerCurrency] = useState('1');
  const [newDefaultBuyIn, setNewDefaultBuyIn] = useState('50');
  const [newRetentionMode, setNewRetentionMode] = useState('auto_archive');
  const [newDefaultLang, setNewDefaultLang] = useState('zh');
  const [creating, setCreating] = useState(false);

  const [qrRoom, setQrRoom] = useState(null);
  const [managingCode, setManagingCode] = useState(null);
  const [coHostInput, setCoHostInput] = useState('');
  const [copiedCode, setCopiedCode] = useState(null);
  const [confirmState, setConfirmState] = useState(null);

  const loadRooms = async () => {
    setLoading(true);
    setError('');
    try {
      setRooms(await api.adminRooms());
    } catch (err) {
      if (err.status === 401 || err.status === 403) setAuthUser(null);
      else setError(err.message || 'Failed to load rooms');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    api
      .me()
      .then((user) => {
        if (user?.role === 'admin' || user?.role === 'group_admin') {
          setAuthUser(user);
          loadRooms();
        } else {
          setAuthUser(null);
          setLoading(false);
        }
      })
      .catch(() => {
        setAuthUser(null);
        setLoading(false);
      });
  }, []);

  useEffect(() => {
    if (!managingCode) return;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        setManagingCode(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [managingCode]);

  const replaceRoom = (updated) => {
    setRooms((prev) => prev.map((r) => (r.code === updated.code ? { ...r, ...updated } : r)));
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    if (!newName.trim() || creating) return;
    setCreating(true);
    setError('');
    try {
      const created = await api.createRoom({
        name: newName.trim(),
        game_type: newGameType,
        ledger_mode: newLedgerMode,
        currency: newCurrency,
        units_per_currency: Number(newUnitsPerCurrency) || 1,
        default_buy_in_units: newLedgerMode === 'SCORE' ? 0 : Math.trunc(Number(newDefaultBuyIn)) || 50,
        retention_mode: newRetentionMode,
        default_lang: newDefaultLang,
      });
      setRooms((prev) => [{ ...created, player_count: 0, entry_count: 0, pending_count: 0 }, ...prev]);
      setNewName('');
      setShowCreate(false);
      setFilterTab('active');
    } catch (err) {
      setError(err.message || 'Failed to create room');
    } finally {
      setCreating(false);
    }
  };

  const copyInvite = async (r) => {
    const url = `${window.location.origin}/join/${r.invite_token}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedCode(r.code);
      setTimeout(() => setCopiedCode(null), 2000);
    } catch {
      window.prompt('Invite URL:', url);
    }
  };

  const filteredRooms = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rooms.filter((r) => {
      if (filterTab === 'active' && r.is_archived) return false;
      if (filterTab === 'archived' && !r.is_archived) return false;
      if (!q) return true;
      return (
        (r.name || '').toLowerCase().includes(q) ||
        (r.code || '').toLowerCase().includes(q) ||
        (r.owner_username || '').toLowerCase().includes(q)
      );
    });
  }, [rooms, filterTab, search]);

  const managedRoom = managingCode ? rooms.find((r) => r.code === managingCode) || null : null;

  if (loading) {
    return (
      <div className="loading">
        <div className="spinner" />
        <p>Loading admin dashboard...</p>
      </div>
    );
  }

  if (!authUser) {
    const authUrl = `${AUTH_SERVICE}/login?from=${encodeURIComponent(window.location.origin + '/admin')}`;
    return (
      <div className="auth-card-wrap">
        <div className="card auth-card">
          <div className="auth-card-icon"><span className="icon-badge is-round is-slate" style={{ margin: 0 }}><LockIcon size={22} /></span></div>
          <h2 className="auth-card-title">Admin Access Required</h2>
          <p className="muted auth-card-sub">
            Sign in with your host or admin account to create and manage game rooms.
          </p>
          <a href={authUrl} className="btn btn-primary">Sign In</a>
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="row-between" style={{ margin: '10px 0 14px' }}>
        <div>
          <h1 style={{ fontSize: '1.4rem', fontWeight: 700 }}>Admin Dashboard</h1>
          <p className="muted">
            Signed in as <strong>{authUser.username}</strong> ({authUser.role})
          </p>
        </div>
        <button type="button" className="btn btn-primary btn-inline" onClick={() => setShowCreate((v) => !v)}>
          <Plus size={16} /> New Room
        </button>
      </div>

      {error && <div className="error">{error}</div>}

      {showCreate && (
        <div className="card">
          <div className="card-title">Create Game Room</div>
          <form onSubmit={handleCreate}>
            <RoomFormFields
              name={newName}
              setName={setNewName}
              ledgerMode={newLedgerMode}
              setLedgerMode={setNewLedgerMode}
              gameType={newGameType}
              setGameType={setNewGameType}
              currency={newCurrency}
              setCurrency={setNewCurrency}
              unitsPerCurrency={newUnitsPerCurrency}
              setUnitsPerCurrency={setNewUnitsPerCurrency}
              defaultBuyIn={newDefaultBuyIn}
              setDefaultBuyIn={setNewDefaultBuyIn}
              retentionMode={newRetentionMode}
              setRetentionMode={setNewRetentionMode}
              defaultLang={newDefaultLang}
              setDefaultLang={setNewDefaultLang}
            />
            <div className="row-gap">
              <button type="submit" className="btn btn-primary btn-inline" disabled={creating || !newName.trim()}>
                {creating ? 'Creating...' : 'Create Room'}
              </button>
              <button type="button" className="btn btn-secondary btn-inline" onClick={() => setShowCreate(false)}>
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}

      <div className="row-between" style={{ marginBottom: 12 }}>
        <div className="tab-strip">
          {['active', 'archived', 'all'].map((tab) => (
            <button
              key={tab}
              type="button"
              className={`tab-btn ${filterTab === tab ? 'active' : ''}`}
              onClick={() => setFilterTab(tab)}
            >
              {tab[0].toUpperCase() + tab.slice(1)}
            </button>
          ))}
        </div>
        <input
          className="form-input"
          style={{ maxWidth: 240, padding: '7px 12px' }}
          placeholder="Search rooms..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      {filteredRooms.length === 0 ? (
        <div className="card" style={{ textAlign: 'center', color: 'var(--text-dim)' }}>
          No rooms match this filter.
        </div>
      ) : (
        filteredRooms.map((r) => (
          <div key={r.code} className="card">
            <div className="row-between">
              <div>
                <div className="row-gap">
                  <Link
                    to={`/room/${r.code}`}
                    style={{ fontWeight: 700, fontSize: '1.05rem', color: 'var(--text)', textDecoration: 'none' }}
                  >
                    {r.name}
                  </Link>
                  <span className="badge badge-primary">{r.game_type}</span>
                  <span className={`badge badge-${r.status.toLowerCase()}`}>{r.status}</span>
                  {r.pending_count > 0 && (
                    <span className="badge badge-pending">{r.pending_count} pending</span>
                  )}
                </div>
                <div className="muted" style={{ marginTop: 4 }}>
                  <span className="mono">{r.code}</span> · {r.player_count} players · {r.entry_count} entries ·{' '}
                  {r.units_per_currency} pts = 1 {r.currency} · owner: {r.owner_username || '—'}
                </div>
              </div>

              <div className="row-gap">
                <Link to={`/room/${r.code}`} className="btn btn-primary btn-pill">Open</Link>
                <button type="button" className="btn btn-secondary btn-pill" onClick={() => copyInvite(r)}>
                  {copiedCode === r.code ? <CheckIcon size={14} /> : <Copy size={14} />}
                  {copiedCode === r.code ? 'Copied' : 'Invite'}
                </button>
                <button type="button" className="btn btn-secondary btn-pill" onClick={() => setQrRoom(r)}>
                  <QrCode size={14} /> QR
                </button>
                <button type="button" className="btn btn-secondary btn-pill" onClick={() => setManagingCode(r.code)}>
                  <Settings size={14} /> Manage
                </button>
              </div>
            </div>
          </div>
        ))
      )}

      {qrRoom && <QrShareModal room={qrRoom} onClose={() => setQrRoom(null)} />}

      {managedRoom && (
        <div className="modal-backdrop" onClick={() => setManagingCode(null)}>
          <div className="modal" role="dialog" aria-modal="true" aria-label={`Manage: ${managedRoom.name}`} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3 className="modal-title">Manage: {managedRoom.name}</h3>
              <button type="button" className="modal-close" onClick={() => setManagingCode(null)} aria-label={t('common.close')}>
                <CloseIcon size={15} />
              </button>
            </div>

            <div className="form-group">
              <label className="form-label">Co-Hosts (shared-auth usernames)</label>
              <div className="row-gap" style={{ marginBottom: 8 }}>
                {(managedRoom.co_hosts || []).length === 0 && <span className="muted">No co-hosts added.</span>}
                {(managedRoom.co_hosts || []).map((u) => (
                  <span key={u} className="badge badge-primary" style={{ gap: 6 }}>
                    {u}
                    <button
                      type="button"
                      style={{ border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', padding: 0 }}
                      aria-label={`Remove ${u}`}
                      onClick={async () => {
                        await api.removeCoHost(managedRoom.code, u);
                        replaceRoom({
                          code: managedRoom.code,
                          co_hosts: (managedRoom.co_hosts || []).filter((x) => x !== u),
                        });
                      }}
                    >
                      <CloseIcon size={12} />
                    </button>
                  </span>
                ))}
              </div>
              <form
                className="row-gap"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!coHostInput.trim()) return;
                  try {
                    const res = await api.addCoHost(managedRoom.code, coHostInput.trim());
                    replaceRoom({
                      code: managedRoom.code,
                      co_hosts: res.coHosts.filter((a) => a.role === 'co_host').map((a) => a.username),
                    });
                    setCoHostInput('');
                  } catch (err) {
                    setError(err.message);
                  }
                }}
              >
                <input
                  className="form-input"
                  style={{ flex: 1 }}
                  placeholder="Add co-host username"
                  value={coHostInput}
                  onChange={(e) => setCoHostInput(e.target.value)}
                />
                <button type="submit" className="btn btn-secondary btn-inline">Add</button>
              </form>
            </div>

            <div className="row-gap" style={{ marginTop: 14, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="btn btn-secondary btn-inline"
                onClick={async () => {
                  const updated = await api.updateRoomSettings(managedRoom.code, {
                    roster_locked: !managedRoom.roster_locked,
                  });
                  replaceRoom(updated);
                }}
              >
                {managedRoom.roster_locked ? 'Unlock Roster' : 'Lock Roster'}
              </button>

              <button
                type="button"
                className="btn btn-secondary btn-inline"
                onClick={async () => {
                  const updated = await api.rotateInvite(managedRoom.code);
                  replaceRoom(updated);
                }}
              >
                Rotate Invite Link
              </button>

              <button
                type="button"
                className="btn btn-amber btn-inline"
                onClick={() =>
                  setConfirmState({
                    title: 'Revoke Existing Access?',
                    message: 'All non-admin players will need the invite link again to access this room.',
                    confirmLabel: 'Revoke Access',
                    onConfirm: async () => {
                      const updated = await api.revokeAccess(managedRoom.code);
                      replaceRoom(updated);
                      setConfirmState(null);
                    },
                  })
                }
              >
                Revoke Access
              </button>

              {managedRoom.is_archived ? (
                <button
                  type="button"
                  className="btn btn-success btn-inline"
                  onClick={async () => {
                    const updated = await api.reopenRoom(managedRoom.code);
                    replaceRoom(updated);
                  }}
                >
                  Reopen Room
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-secondary btn-inline"
                  onClick={async () => {
                    const updated = await api.archiveRoom(managedRoom.code);
                    replaceRoom(updated);
                  }}
                >
                  Archive Room
                </button>
              )}

              <button
                type="button"
                className="btn btn-danger btn-inline"
                onClick={() =>
                  setConfirmState({
                    title: `Delete "${managedRoom.name}"?`,
                    message: 'This permanently deletes the room, all players, and all ledger entries.',
                    confirmLabel: 'Delete Room',
                    showTrash: true,
                    onConfirm: async () => {
                      await api.deleteRoom(managedRoom.code);
                      setRooms((prev) => prev.filter((x) => x.code !== managedRoom.code));
                      setManagingCode(null);
                      setConfirmState(null);
                    },
                  })
                }
              >
                Delete Room
              </button>
            </div>

            <div style={{ marginTop: 18, textAlign: 'right' }}>
              <button type="button" className="btn btn-secondary btn-inline" onClick={() => setManagingCode(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmState && (
        <ConfirmDialog
          title={confirmState.title}
          message={confirmState.message}
          confirmLabel={confirmState.confirmLabel}
          showTrash={Boolean(confirmState.showTrash)}
          onConfirm={confirmState.onConfirm}
          onCancel={() => setConfirmState(null)}
        />
      )}
    </div>
  );
}
