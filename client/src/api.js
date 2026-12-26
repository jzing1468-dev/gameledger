export const API_BASE = '/api/v1';
export const AUTH_SERVICE =
  import.meta.env.VITE_AUTH_SERVICE ||
  (typeof window !== 'undefined' && window.location.hostname.endsWith('.johnzhong.win')
    ? 'https://auth.johnzhong.win'
    : '/auth');

export function getRecentRooms() {
  try {
    return JSON.parse(localStorage.getItem('gameledger_rooms') || '[]');
  } catch {
    return [];
  }
}

export function saveRecentRoom(room) {
  if (!room?.code) return;
  const list = getRecentRooms().filter((r) => r.code !== room.code);
  list.unshift({
    code: room.code,
    name: room.name || room.code,
    game_type: room.game_type || 'POKER',
    ledger_mode: room.ledger_mode || 'STACK',
  });
  localStorage.setItem('gameledger_rooms', JSON.stringify(list.slice(0, 8)));
}

export function removeRecentRoom(code) {
  const list = getRecentRooms().filter((r) => r.code !== code);
  localStorage.setItem('gameledger_rooms', JSON.stringify(list));
}

export function getSelectedPlayer(roomCode) {
  try {
    const map = JSON.parse(localStorage.getItem('gameledger_actors') || '{}');
    return map[roomCode] || null;
  } catch {
    return null;
  }
}

export function setSelectedPlayer(roomCode, player) {
  const map = JSON.parse(localStorage.getItem('gameledger_actors') || '{}');
  map[roomCode] = { id: player.id, name: player.name, color: player.color };
  localStorage.setItem('gameledger_actors', JSON.stringify(map));
}

export function clearSelectedPlayer(roomCode) {
  const map = JSON.parse(localStorage.getItem('gameledger_actors') || '{}');
  delete map[roomCode];
  localStorage.setItem('gameledger_actors', JSON.stringify(map));
}

const ME_TTL_MS = 30_000;
const ME_UNAUTH_TTL_MS = 15_000;
let meInFlight = null;
let meCache = null; // { ok: true, value } | { ok: false, error }
let meCachedAt = 0;
let meEpoch = 0;

export function invalidateMeCache() {
  meEpoch += 1;
  meInFlight = null;
  meCache = null;
  meCachedAt = 0;
}

export function clearAuthState() {
  invalidateMeCache();
  localStorage.removeItem('gameledger_actors');
}

async function request(url, options = {}) {
  const { headers: customHeaders, ...rest } = options;
  const res = await fetch(`${API_BASE}${url}`, {
    headers: { 'Content-Type': 'application/json', ...customHeaders },
    credentials: 'include',
    ...rest,
  });
  let data = null;
  try {
    data = await res.json();
  } catch { /* non-JSON */ }
  if (!res.ok) {
    const err = new Error((data && data.error) || `HTTP ${res.status}`);
    err.status = res.status;
    if (data) err.body = data;
    throw err;
  }
  return data;
}

function playerRequest(code, url, options = {}) {
  const actor = getSelectedPlayer(code);
  const headers = { ...options.headers };
  if (actor?.id) headers['X-Player-Id'] = actor.id;
  return request(url, { ...options, headers });
}

