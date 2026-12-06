import express from 'express';
import { randomBytes } from 'node:crypto';
import { db, verifyPassword, hashPassword, nowIso, hashToken, createSession, logActivity } from '../db.js';
import {
  HttpError, requireAuth, requireAdmin, publicUser, cleanText, requiredText,
  idParam, parseCookies, sessionCookie,
} from '../auth.js';

const router = express.Router();

router.post('/login', (req, res) => {
  const username = requiredText(req.body.username, '用户名', 80);
  const password = requiredText(req.body.password, '密码', 300);
  const user = db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(username);
  if (!user || !verifyPassword(password, user.password_hash)) {
    throw new HttpError(401, '用户名或密码不正确');
  }
  if (user.status !== 'active') throw new HttpError(403, '账号已停用，请联系管理员');
  const { token, expiresAt } = createSession(user.id, req.get('user-agent'));
  res.setHeader('Set-Cookie', sessionCookie(token));
  res.json({ user: publicUser(user), expiresAt });
});

router.post('/logout', (req, res) => {
  const token = parseCookies(req.headers.cookie).screening_session;
  if (token) db.prepare('DELETE FROM sessions WHERE id = ?').run(hashToken(token));
  res.setHeader('Set-Cookie', sessionCookie('', 0));
  res.status(204).end();
});

router.get('/me', requireAuth, (req, res) => {
  res.json({ user: publicUser(req.user) });
});

