import { useI18n } from '../i18n';

export default function ConfirmDialog({ title, message, confirmLabel, danger = true, onConfirm, onCancel }) {
  const { t } = useI18n();
  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <div className="modal" style={{ maxWidth: 380 }} onClick={(e) => e.stopPropagation()}>
        <h3 className="modal-title">{title}</h3>
        <p style={{ color: 'var(--text-dim)', fontSize: '0.9rem', marginBottom: 18 }}>{message}</p>
        <div className="row-gap" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn btn-secondary btn-inline" onClick={onCancel}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className={`btn btn-inline ${danger ? 'btn-danger' : 'btn-primary'}`}
            onClick={onConfirm}
          >
            {confirmLabel || t('common.confirm')}
          </button>
        </div>
      </div>
    </div>
  );
}
