import fs from 'node:fs';
import { randomBytes, scryptSync, timingSafeEqual, createHmac } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';

fs.mkdirSync(config.dataDir, { recursive: true });
fs.mkdirSync(config.subtitleDir, { recursive: true });

export const db = new DatabaseSync(config.dbPath);
db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('admin','member')),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','disabled')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  user_agent TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS invites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('admin','member')),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  expires_at TEXT NOT NULL,
  used_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS title_groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS titles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  original_name TEXT NOT NULL DEFAULT '',
  aliases TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'other' CHECK(kind IN ('movie','series','variety','other')),
  year INTEGER,
  region TEXT NOT NULL DEFAULT '',
  language TEXT NOT NULL DEFAULT '',
  genres TEXT NOT NULL DEFAULT '[]',
  tags TEXT NOT NULL DEFAULT '[]',
  overview TEXT NOT NULL DEFAULT '',
  poster_url TEXT NOT NULL DEFAULT '',
  airing_status TEXT NOT NULL DEFAULT 'unknown' CHECK(airing_status IN ('ongoing','completed','unknown')),
  added_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_titles_name ON titles(name);
CREATE INDEX IF NOT EXISTS idx_titles_kind ON titles(kind);
CREATE INDEX IF NOT EXISTS idx_titles_updated ON titles(updated_at);

CREATE TABLE IF NOT EXISTS episodes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title_id INTEGER NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
  season_number INTEGER NOT NULL DEFAULT 1,
  episode_number REAL,
  air_date TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  duration INTEGER,
  overview TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_episodes_title ON episodes(title_id);
CREATE INDEX IF NOT EXISTS idx_episodes_airdate ON episodes(air_date);

CREATE TABLE IF NOT EXISTS versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT '默认版本',
  quality TEXT NOT NULL DEFAULT '',
  duration INTEGER,
  note TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_versions_episode ON versions(episode_id);

CREATE TABLE IF NOT EXISTS sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
  version_id INTEGER REFERENCES versions(id) ON DELETE SET NULL,
  platform TEXT NOT NULL DEFAULT 'other' CHECK(platform IN ('weibo','bilibili','netdisk','direct','other')),
  url TEXT NOT NULL,
  extract_code TEXT NOT NULL DEFAULT '',
  archive_password TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'unknown' CHECK(status IN ('unknown','valid','dead','review')),
  quality TEXT NOT NULL DEFAULT '',
  group_id INTEGER REFERENCES title_groups(id) ON DELETE SET NULL,
  publisher TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  last_checked_at TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sources_episode ON sources(episode_id);
CREATE INDEX IF NOT EXISTS idx_sources_status ON sources(status);
CREATE INDEX IF NOT EXISTS idx_sources_group ON sources(group_id);

CREATE TABLE IF NOT EXISTS subtitles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
  version_id INTEGER REFERENCES versions(id) ON DELETE SET NULL,
  group_id INTEGER REFERENCES title_groups(id) ON DELETE SET NULL,
  language TEXT NOT NULL DEFAULT 'zh-CN',
  variant TEXT NOT NULL DEFAULT 'unknown' CHECK(variant IN ('simplified','traditional','unknown')),
  format TEXT NOT NULL DEFAULT 'srt',
  is_embedded INTEGER NOT NULL DEFAULT 0,
  file_name TEXT NOT NULL DEFAULT '',
  stored_name TEXT,
  mime_type TEXT NOT NULL DEFAULT '',
  size INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  is_default INTEGER NOT NULL DEFAULT 0,
  uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_subtitles_episode ON subtitles(episode_id);
CREATE INDEX IF NOT EXISTS idx_subtitles_group ON subtitles(group_id);
CREATE INDEX IF NOT EXISTS idx_subtitles_language ON subtitles(language);

CREATE TABLE IF NOT EXISTS user_titles (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title_id INTEGER NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
  watch_status TEXT NOT NULL DEFAULT 'want' CHECK(watch_status IN ('want','watching','completed','on_hold','dropped')),
  is_favorite INTEGER NOT NULL DEFAULT 0,
  rating INTEGER CHECK(rating IS NULL OR rating BETWEEN 1 AND 10),
  private_note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(user_id, title_id)
);
CREATE INDEX IF NOT EXISTS idx_user_titles_status ON user_titles(user_id, watch_status);

