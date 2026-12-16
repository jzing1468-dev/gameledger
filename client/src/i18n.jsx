import { createContext, useContext, useState, useCallback, useEffect } from 'react';

const DICT = {
  en: {
    brand: 'PlayDumb',
    'nav.home': 'Home',
    'nav.admin': 'Admin',
    'nav.login': 'Login',
    'nav.logout': 'Logout',
    'nav.dark': 'Dark',
    'nav.light': 'Light',
    'nav.langToggle': '中文',
    'home.subtitle': 'Simple tabletop ledger & minimum-transfer settlements for Poker, Mahjong, and more.',
    'home.createTitle': 'Create a Game Room',
    'home.roomName': 'Room Name (e.g. Friday Poker, Saturday Mahjong)',
    'home.gameType': 'Game Label',
    'home.ledgerMode': 'Accounting Mode',
    'home.modeStackTitle': 'Buy-In & Cash-Out',
    'home.modeStackDesc': 'Players buy in with cash or chips and count their final stack at the end (e.g. Poker).',
    'home.modeScoreTitle': 'Round-by-Round Points',
    'home.modeScoreDesc': 'Log +/- points after each hand or round; every round sums to 0 (e.g. Mahjong, cards).',
    'home.currency': 'Currency',
    'home.unitsPerCurrency': 'Exchange Rate (units per 1.00 {currency})',
    'home.rateDirect': 'Direct Cash (1 = 1)',
    'home.rate10': '10 = 1',
    'home.rate100': '100 = 1',
    'home.defaultBuyIn': 'Default Buy-In',
    'home.retention': 'Room Retention',
    'home.retention90': 'Auto-archive after 90 days idle',
    'home.retentionEvergreen': 'Evergreen (never auto-archive)',
    'home.defaultLang': 'Default Language',
    'home.langEn': 'English',
    'home.langZh': '中文 (Chinese)',
    'home.createBtn': 'Create Room',
    'home.creating': 'Creating...',
    'home.recentRooms': 'Recent Rooms',
    'home.invitePrompt': 'Ask your host for a room invite link or scan the table QR code to join.',
    'home.adminLogin': 'Host / Admin Login',
    'join.checking': 'Checking invite link...',
    'join.invitedTitle': "You're invited to the table",
    'join.invitedSub': 'Tap below to join this game room and view the live ledger.',
    'join.openBtn': 'Join Room',
    'join.opening': 'Joining...',
    'join.invalidTitle': 'Invite link is invalid',
    'join.invalidSub': 'This invite may have been rotated or disabled by the host.',
    'join.archivedTitle': 'Room is archived',
    'join.archivedSub': 'This game session has been archived by the host.',
    'join.backHome': 'Back to Home',
    'identity.whoAreYou': 'Pick your name or join as a new player (used to attribute entries)',
    'identity.selectPlayer': 'Existing Players',
    'identity.orJoinNew': 'Or Join as New Player',
    'identity.yourName': 'Your display name',
    'identity.paymentHandle': 'Payment handle (optional, e.g. Venmo/Zelle)',
    'identity.joinAs': 'Join as {name}',
    'identity.lockedHint': 'Roster is locked by the host. Pick your name above.',
    'room.live': 'Live',
    'room.polling': 'Syncing',
    'room.share': 'Share / QR',
    'room.addPlayer': 'Seat Player',
    'room.seatAndBuyIn': 'Seat & Buy In',
    'room.reopenTable': 'Reopen Table',
    'room.finalizeClose': 'Finalize & Close',
    'room.pendingTitle': 'Pending Approvals',
    'room.approve': 'Approve',
    'room.reject': 'Reject',
    'room.summaryTitle': 'Live Ledger',
    'room.scoreboardTitle': 'Scoreboard',
    'room.logRound': 'Log Round #{n}',
    'room.roundHistory': 'Round History',
    'room.lastRound': 'Last Round',
    'room.totalPts': 'Total Pts',
    'room.player': 'Player',
    'room.buyIn': 'Buy-In',
    'room.cashOut': 'Cash-Out',
    'room.netPl': 'Net P&L',
    'room.customAdd': 'Custom',
    'room.autoFill': 'Auto-fill {amount}',
    'room.cashOutHint': 'When the game ends, type each player\'s final count in Cash-Out — settlements appear automatically.',
    'room.scoreNeedPlayers': 'Seat at least 2 players below to start logging rounds.',
    'room.evenSplit': 'Even Split',
    'room.propWinners': 'Proportional to Winners',
    'room.manualAdj': 'Manual Adjustment',
    'room.settlementTitle': 'Minimum-Transfer Settlement',
    'room.copyChat': 'Copy for Group Chat',
    'room.copied': 'Copied!',
    'room.auditTitle': 'Entries & Audit Log',
    'room.delete': 'Delete',
    'round.allPay': '1 Winner',
    'round.allPayHint': 'Pick 1 winner and enter how much each other player pays (same or different amounts).',
    'round.oneOnOne': '1-on-1',
    'round.oneOnOneHint': '1 player pays 1 winner directly (e.g. Mahjong discard).',
    'round.custom': 'Custom Scores',
    'round.customHint': 'Enter +/- points per player. Leave 1 player blank to auto-balance to 0.',
    'round.save': 'Save Round',
    'common.cancel': 'Cancel',
    'common.confirm': 'Confirm',
    'common.save': 'Save',
    'common.close': 'Close',
  },
  zh: {
    brand: 'PlayDumb',
    'nav.home': '首页',
    'nav.admin': '管理',
    'nav.login': '登录',
    'nav.logout': '退出',
    'nav.dark': '深色',
    'nav.light': '浅色',
    'nav.langToggle': 'EN',
    'home.subtitle': '德州扑克、麻将及桌游实时记账与最少转账结算。',
    'home.createTitle': '创建牌局房间',
    'home.roomName': '房间名称（如：周五德州局、周六麻将）',
    'home.gameType': '游戏标签',
    'home.ledgerMode': '记账模式',
    'home.modeStackTitle': '买入与结账（筹码/现金池）',
    'home.modeStackDesc': '玩家先买入筹码或现金，结束时输入剩余筹码自动结算（适合德州扑克等）。',
    'home.modeScoreTitle': '逐局计分（零和）',
    'home.modeScoreDesc': '每局记录各玩家正负分，每局总和为 0（适合麻将、扑克牌局等）。',
    'home.currency': '货币',
    'home.unitsPerCurrency': '换算比例（每 1.00 {currency} 对应筹码/点数）',
    'home.rateDirect': '直接现金 (1 = 1)',
    'home.rate10': '10 = 1',
    'home.rate100': '100 = 1',
    'home.defaultBuyIn': '默认买入',
    'home.retention': '房间保留策略',
    'home.retention90': '闲置 90 天后自动归档',
    'home.retentionEvergreen': '长期保留（不自动归档）',
    'home.defaultLang': '默认语言',
    'home.langEn': 'English',
    'home.langZh': '中文',
    'home.createBtn': '创建房间',
    'home.creating': '创建中...',
    'home.recentRooms': '最近房间',
    'home.invitePrompt': '请向房主获取邀请链接或扫描桌面二维码加入牌局。',
    'home.adminLogin': '房主 / 管理员登录',
    'join.checking': '正在验证邀请链接...',
    'join.invitedTitle': '受邀加入牌局',
    'join.invitedSub': '点击下方加入房间并查看实时账本。',
    'join.openBtn': '进入房间',
    'join.opening': '进入中...',
    'join.invalidTitle': '邀请链接无效',
    'join.invalidSub': '此链接可能已被房主重置或停用。',
    'join.archivedTitle': '房间已归档',
    'join.archivedSub': '房主已将此牌局归档。',
    'join.backHome': '返回首页',
    'identity.whoAreYou': '选择你的名字或作为新玩家加入（用于记录操作人）',
    'identity.selectPlayer': '已有玩家',
    'identity.orJoinNew': '或作为新玩家加入',
    'identity.yourName': '你的昵称',
    'identity.paymentHandle': '收款账号（可选，如 Venmo / Zelle）',
    'identity.joinAs': '以 {name} 加入',
    'identity.lockedHint': '房主已锁定名单，请从上方选择你的名字。',
    'room.live': '实时',
    'room.polling': '同步中',
    'room.share': '分享 / 二维码',
    'room.addPlayer': '添加玩家',
    'room.seatAndBuyIn': '入座并买入',
    'room.reopenTable': '重新开局',
    'room.finalizeClose': '确认并关房',
    'room.pendingTitle': '待审批买入',
    'room.approve': '批准',
    'room.reject': '拒绝',
    'room.summaryTitle': '实时账本',
    'room.scoreboardTitle': '积分榜',
    'room.logRound': '记录第 {n} 局',
    'room.roundHistory': '每局记录',
    'room.lastRound': '上局',
    'room.totalPts': '总分',
    'room.player': '玩家',
    'room.buyIn': '总买入',
    'room.cashOut': '结账筹码',
    'room.netPl': '净盈亏',
    'room.customAdd': '自定义',
    'room.autoFill': '自动填入 {amount}',
    'room.cashOutHint': '牌局结束时在「结账筹码」中填入每位玩家的剩余筹码，系统将自动生成结算方案。',
    'room.scoreNeedPlayers': '请先在下方添加至少 2 名玩家，即可开始逐局计分。',
    'room.evenSplit': '全员平摊',
    'room.propWinners': '按赢家比例分摊',
    'room.manualAdj': '手动调整',
    'room.settlementTitle': '最少转账结算方案',
    'room.copyChat': '复制群聊战报',
    'room.copied': '已复制！',
    'room.auditTitle': '流水与操作日志',
    'room.delete': '删除',
    'round.allPay': '单人赢',
    'round.allPayHint': '选择 1 位赢家，输入其余每位玩家需支付的分数（可统一或分别填写）。',
    'round.oneOnOne': '一对一',
    'round.oneOnOneHint': '1 位输家直接付给 1 位赢家（如麻将点炮）。',
    'round.custom': '自定义分数',
    'round.customHint': '输入每位玩家的正负分，留空最后 1 位可自动配平为 0。',
    'round.save': '保存本局',
    'common.cancel': '取消',
    'common.confirm': '确认',
    'common.save': '保存',
    'common.close': '关闭',
  },
};

