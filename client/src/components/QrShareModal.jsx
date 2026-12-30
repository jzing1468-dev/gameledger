import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Copy } from 'lucide-react';
import { useI18n } from '../i18n';
import { CheckIcon, CloseIcon } from './Icons';

export default function QrShareModal({ room, onClose }) {
  const { t } = useI18n();
  const [qrUrl, setQrUrl] = useState('');
  const [copied, setCopied] = useState(false);

  const inviteUrl = room?.invite_token
    ? `${window.location.origin}/join/${room.invite_token}`
    : `${window.location.origin}/room/${room?.code}`;

  useEffect(() => {
    QRCode.toDataURL(inviteUrl, { width: 220, margin: 2 })
      .then(setQrUrl)
      .catch(() => setQrUrl(''));
  }, [inviteUrl]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') {
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt('Invite URL:', inviteUrl);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={room.name} style={{ maxWidth: 400, textAlign: 'center' }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 className="modal-title">{room.name}</h3>
          <button type="button" className="modal-close" onClick={onClose} aria-label={t('common.close')}>
            <CloseIcon size={15} />
          </button>
        </div>
        <p className="muted" style={{ marginBottom: 14 }}>
          Room Code: <span className="mono" style={{ fontWeight: 700, color: 'var(--text)' }}>{room.code}</span>
        </p>

        {qrUrl && (
          <div style={{ background: '#ffffff', padding: 12, borderRadius: 12, display: 'inline-block', marginBottom: 14 }}>
            <img src={qrUrl} alt="Room Invite QR Code" style={{ display: 'block', width: 200, height: 200 }} />
          </div>
        )}

        <div className="form-group">
          <input className="form-input mono" style={{ fontSize: '0.78rem' }} readOnly value={inviteUrl} />
        </div>

        <button type="button" className="btn btn-primary" onClick={copyLink}>
          {copied ? <CheckIcon size={15} /> : <Copy size={16} />}
          {copied ? t('room.copied') : 'Copy Invite Link'}
        </button>
      </div>
    </div>
  );
}
