import crypto from 'crypto';
import { jwtVerify, SignJWT } from 'jose';

export const COOKIE_NAME = 'johnzhong_session';
export const ACCESS_COOKIE_NAME = 'gameledger_access';
export const MAX_ACCESS_ROOMS = 25;
export const ACCESS_COOKIE_MAX_AGE = 180 * 24 * 60 * 60; // 180 days

export const AUTH_SERVICE = process.env.AUTH_SERVICE || 'https://auth.johnzhong.win';

function getAuthSecretString() {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error('AUTH_SECRET env var is required');
  return secret;
}

export function getJwtSecret() {
  return new TextEncoder().encode(getAuthSecretString());
}

export function getAccessSecret() {
  return crypto.createHmac('sha256', getAuthSecretString()).update('gameledger_access_v1').digest();
}

export function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader) return cookies;
  cookieHeader.split(';').forEach((c) => {
    const [key, ...rest] = c.trim().split('=');
    if (key) cookies[key] = rest.join('=');
  });
  return cookies;
}

export async function verifySession(token) {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, getJwtSecret(), { algorithms: ['HS256'] });
    return { username: payload.username, role: payload.role };
  } catch {
    return null;
  }
}

export function isMaster(user) {
  return Boolean(user && user.role === 'admin');
}

export function isAdminCapable(user) {
  return Boolean(user && (user.role === 'admin' || user.role === 'group_admin'));
}

export async function getSessionUser(req) {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[COOKIE_NAME];
  if (!token) return null;
  return verifySession(token);
}

export function sanitizeAccessMap(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof k === 'string' && k.length > 0 && Number.isInteger(v) && v >= 1) {
      out[k] = v;
    }
  }
  return out;
}

export function mergeRoomAccessMap(existingMap, roomId, accessVersion) {
  const clean = sanitizeAccessMap(existingMap);
  delete clean[roomId];
  clean[roomId] = accessVersion;
  const entries = Object.entries(clean);
  if (entries.length > MAX_ACCESS_ROOMS) {
    return Object.fromEntries(entries.slice(entries.length - MAX_ACCESS_ROOMS));
  }
  return clean;
}

export async function signRoomAccessCookie(roomsMap) {
  const g = sanitizeAccessMap(roomsMap);
  return new SignJWT({ typ: 'room_access', g })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('180d')
    .sign(getAccessSecret());
}

export async function verifyRoomAccessCookie(token) {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, getAccessSecret(), { algorithms: ['HS256'] });
    if (payload?.typ !== 'room_access') return null;
    if (!payload.g || typeof payload.g !== 'object' || Array.isArray(payload.g)) return null;
    return sanitizeAccessMap(payload.g);
  } catch {
    return null;
  }
}

export function buildAccessCookieHeader(req, token) {
  const isSecure = Boolean(
    req.secure ||
    req.headers['x-forwarded-proto'] === 'https' ||
    process.env.NODE_ENV === 'production'
  );
  const parts = [
    `${ACCESS_COOKIE_NAME}=${token}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${ACCESS_COOKIE_MAX_AGE}`,
  ];
  if (isSecure) parts.push('Secure');
  return parts.join('; ');
}

export function requireAuth(req, res, next) {
  getSessionUser(req)
    .then((user) => {
      if (!user) {
        return res.status(401).json({ error: 'Authentication required', authUrl: `${AUTH_SERVICE}/login` });
      }
      req.user = user;
      next();
    })
    .catch(() => {
      res.status(401).json({ error: 'Authentication required', authUrl: `${AUTH_SERVICE}/login` });
    });
}

export function requireAdminCapable(req, res, next) {
  getSessionUser(req)
    .then((user) => {
      if (!user) {
        return res.status(401).json({ error: 'Authentication required', authUrl: `${AUTH_SERVICE}/login` });
      }
      if (!isAdminCapable(user)) {
        return res.status(403).json({ error: 'Admin access required' });
      }
      req.user = user;
      next();
    })
    .catch(() => {
      res.status(401).json({ error: 'Authentication required', authUrl: `${AUTH_SERVICE}/login` });
    });
}