const STORAGE_KEY = 'gameledger_lang';

function getStoredLang() {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return v === 'zh' || v === 'en' ? v : null;
  } catch {
    return null;
  }
}

const I18nContext = createContext({ lang: 'zh', setLang: () => {}, applyDefaultLang: () => {}, t: (k) => k });

export function I18nProvider({ children }) {
  const [lang, setLangState] = useState(() => getStoredLang() || 'zh');

  const setLang = useCallback((next) => {
    setLangState((prev) => {
      const resolved = typeof next === 'function' ? next(prev) : next;
      const finalLang = resolved === 'en' ? 'en' : 'zh';
      try {
        localStorage.setItem(STORAGE_KEY, finalLang);
      } catch { /* ignore */ }
      return finalLang;
    });
  }, []);

  const applyDefaultLang = useCallback((roomDefaultLang) => {
    if (getStoredLang()) return;
    if (roomDefaultLang === 'en' || roomDefaultLang === 'zh') {
      setLangState(roomDefaultLang);
    }
  }, []);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
    }
  }, [lang]);

  const t = (key, vars = {}) => {
    const str = DICT[lang]?.[key] ?? DICT.en[key] ?? key;
    return str.replace(/\{(\w+)\}/g, (_, k) => (vars[k] !== undefined ? String(vars[k]) : `{${k}}`));
  };

  return (
    <I18nContext.Provider value={{ lang, setLang, applyDefaultLang, t }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n() {
  return useContext(I18nContext);
}