export const api = {
  me: ({ force = false } = {}) => {
    const now = Date.now();
    if (force) {
      meEpoch += 1;
      meInFlight = null;
      meCache = null;
      meCachedAt = 0;
    } else if (meCache !== null) {
      const ttl = meCache.ok ? ME_TTL_MS : ME_UNAUTH_TTL_MS;
      if (now - meCachedAt < ttl) {
        return meCache.ok ? Promise.resolve(meCache.value) : Promise.reject(meCache.error);
      }
    }
    if (!force && meInFlight) return meInFlight;
    const reqEpoch = meEpoch;
    const p = request('/auth/me').then(
      (value) => {
        if (reqEpoch === meEpoch) {
          meCache = { ok: true, value };
          meCachedAt = Date.now();
        }
        return value;
      },
      (error) => {
        if (reqEpoch === meEpoch) {
          meCache = { ok: false, error };
          meCachedAt = Date.now();
        }
        throw error;
      }
    ).finally(() => {
      if (meInFlight === p) meInFlight = null;
    });
    meInFlight = p;
    return p;
  },
  logout: () => {
    invalidateMeCache();
    return request('/auth/logout', { method: 'POST' });
  },

  getRoomsSummary: (codes) => request(`/rooms-summary?codes=${encodeURIComponent(codes.join(','))}`),

  adminRooms: () => request('/admin/rooms'),
  createRoom: (data) => request('/rooms', { method: 'POST', body: JSON.stringify(data) }),
  getRoom: (code, { includeAudit = true } = {}) =>
    request(`/rooms/${code}${includeAudit ? '' : '?include_audit=0'}`),
  getAuditLog: (code, limit = 50) => request(`/rooms/${code}/audit?limit=${limit}`),
  updateRoomSettings: (code, data) => request(`/rooms/${code}/settings`, { method: 'PATCH', body: JSON.stringify(data) }),
  addCoHost: (code, username) => request(`/rooms/${code}/cohosts`, { method: 'POST', body: JSON.stringify({ username }) }),
  removeCoHost: (code, username) => request(`/rooms/${code}/cohosts/${encodeURIComponent(username)}`, { method: 'DELETE' }),
  rotateInvite: (code) => request(`/rooms/${code}/invite/rotate`, { method: 'POST' }),
  revokeAccess: (code) => request(`/rooms/${code}/access/revoke`, { method: 'POST' }),
  archiveRoom: (code) => request(`/rooms/${code}/archive`, { method: 'POST' }),
  reopenRoom: (code) => request(`/rooms/${code}/reopen`, { method: 'POST' }),
  deleteRoom: (code) => request(`/rooms/${code}`, { method: 'DELETE' }),

  getInviteStatus: (token) => request(`/invite/${encodeURIComponent(token)}/status`),
  redeemInvite: (token) => request(`/invite/${encodeURIComponent(token)}/redeem`, { method: 'POST' }),

  addPlayer: (code, data) => playerRequest(code, `/rooms/${code}/players`, { method: 'POST', body: JSON.stringify(data) }),
  updatePlayer: (code, id, data) => playerRequest(code, `/rooms/${code}/players/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deletePlayer: (code, id, force = false) =>
    request(`/rooms/${code}/players/${id}${force ? '?force=true' : ''}`, { method: 'DELETE' }),

  addEntry: (code, data) => playerRequest(code, `/rooms/${code}/entries`, { method: 'POST', body: JSON.stringify(data) }),
  updateEntry: (code, id, data) => request(`/rooms/${code}/entries/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteEntry: (code, id) => playerRequest(code, `/rooms/${code}/entries/${id}`, { method: 'DELETE' }),

  addRound: (code, data, { includeAudit = true } = {}) =>
    playerRequest(code, `/rooms/${code}/rounds${includeAudit ? '' : '?include_audit=0'}`, { method: 'POST', body: JSON.stringify(data) }),
  deleteRound: (code, roundId, { includeAudit = true } = {}) =>
    playerRequest(code, `/rooms/${code}/rounds/${encodeURIComponent(roundId)}${includeAudit ? '' : '?include_audit=0'}`, { method: 'DELETE' }),

  setRoomStatus: (code, status, { includeAudit = true } = {}) =>
    request(`/rooms/${code}/status${includeAudit ? '' : '?include_audit=0'}`, { method: 'POST', body: JSON.stringify({ status }) }),
  reconcile: (code, data, { includeAudit = true } = {}) =>
    playerRequest(code, `/rooms/${code}/reconcile${includeAudit ? '' : '?include_audit=0'}`, { method: 'POST', body: JSON.stringify(data) }),
};
