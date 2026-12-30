import { useEffect } from 'react';
import { useI18n } from '../i18n';
import { CloseIcon, TrashIcon } from './Icons';

export default function ConfirmDialog({ title, message, confirmLabel, danger = true, showTrash = false, onConfirm, onCancel }) {
  const { t } = useI18n();

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation();
        e.stopPropagation();
        onCancel?.();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onCancel]);

  return (
    <div className="modal-backdrop" style={{ zIndex: 1200 }} onClick={(e) => { e.stopPropagation(); onCancel?.(); }}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title} style={{ maxWidth: 380 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3 className="modal-title">{title}</h3>
          <button type="button" className="modal-close" onClick={onCancel} aria-label={t('common.close')}>
            <CloseIcon size={15} />
          </button>
        </div>
        <p style={{ color: 'var(--text-dim)', fontSize: '0.9rem', lineHeight: 1.5, marginBottom: 18 }}>{message}</p>
        <div className="row-gap" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn btn-secondary btn-inline" onClick={onCancel}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className={`btn btn-inline ${danger ? 'btn-danger' : 'btn-primary'}`}
            onClick={onConfirm}
          >
            {danger && showTrash && <TrashIcon size={14} />}
            <span>{confirmLabel || t('common.confirm')}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