CREATE TABLE IF NOT EXISTS progress (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'unwatched' CHECK(status IN ('unwatched','watching','watched')),
  position_seconds REAL NOT NULL DEFAULT 0,
  duration_seconds REAL NOT NULL DEFAULT 0,
  last_source_id INTEGER REFERENCES sources(id) ON DELETE SET NULL,
  last_netdisk_fid TEXT NOT NULL DEFAULT '',
  last_subtitle_id INTEGER REFERENCES subtitles(id) ON DELETE SET NULL,
  manually_completed INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(user_id, episode_id)
);
CREATE INDEX IF NOT EXISTS idx_progress_recent ON progress(user_id, updated_at);

CREATE TABLE IF NOT EXISTS activity_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  summary TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_activity_created ON activity_logs(created_at DESC);

CREATE TABLE IF NOT EXISTS parsers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  url_template TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_parsers_enabled ON parsers(enabled, sort_order);
`);

// 旧库增量迁移：记住用户在多文件网盘分享中最后选择的文件。
const progressColumns = db.prepare('PRAGMA table_info(progress)').all();
if (!progressColumns.some((column) => column.name === 'last_netdisk_fid')) {
  db.exec("ALTER TABLE progress ADD COLUMN last_netdisk_fid TEXT NOT NULL DEFAULT ''");
}

// 多文件网盘分享按“用户 + 来源 + 文件”分别记住播放位置。
db.exec(`
CREATE TABLE IF NOT EXISTS netdisk_progress (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  episode_id INTEGER NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
  source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  fid TEXT NOT NULL,
  position_seconds REAL NOT NULL DEFAULT 0,
  duration_seconds REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(user_id, source_id, fid)
);
CREATE INDEX IF NOT EXISTS idx_netdisk_progress_episode ON netdisk_progress(user_id, episode_id);
`);

export function nowIso() {
  return new Date().toISOString();
}

export function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password, stored) {
  const [algorithm, salt, expected] = String(stored || '').split('$');
  if (algorithm !== 'scrypt' || !salt || !expected) return false;
  const actual = scryptSync(password, salt, 64);
  const expectedBuffer = Buffer.from(expected, 'hex');
  return expectedBuffer.length === actual.length && timingSafeEqual(actual, expectedBuffer);
}

export function hashToken(token) {
  return createHmac('sha256', config.sessionSecret).update(token).digest('hex');
}

export function createSession(userId, userAgent = '') {
  const token = randomBytes(32).toString('base64url');
  const createdAt = nowIso();
  const expiresAt = new Date(Date.now() + config.sessionDays * 86400000).toISOString();
  db.prepare('INSERT INTO sessions (id, user_id, expires_at, created_at, user_agent) VALUES (?, ?, ?, ?, ?)')
    .run(hashToken(token), userId, expiresAt, createdAt, String(userAgent).slice(0, 300));
  return { token, expiresAt };
}

export function logActivity(userId, action, entityType, entityId, summary = '') {
  db.prepare(`INSERT INTO activity_logs (user_id, action, entity_type, entity_id, summary, created_at)
              VALUES (?, ?, ?, ?, ?, ?)`)
    .run(userId, action, entityType, String(entityId ?? ''), summary.slice(0, 500), nowIso());
}

if (config.isProduction) {
  const defaultAdmin = db.prepare("SELECT password_hash FROM users WHERE username = 'admin' COLLATE NOCASE AND role = 'admin'").get();
  if (defaultAdmin && verifyPassword('admin123', defaultAdmin.password_hash)) {
    throw new Error('生产环境不能继续使用默认管理员密码 admin123；请先在开发模式登录并修改密码，或通过 ADMIN_PASSWORD 初始化新库。');
  }
}

const userCount = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
if (Number(userCount) === 0) {
  const username = process.env.ADMIN_USERNAME || 'admin';
  const password = process.env.ADMIN_PASSWORD || (config.isProduction ? randomBytes(18).toString('base64url') : 'admin123');
  const timestamp = nowIso();
  db.prepare(`INSERT INTO users (username, display_name, password_hash, role, status, created_at, updated_at)
              VALUES (?, ?, ?, 'admin', 'active', ?, ?)`)
    .run(username, '管理员', hashPassword(password), timestamp, timestamp);
  if (!process.env.ADMIN_PASSWORD) {
    console.log('\n[初始化] 已创建管理员账号');
    console.log(`用户名: ${username}`);
    console.log(`密码: ${password}`);
    console.log('请登录后立即在个人中心修改密码。\n');
  } else {
    console.log(`[初始化] 已根据环境变量创建管理员: ${username}`);
  }
}

db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(nowIso());