router.post('/change-password', requireAuth, (req, res) => {
  const current = requiredText(req.body.currentPassword, '当前密码', 300);
  const next = requiredText(req.body.newPassword, '新密码', 300);
  if (next.length < 10) throw new HttpError(400, '新密码至少需要 10 个字符');
  if (!verifyPassword(current, req.user.password_hash)) throw new HttpError(400, '当前密码不正确');
  if (current === next) throw new HttpError(400, '新密码不能与当前密码相同');
  db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?')
    .run(hashPassword(next), nowIso(), req.user.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(req.user.id, hashToken(req.sessionToken));
  logActivity(req.user.id, 'change_password', 'user', req.user.id, '修改登录密码');
  res.json({ ok: true });
});

router.get('/users', requireAuth, (req, res) => {
  const users = db.prepare(`
    SELECT u.*,
      (SELECT COUNT(*) FROM progress p WHERE p.user_id = u.id AND p.status = 'watched') AS watched_episodes
    FROM users u ORDER BY u.created_at
  `).all().map((user) => ({ ...publicUser(user), watchedEpisodes: Number(user.watched_episodes) }));
  res.json({ users });
});

router.post('/invites', requireAuth, requireAdmin, (req, res) => {
  const role = req.body.role === 'admin' ? 'admin' : 'member';
  const expiresInDays = Math.min(30, Math.max(1, Number(req.body.expiresInDays) || 7));
  const token = randomBytes(32).toString('base64url');
  const createdAt = nowIso();
  const expiresAt = new Date(Date.now() + expiresInDays * 86400000).toISOString();
  const result = db.prepare(`
    INSERT INTO invites (token_hash, role, created_by, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(hashToken(token), role, req.user.id, expiresAt, createdAt);
  logActivity(req.user.id, 'create_invite', 'invite', result.lastInsertRowid, `创建${role === 'admin' ? '管理员' : '成员'}邀请`);
  res.status(201).json({
    invite: {
      id: Number(result.lastInsertRowid), role, expiresAt,
      invitePath: `/invite/${token}`,
      inviteUrl: `${process.env.PUBLIC_APP_URL || `${req.protocol}://${req.get('host')}`}/invite/${token}`,
    },
  });
});

router.get('/invites', requireAuth, requireAdmin, (req, res) => {
  const invites = db.prepare(`
    SELECT i.id, i.role, i.expires_at, i.used_at, i.created_at,
      u.display_name AS used_by_name
    FROM invites i LEFT JOIN users u ON u.id = i.used_by
    ORDER BY i.created_at DESC LIMIT 100
  `).all().map((invite) => ({
    id: invite.id, role: invite.role, expiresAt: invite.expires_at,
    usedAt: invite.used_at, usedByName: invite.used_by_name, createdAt: invite.created_at,
  }));
  res.json({ invites });
});

router.get('/invites/:token', (req, res) => {
  const invite = db.prepare('SELECT role, expires_at, used_at FROM invites WHERE token_hash = ?')
    .get(hashToken(req.params.token));
  if (!invite) throw new HttpError(404, '邀请链接无效');
  if (invite.used_at) throw new HttpError(400, '邀请链接已被使用');
  if (invite.expires_at <= nowIso()) throw new HttpError(400, '邀请链接已过期');
  res.json({ role: invite.role, expiresAt: invite.expires_at });
});

router.post('/invites/:token/accept', (req, res) => {
  const tokenHash = hashToken(req.params.token);
  const invite = db.prepare('SELECT * FROM invites WHERE token_hash = ?').get(tokenHash);
  if (!invite) throw new HttpError(404, '邀请链接无效');
  if (invite.used_at) throw new HttpError(400, '邀请链接已被使用');
  if (invite.expires_at <= nowIso()) throw new HttpError(400, '邀请链接已过期');
  const username = requiredText(req.body.username, '用户名', 80);
  if (!/^[\p{L}\p{N}_.-]{2,80}$/u.test(username)) {
    throw new HttpError(400, '用户名需为 2–80 个字符，可使用文字、数字、点、下划线或短横线');
  }
  const displayName = cleanText(req.body.displayName, 60) || username;
  const password = requiredText(req.body.password, '密码', 300);
  if (password.length < 10) throw new HttpError(400, '密码至少需要 10 个字符');
  if (db.prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE').get(username)) {
    throw new HttpError(409, '该用户名已被使用');
  }
  const timestamp = nowIso();
  let userId;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (invite.used_at) throw new HttpError(400, '邀请链接已被使用');
    const result = db.prepare(`
      INSERT INTO users (username, display_name, password_hash, role, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'active', ?, ?)
    `).run(username, displayName, hashPassword(password), invite.role, timestamp, timestamp);
    userId = Number(result.lastInsertRowid);
    const claimed = db.prepare(`
      UPDATE invites SET used_by = ?, used_at = ? WHERE id = ? AND used_at IS NULL
    `).run(userId, timestamp, invite.id);
    if (claimed.changes !== 1) throw new HttpError(400, '邀请链接已被使用');
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  const session = createSession(userId, req.get('user-agent'));
  res.setHeader('Set-Cookie', sessionCookie(session.token));
  logActivity(userId, 'accept_invite', 'user', userId, `${displayName} 加入片库`);
  res.status(201).json({ user: publicUser(user) });
});

router.patch('/users/:id', requireAuth, requireAdmin, (req, res) => {
  const userId = idParam(req.params.id, '用户');
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!user) throw new HttpError(404, '用户不存在');
  const role = req.body.role === undefined ? user.role : enumRole(req.body.role);
  const status = req.body.status === undefined ? user.status : req.body.status;
  if (!['active', 'disabled'].includes(status)) throw new HttpError(400, '账号状态不正确');
  if (userId === req.user.id && (role !== 'admin' || status !== 'active')) {
    throw new HttpError(400, '不能停用或降级当前登录的管理员账号');
  }
  if (user.role === 'admin' && (role !== 'admin' || status !== 'active')) {
    const activeAdmins = db.prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin' AND status = 'active'").get().count;
    if (Number(activeAdmins) <= 1) throw new HttpError(400, '片库必须保留至少一名有效管理员');
  }
  const displayName = req.body.displayName === undefined ? user.display_name : requiredText(req.body.displayName, '显示名称', 60);
  db.prepare('UPDATE users SET role = ?, status = ?, display_name = ?, updated_at = ? WHERE id = ?')
    .run(role, status, displayName, nowIso(), userId);
  if (status === 'disabled') db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  logActivity(req.user.id, 'update_user', 'user', userId, `更新成员 ${user.username} 的状态/权限`);
  res.json({ user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(userId)) });
});

function enumRole(role) {
  if (!['admin', 'member'].includes(role)) throw new HttpError(400, '成员角色不正确');
  return role;
}

export default router;
