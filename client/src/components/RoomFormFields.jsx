import { CURRENCY_SYMBOLS, formatUnitsToCash } from '@gameledger/core';
import { useI18n } from '../i18n';

export const CURRENCY_LIST = Object.entries(CURRENCY_SYMBOLS).map(([code, symbol]) => ({
  code,
  label: `${code} (${symbol})`,
}));

export default function RoomFormFields({
  name,
  setName,
  ledgerMode,
  setLedgerMode,
  gameType,
  setGameType,
  currency,
  setCurrency,
  unitsPerCurrency,
  setUnitsPerCurrency,
  defaultBuyIn,
  setDefaultBuyIn,
  retentionMode,
  setRetentionMode,
  defaultLang,
  setDefaultLang,
  autoFocus = true,
}) {
  const { t } = useI18n();
  const ratioNum = Number(unitsPerCurrency) > 0 ? Number(unitsPerCurrency) : 1;
  const buyInNum = Math.trunc(Number(defaultBuyIn) || 0);

  const selectMode = (mode) => {
    setLedgerMode(mode);
    if (mode === 'SCORE' && gameType === 'POKER') {
      setGameType('MAHJONG');
    } else if (mode === 'STACK' && gameType === 'MAHJONG') {
      setGameType('POKER');
    }
    if (mode === 'STACK' && buyInNum <= 0) {
      setDefaultBuyIn(ratioNum === 1 ? '50' : String(Math.round(20 * ratioNum)));
    }
  };

  const applyRate = (nextRate) => {
    setUnitsPerCurrency(String(nextRate));
    if (ledgerMode === 'STACK') {
      // Suggest a sensible buy-in matching the new rate while staying fully editable
      if (nextRate === 1 && (defaultBuyIn === '2000' || defaultBuyIn === '500')) setDefaultBuyIn('50');
      else if (nextRate === 100 && defaultBuyIn === '50') setDefaultBuyIn('2000');
      else if (nextRate === 10 && defaultBuyIn === '50') setDefaultBuyIn('500');
    }
  };

  return (
    <>
      <div className="form-group">
        <label className="form-label" htmlFor="room-name-input">Room Name</label>
        <input
          id="room-name-input"
          className="form-input"
          placeholder={t('home.roomName')}
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={60}
          autoFocus={autoFocus}
        />
      </div>

      {/* Clear 2-mode selector with plain-English descriptions */}
      <div className="form-group">
        <label className="form-label">{t('home.ledgerMode')}</label>
        <div className="form-grid-2">
          <button
            type="button"
            className="mode-card"
            data-active={ledgerMode === 'STACK'}
            onClick={() => selectMode('STACK')}
          >
            <div className="mode-card-title">{t('home.modeStackTitle')}</div>
            <div className="mode-card-desc">{t('home.modeStackDesc')}</div>
          </button>
          <button
            type="button"
            className="mode-card"
            data-active={ledgerMode === 'SCORE'}
            onClick={() => selectMode('SCORE')}
          >
            <div className="mode-card-title">{t('home.modeScoreTitle')}</div>
            <div className="mode-card-desc">{t('home.modeScoreDesc')}</div>
          </button>
        </div>
      </div>

      <div className="form-grid-2">
        <div className="form-group">
          <label className="form-label" htmlFor="room-gametype-select">{t('home.gameType')}</label>
          <select
            id="room-gametype-select"
            className="form-input"
            value={gameType}
            onChange={(e) => setGameType(e.target.value)}
          >
            <option value="POKER">Poker</option>
            <option value="MAHJONG">Mahjong</option>
            <option value="CUSTOM">Custom</option>
          </select>
        </div>
        <div className="form-group">
          <label className="form-label" htmlFor="room-currency-select">{t('home.currency')}</label>
          <select
            id="room-currency-select"
            className="form-input"
            value={currency}
            onChange={(e) => setCurrency(e.target.value)}
          >
            {CURRENCY_LIST.map((c) => (
              <option key={c.code} value={c.code}>{c.label}</option>
            ))}
          </select>
        </div>
      </div>

      {/* Exchange rate + optional Default Buy-In (always editable!) */}
      <div className={ledgerMode === 'STACK' ? 'form-grid-2' : ''}>
        <div className="form-group">
          <label className="form-label" htmlFor="room-rate-input">
            {t('home.unitsPerCurrency', { currency })}
          </label>
          <input
            id="room-rate-input"
            className="form-input mono"
            type="number"
            step="any"
            min="0.01"
            value={unitsPerCurrency}
            onChange={(e) => setUnitsPerCurrency(e.target.value)}
          />
          <div className="row-gap" style={{ marginTop: 6, gap: 6 }}>
            <button
              type="button"
              className={`btn btn-pill ${Number(unitsPerCurrency) === 1 ? 'btn-primary' : 'btn-secondary'}`}
              style={{ padding: '3px 9px', fontSize: '0.74rem' }}
              onClick={() => applyRate(1)}
            >
              {t('home.rateDirect')}
            </button>
            <button
              type="button"
              className={`btn btn-pill ${Number(unitsPerCurrency) === 10 ? 'btn-primary' : 'btn-secondary'}`}
              style={{ padding: '3px 9px', fontSize: '0.74rem' }}
              onClick={() => applyRate(10)}
            >
              {t('home.rate10')}
            </button>
            <button
              type="button"
              className={`btn btn-pill ${Number(unitsPerCurrency) === 100 ? 'btn-primary' : 'btn-secondary'}`}
              style={{ padding: '3px 9px', fontSize: '0.74rem' }}
              onClick={() => applyRate(100)}
            >
              {t('home.rate100')}
            </button>
          </div>
        </div>

        {ledgerMode === 'STACK' && (
          <div className="form-group">
            <label className="form-label" htmlFor="room-buyin-input">
              {t('home.defaultBuyIn')} ({ratioNum === 1 ? currency : 'chips'})
              {buyInNum > 0 && ratioNum !== 1 && (
                <span className="mono" style={{ marginLeft: 6, color: 'var(--primary)' }}>
                  = {formatUnitsToCash(buyInNum, ratioNum, currency)}
                </span>
              )}
            </label>
            <input
              id="room-buyin-input"
              className="form-input mono"
              type="number"
              step="1"
              min="1"
              value={defaultBuyIn}
              onChange={(e) => setDefaultBuyIn(e.target.value)}
            />
          </div>
        )}
      </div>

      {/* Mirror SplitDumb: Retention & Default Language */}
      <div className="form-grid-2">
        <div className="form-group">
          <label className="form-label" htmlFor="room-retention-select">{t('home.retention')}</label>
          <select
            id="room-retention-select"
            className="form-input"
            value={retentionMode}
            onChange={(e) => setRetentionMode(e.target.value)}
          >
            <option value="auto_archive">{t('home.retention90')}</option>
            <option value="evergreen">{t('home.retentionEvergreen')}</option>
          </select>
        </div>
        <div className="form-group">
          <label className="form-label" htmlFor="room-lang-select">{t('home.defaultLang')}</label>
          <select
            id="room-lang-select"
            className="form-input"
            value={defaultLang}
            onChange={(e) => setDefaultLang(e.target.value)}
          >
            <option value="en">{t('home.langEn')}</option>
            <option value="zh">{t('home.langZh')}</option>
          </select>
        </div>
      </div>
    </>
  );
}
