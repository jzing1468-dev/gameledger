import { useState } from 'react';
import { useI18n } from '../i18n';
import { BrandMarkIcon, ArrowRightIcon, ArrowLeftIcon } from './Icons';

export default function IdentityPicker({ players, title, onReady, onAddPlayer, onBack, allowJoin = true }) {
  const { t } = useI18n();
  const [newName, setNewName] = useState('');
  const [paymentHandle, setPaymentHandle] = useState('');
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');

  const handleAdd = async (e) => {
    e.preventDefault();
    if (!newName.trim() || adding) return;
    setError('');
    setAdding(true);
    try {
      const player = await onAddPlayer(newName.trim(), paymentHandle.trim());
      onReady(player);
    } catch (err) {
      setError(err.message || 'Failed to join');
    } finally {
      setAdding(false);
    }
  };

  return (
    <div className="modal-backdrop" style={{ zIndex: 300 }}>
      <div className="modal" style={{ maxWidth: 420 }}>
        <div style={{ textAlign: 'center', marginBottom: 18 }}>
          <div className="icon-badge is-brand"><BrandMarkIcon size={26} /></div>
          <h1 className="modal-title" style={{ marginBottom: 4 }}>{title}</h1>
          <p className="muted">{t('identity.whoAreYou')}</p>
        </div>

        {players?.length > 0 && (
          <div className="card" style={{ padding: 14 }}>
            <div className="card-title" style={{ marginBottom: 8 }}>{t('identity.selectPlayer')}</div>
            {players.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => onReady(p)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  width: '100%',
                  padding: '10px 8px',
                  cursor: 'pointer',
                  borderRadius: 'var(--radius-xs)',
                  background: 'transparent',
                  border: 'none',
                  color: 'inherit',
                  font: 'inherit',
                  textAlign: 'left',
                }}
              >
                <span className="member-dot" style={{ background: p.color }} />
                <span style={{ flex: 1, fontWeight: 600 }}>{p.name}</span>
                {p.payment_handle && <span className="muted">{p.payment_handle}</span>}
                <span className="muted" style={{ display: 'inline-flex' }}><ArrowRightIcon size={14} /></span>
              </button>
            ))}
          </div>
        )}

        {allowJoin ? (
          <div className="card" style={{ padding: 14 }}>
            <div className="card-title" style={{ marginBottom: 10 }}>{t('identity.orJoinNew')}</div>
            <form onSubmit={handleAdd}>
              <div className="form-group">
                <input
                  className="form-input"
                  placeholder={t('identity.yourName')}
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  maxLength={30}
                  autoFocus={!players?.length}
                />
              </div>
              <div className="form-group">
                <input
                  className="form-input"
                  placeholder={t('identity.paymentHandle')}
                  value={paymentHandle}
                  onChange={(e) => setPaymentHandle(e.target.value)}
                  maxLength={60}
                />
              </div>
              {error && <div className="error">{error}</div>}
              <button className="btn btn-primary" type="submit" disabled={adding || !newName.trim()}>
                {t('identity.joinAs', { name: newName.trim() || '...' })}
              </button>
            </form>
          </div>
        ) : (
          <div className="card" style={{ textAlign: 'center', color: 'var(--text-dim)', fontSize: '0.86rem' }}>
            {t('identity.lockedHint')}
          </div>
        )}

        {onBack && (
          <button type="button" className="btn btn-ghost" onClick={onBack}>
            <ArrowLeftIcon size={14} />
            <span>{t('join.backHome')}</span>
          </button>
        )}
      </div>
    </div>
  );
}
