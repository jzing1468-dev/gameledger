import { useState, useEffect } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { api, AUTH_SERVICE, getRecentRooms, removeRecentRoom, saveRecentRoom } from '../api';
import { useI18n } from '../i18n';
import RoomFormFields from '../components/RoomFormFields';
import { BrandMarkIcon, LockIcon } from '../components/Icons';

export default function Home() {
  const { t } = useI18n();
  const navigate = useNavigate();

  const [name, setName] = useState('');
  const [ledgerMode, setLedgerMode] = useState('STACK');
  const [gameType, setGameType] = useState('POKER');
  const [currency, setCurrency] = useState('USD');
  const [unitsPerCurrency, setUnitsPerCurrency] = useState('1');
  const [defaultBuyIn, setDefaultBuyIn] = useState('50');
  const [retentionMode, setRetentionMode] = useState('auto_archive');
  const [defaultLang, setDefaultLang] = useState('zh');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');

  const [recent, setRecent] = useState([]);
  const [isAdmin, setIsAdmin] = useState(false);
  const [authChecked, setAuthChecked] = useState(false);

  useEffect(() => {
    const saved = getRecentRooms().slice(0, 6);
    if (saved.length === 0) return;
    let cancelled = false;
    api
      .getRoomsSummary(saved.map((r) => r.code))
      .then((res) => {
        if (cancelled) return;
        const map = res?.results || {};
        const valid = [];
        for (const r of saved) {
          const entry = map[String(r.code || '').toUpperCase()];
          if (entry?.status === 200) {
            valid.push({
              code: entry.code || r.code,
              name: entry.name,
              game_type: entry.game_type,
              ledger_mode: entry.ledger_mode,
            });
          } else if (entry?.status === 401 || entry?.status === 404) {
            removeRecentRoom(r.code);
          }
        }
        setRecent(valid);
      })
      .catch(() => {
        if (!cancelled) setRecent([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    api
      .me()
      .then((user) => setIsAdmin(user?.role === 'admin' || user?.role === 'group_admin'))
      .catch(() => setIsAdmin(false))
      .finally(() => setAuthChecked(true));
  }, []);

  const handleCreate = async (e) => {
    e.preventDefault();
    if (!name.trim() || creating) return;
    setCreating(true);
    setError('');
    try {
      const room = await api.createRoom({
        name: name.trim(),
        game_type: gameType,
        ledger_mode: ledgerMode,
        currency,
        units_per_currency: Number(unitsPerCurrency) || 1,
        default_buy_in_units: ledgerMode === 'SCORE' ? 0 : Math.trunc(Number(defaultBuyIn)) || 50,
        retention_mode: retentionMode,
        default_lang: defaultLang,
      });
      saveRecentRoom(room);
      navigate(`/room/${room.code}`);
    } catch (err) {
      setError(err.message || 'Failed to create room');
    } finally {
      setCreating(false);
    }
  };

  return (
    <div>
      <div className="hero">
        <span className="icon-badge is-brand hero-brand-badge"><BrandMarkIcon size={28} /></span>
        <h1 className="hero-title">PlayDumb</h1>
        <p className="hero-sub">{t('home.subtitle')}</p>
      </div>

      {isAdmin && (
        <div className="card">
          <div className="card-title">{t('home.createTitle')}</div>
          <form onSubmit={handleCreate}>
            <RoomFormFields
              name={name}
              setName={setName}
              ledgerMode={ledgerMode}
              setLedgerMode={setLedgerMode}
              gameType={gameType}
              setGameType={setGameType}
              currency={currency}
              setCurrency={setCurrency}
              unitsPerCurrency={unitsPerCurrency}
              setUnitsPerCurrency={setUnitsPerCurrency}
              defaultBuyIn={defaultBuyIn}
              setDefaultBuyIn={setDefaultBuyIn}
              retentionMode={retentionMode}
              setRetentionMode={setRetentionMode}
              defaultLang={defaultLang}
              setDefaultLang={setDefaultLang}
            />

            {error && <div className="error">{error}</div>}
            <button className="btn btn-primary" type="submit" disabled={creating || !name.trim()}>
              {creating ? t('home.creating') : t('home.createBtn')}
            </button>
          </form>
        </div>
      )}

      {!isAdmin && recent.length === 0 && (
        <div className="card" style={{ textAlign: 'center', color: 'var(--text-dim)', fontSize: '0.9rem' }}>
          {t('home.invitePrompt')}
        </div>
      )}

      {recent.length > 0 && (
        <>
          <div className="section-label">{t('home.recentRooms')}</div>
          <div className="recent-groups">
            {recent.map((r) => (
              <Link key={r.code} to={`/room/${r.code}`} className="recent-group-chip">
                <span>{r.name}</span>
                <span className="muted mono">{r.code}</span>
              </Link>
            ))}
          </div>
        </>
      )}

      {!isAdmin && authChecked && (
        <div style={{ textAlign: 'center', padding: '28px 16px' }}>
          <a
            href={`${AUTH_SERVICE}/login?from=${encodeURIComponent(window.location.origin + '/')}`}
            className="muted inline-icon"
            style={{ textDecoration: 'none' }}
          >
            <LockIcon size={13} />
            <span>{t('home.adminLogin')}</span>
          </a>
        </div>
      )}
    </div>
  );
}
