import { db, hashToken, nowIso } from './db.js';
import { config } from './config.js';

export class HttpError extends Error {
  constructor(status, message, details = null) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export function parseCookies(header = '') {
  const cookies = {};
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    try {
      cookies[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      // Ignore malformed cookies; authentication will simply fail.
    }
  }
  return cookies;
}

export function sessionCookie(token, maxAge = config.sessionDays * 86400) {
  const parts = [
    `screening_session=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ];
  if (config.cookieSecure) parts.push('Secure');
  return parts.join('; ');
}

export function publicUser(user) {
  if (!user) return null;
  return {
    id: Number(user.id),
    username: user.username,
    displayName: user.display_name,
    role: user.role,
    status: user.status,
    createdAt: user.created_at,
  };
}

export function requireAuth(req, _res, next) {
  const token = parseCookies(req.headers.cookie).screening_session;
  if (!token) return next(new HttpError(401, '请先登录'));
  const session = db.prepare(`
    SELECT s.id AS session_id, s.expires_at, u.*
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.id = ?
  `).get(hashToken(token));
  if (!session || session.expires_at <= nowIso() || session.status !== 'active') {
    return next(new HttpError(401, '登录已失效，请重新登录'));
  }
  req.user = session;
  req.sessionToken = token;
  next();
}

export function requireAdmin(req, _res, next) {
  if (req.user.role !== 'admin') return next(new HttpError(403, '仅管理员可以执行此操作'));
  next();
}

export function cleanText(value, max = 1000) {
  return String(value ?? '').trim().slice(0, max);
}

export function requiredText(value, label, max = 1000) {
  const text = cleanText(value, max);
  if (!text) throw new HttpError(400, `请填写${label}`);
  return text;
}

export function optionalInt(value, label, { min = null, max = null, fallback = null } = {}) {
  if (value === '' || value === null || value === undefined) return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) throw new HttpError(400, `${label}格式不正确`);
  if (min !== null && number < min) throw new HttpError(400, `${label}不能小于 ${min}`);
  if (max !== null && number > max) throw new HttpError(400, `${label}不能大于 ${max}`);
  return Math.trunc(number);
}

export function idParam(value, label = '记录') {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, `${label} ID 无效`);
  return id;
}

const validUrl = (value) => {
  if (!value) return '';
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new HttpError(400, '请输入完整的 http(s) 链接');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new HttpError(400, '链接仅支持 http 或 https 地址');
  }
  return url.toString();
};

export function optionalUrl(value, label = '链接') {
  try {
    return validUrl(cleanText(value, 4000));
  } catch (error) {
    if (error instanceof HttpError) throw new HttpError(400, `${label}格式不正确，请包含 http:// 或 https://`);
    throw error;
  }
}

export function stringArray(value) {
  if (Array.isArray(value)) return [...new Set(value.map((item) => cleanText(item, 40)).filter(Boolean))].slice(0, 20);
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) return stringArray(parsed);
    } catch {
      return [...new Set(value.split(/[,，、#\s]+/).map((item) => cleanText(item, 40)).filter(Boolean))].slice(0, 20);
    }
  }
  return [];
}

export function enumValue(value, allowed, fallback, label = '状态') {
  const result = value || fallback;
  if (!allowed.includes(result)) throw new HttpError(400, `${label}不正确`);
  return result;
}

export function parseJsonArray(value, fallback = []) {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export function ensureTitle(titleId) {
  const title = db.prepare('SELECT * FROM titles WHERE id = ?').get(titleId);
  if (!title) throw new HttpError(404, '作品不存在或已删除');
  return title;
}

export function ensureEpisode(episodeId) {
  const episode = db.prepare(`
    SELECT e.*, t.name AS title_name, t.kind AS title_kind
    FROM episodes e JOIN titles t ON t.id = e.title_id
    WHERE e.id = ?
  `).get(episodeId);
  if (!episode) throw new HttpError(404, '分集不存在或已删除');
  return episode;
}

export function ensureVersion(versionId, episodeId) {
  if (versionId === null || versionId === undefined || versionId === '') return null;
  const version = db.prepare('SELECT * FROM versions WHERE id = ?').get(Number(versionId));
  if (!version || Number(version.episode_id) !== Number(episodeId)) {
    throw new HttpError(400, '所选片源版本不属于这一分集');
  }
  return Number(version.id);
}

export function ensureGroup(groupId) {
  if (!groupId) return null;
  const group = db.prepare('SELECT id FROM title_groups WHERE id = ?').get(Number(groupId));
  if (!group) throw new HttpError(400, '所选字幕组/发布者不存在');
  return Number(group.id);
}

export function resolveGroupId(groupId, groupName) {
  if (groupId) return ensureGroup(groupId);
  const name = cleanText(groupName, 120);
  if (!name) return null;
  const existing = db.prepare('SELECT id FROM title_groups WHERE name = ? COLLATE NOCASE').get(name);
  if (existing) return Number(existing.id);
  const result = db.prepare('INSERT INTO title_groups (name, created_at) VALUES (?, ?)').run(name, nowIso());
  return Number(result.lastInsertRowid);
}
