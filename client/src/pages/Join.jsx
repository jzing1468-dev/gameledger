import { useState, useEffect } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { api, saveRecentRoom } from '../api';
import { useI18n } from '../i18n';
import { BrandMarkIcon, ArchiveIcon, LinkIcon, AlertTriangleIcon } from '../components/Icons';

export default function Join() {
  const { t } = useI18n();
  const { token } = useParams();
  const navigate = useNavigate();

  const [status, setStatus] = useState('checking');
  const [roomInfo, setRoomInfo] = useState(null);
  const [opening, setOpening] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    let cancelled = false;
    api
      .getInviteStatus(token)
      .then((info) => {
        if (!cancelled) {
          setRoomInfo(info);
          setStatus('valid');
        }
      })
      .catch((err) => {
        if (cancelled) return;
        if (err.status === 410 || err.body?.reason === 'archived') setStatus('archived');
        else if (err.status === 404 || err.body?.reason === 'invalid') setStatus('invalid');
        else {
          setErrorMsg(err.message || 'Error checking invite');
          setStatus('error');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  const handleOpen = async () => {
    if (opening) return;
    setOpening(true);
    setErrorMsg('');
    try {
      const res = await api.redeemInvite(token);
      saveRecentRoom({ code: res.code, name: res.name });
      navigate(`/room/${res.code}`, { replace: true });
    } catch (err) {
      setErrorMsg(err.message || 'Failed to join room');
      setOpening(false);
    }
  };

  if (status === 'checking') {
    return (
      <div className="loading">
        <div className="spinner" />
        <p>{t('join.checking')}</p>
      </div>
    );
  }

  return (
    <div style={{ maxWidth: 420, margin: '36px auto' }}>
      <div className="card" style={{ textAlign: 'center', padding: '28px 22px' }}>
        {status === 'valid' && (
          <>
            <div className="icon-badge is-brand"><BrandMarkIcon size={26} /></div>
            <h2 style={{ marginBottom: 6 }}>{roomInfo?.name || t('join.invitedTitle')}</h2>
            <p className="muted" style={{ marginBottom: 18 }}>{t('join.invitedSub')}</p>
            {errorMsg && <div className="error">{errorMsg}</div>}
            <button type="button" className="btn btn-primary" onClick={handleOpen} disabled={opening}>
              {opening ? t('join.opening') : t('join.openBtn')}
            </button>
          </>
        )}

        {status === 'archived' && (
          <>
            <div className="icon-badge is-round is-amber"><ArchiveIcon size={22} /></div>
            <h2 style={{ marginBottom: 6 }}>{t('join.archivedTitle')}</h2>
            <p className="muted" style={{ marginBottom: 18 }}>{t('join.archivedSub')}</p>
            <Link to="/" className="btn btn-secondary">{t('join.backHome')}</Link>
          </>
        )}

        {status === 'invalid' && (
          <>
            <div className="icon-badge is-round is-slate"><LinkIcon size={22} /></div>
            <h2 style={{ marginBottom: 6 }}>{t('join.invalidTitle')}</h2>
            <p className="muted" style={{ marginBottom: 18 }}>{t('join.invalidSub')}</p>
            <Link to="/" className="btn btn-secondary">{t('join.backHome')}</Link>
          </>
        )}

        {status === 'error' && (
          <>
            <div className="icon-badge is-round is-amber"><AlertTriangleIcon size={22} /></div>
            <h2 style={{ marginBottom: 6 }}>Unable to load invite</h2>
            <p className="muted" style={{ marginBottom: 18 }}>{errorMsg}</p>
            <Link to="/" className="btn btn-secondary">{t('join.backHome')}</Link>
          </>
        )}
      </div>
    </div>
  );
}
