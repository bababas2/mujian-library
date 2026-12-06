import express from 'express';
import archiver from 'archiver';
import { db, nowIso, logActivity } from '../db.js';
import { HttpError, requireAuth, requireAdmin, requiredText, cleanText, idParam } from '../auth.js';
import {
  mapTitle, mapEpisode,
  titleSelect, episodeSelect,
} from '../serializers.js';
import { config } from '../config.js';
import fs from 'node:fs';
import path from 'node:path';

const router = express.Router();

function orderedEpisodes(titleId, userId) {
  return db.prepare(`${episodeSelect(userId)} WHERE e.title_id = ? ORDER BY e.season_number, e.episode_number NULLS LAST, e.air_date, e.id`).all(titleId);
}

function episodeLabel(episode) {
  if (episode.episode_number !== null) {
    return episode.title_kind === 'variety' ? `第 ${episode.episode_number} 期` : `第 ${episode.episode_number} 集`;
  }
  return episode.air_date || episode.title || '正片';
}

router.get('/dashboard', (req, res) => {
  const userId = req.user.id;
  const continueRows = db.prepare(`
    ${episodeSelect(userId)}
    WHERE p.status = 'watching' AND p.position_seconds > 0
    ORDER BY p.updated_at DESC LIMIT 12
  `).all();
  const continueWatching = continueRows.map((row) => ({
    ...mapEpisode(row),
    label: episodeLabel(row),
    progressPercent: row.duration_seconds > 0 ? Math.min(100, Math.round(row.position_seconds / row.duration_seconds * 100)) : 0,
  }));

  const recentTitles = db.prepare(`${titleSelect} ORDER BY t.updated_at DESC LIMIT 12`).all({ userId }).map(mapTitle);
  const watchlist = db.prepare(`${titleSelect} WHERE ut.watch_status IN ('want', 'watching', 'on_hold') ORDER BY ut.updated_at DESC LIMIT 12`).all({ userId }).map(mapTitle);
  const favorites = db.prepare(`${titleSelect} WHERE ut.is_favorite = 1 ORDER BY t.updated_at DESC LIMIT 12`).all({ userId }).map(mapTitle);

  const recentProgress = db.prepare(`
    SELECT e.title_id, MAX(p.updated_at) AS last_watched
    FROM progress p JOIN episodes e ON e.id = p.episode_id
    WHERE p.user_id = ? AND p.status IN ('watching', 'watched')
    GROUP BY e.title_id ORDER BY last_watched DESC LIMIT 8
  `).all(userId);
  const nextUp = [];
  for (const item of recentProgress) {
    const episodes = orderedEpisodes(item.title_id, userId);
    const next = episodes.find((episode) => episode.status !== 'watched');
    if (next) {
      nextUp.push({ ...mapEpisode(next), label: episodeLabel(next) });
    }
  }

  const stats = {
    titles: Number(db.prepare('SELECT COUNT(*) AS count FROM titles').get().count),
    episodes: Number(db.prepare('SELECT COUNT(*) AS count FROM episodes').get().count),
    sources: Number(db.prepare('SELECT COUNT(*) AS count FROM sources').get().count),
    deadSources: Number(db.prepare("SELECT COUNT(*) AS count FROM sources WHERE status = 'dead'").get().count),
    reviewSources: Number(db.prepare("SELECT COUNT(*) AS count FROM sources WHERE status = 'review'").get().count),
    subtitles: Number(db.prepare('SELECT COUNT(*) AS count FROM subtitles').get().count),
    watchedEpisodes: Number(db.prepare("SELECT COUNT(*) AS count FROM progress WHERE user_id = ? AND status = 'watched'").get(userId).count),
    favorites: Number(db.prepare('SELECT COUNT(*) AS count FROM user_titles WHERE user_id = ? AND is_favorite = 1').get(userId).count),
  };
  res.json({ continueWatching, nextUp, recentTitles, watchlist, favorites, stats });
});

router.get('/episode-options', (req, res) => {
  const episodes = db.prepare(`
    SELECT e.id, e.title_id, e.season_number, e.episode_number, e.title, e.air_date,
      t.name AS title_name, t.kind AS title_kind
    FROM episodes e JOIN titles t ON t.id = e.title_id
    ORDER BY t.name COLLATE NOCASE, e.season_number, e.episode_number NULLS LAST, e.air_date
  `).all().map((episode) => ({
    id: Number(episode.id), titleId: Number(episode.title_id), titleName: episode.title_name,
    titleKind: episode.title_kind, seasonNumber: episode.season_number,
    episodeNumber: episode.episode_number, title: episode.title, airDate: episode.air_date,
  }));
  const versions = db.prepare('SELECT * FROM versions ORDER BY id').all().map(mapVersionForOption);
  res.json({ episodes, versions });
});

function mapVersionForOption(version) {
  return {
    id: Number(version.id), episodeId: Number(version.episode_id),
    name: version.name, quality: version.quality,
  };
}

router.get('/groups', (req, res) => {
  const groups = db.prepare(`
    SELECT g.*,
      (SELECT COUNT(*) FROM sources s WHERE s.group_id = g.id) AS source_count,
      (SELECT COUNT(*) FROM subtitles sub WHERE sub.group_id = g.id) AS subtitle_count
    FROM title_groups g ORDER BY g.name COLLATE NOCASE
  `).all().map((group) => ({
    id: Number(group.id), name: group.name, note: group.note,
    sourceCount: Number(group.source_count), subtitleCount: Number(group.subtitle_count),
  }));
  res.json({ groups });
});

router.post('/groups', (req, res) => {
  const name = requiredText(req.body.name, '字幕组/发布者名称', 120);
  if (db.prepare('SELECT id FROM title_groups WHERE name = ? COLLATE NOCASE').get(name)) {
    throw new HttpError(409, '该字幕组/发布者已存在');
  }
  const result = db.prepare('INSERT INTO title_groups (name, note, created_at) VALUES (?, ?, ?)')
    .run(name, cleanText(req.body.note, 2000), nowIso());
  res.status(201).json({ group: { id: Number(result.lastInsertRowid), name, note: '', sourceCount: 0, subtitleCount: 0 } });
});

router.patch('/groups/:id', (req, res) => {
  const groupId = idParam(req.params.id, '字幕组');
  const group = db.prepare('SELECT * FROM title_groups WHERE id = ?').get(groupId);
  if (!group) throw new HttpError(404, '字幕组/发布者不存在');
  const name = req.body.name === undefined ? group.name : requiredText(req.body.name, '名称', 120);
  const duplicate = db.prepare('SELECT id FROM title_groups WHERE name = ? COLLATE NOCASE AND id != ?').get(name, groupId);
  if (duplicate) throw new HttpError(409, '已有同名字幕组/发布者');
  db.prepare('UPDATE title_groups SET name = ?, note = ? WHERE id = ?')
    .run(name, req.body.note === undefined ? group.note : cleanText(req.body.note, 2000), groupId);
  logActivity(req.user.id, 'update_group', 'group', groupId, name);
  res.json({ group: { id: groupId, name, note: group.note } });
});

router.delete('/groups/:id', requireAuth, requireAdmin, (req, res) => {
  const groupId = idParam(req.params.id, '字幕组');
  if (!db.prepare('SELECT id FROM title_groups WHERE id = ?').get(groupId)) throw new HttpError(404, '字幕组不存在');
  if (req.body.confirm !== true) throw new HttpError(409, '删除分组后，来源和字幕的分组关联会被移除；确认删除？');
  db.prepare('DELETE FROM title_groups WHERE id = ?').run(groupId);
  res.status(204).end();
});

router.get('/activity', requireAuth, requireAdmin, (req, res) => {
  const activities = db.prepare(`
    SELECT a.*, u.display_name FROM activity_logs a
    LEFT JOIN users u ON u.id = a.user_id
    ORDER BY a.created_at DESC LIMIT 200
  `).all().map((item) => ({
    id: item.id, action: item.action, entityType: item.entity_type,
    entityId: item.entity_id, summary: item.summary,
    userName: item.display_name || '已删除用户', createdAt: item.created_at,
  }));
  res.json({ activities });
});

function exportData(userId, isAdmin) {
  const titles = db.prepare('SELECT * FROM titles ORDER BY id').all();
  const episodes = db.prepare('SELECT * FROM episodes ORDER BY id').all();
  const versions = db.prepare('SELECT * FROM versions ORDER BY id').all();
  const sources = db.prepare('SELECT * FROM sources ORDER BY id').all();
  const subtitles = db.prepare('SELECT * FROM subtitles ORDER BY id').all().map((row) => ({
    ...row,
    stored_name: isAdmin ? row.stored_name : undefined,
  }));
  const userTitles = isAdmin
    ? db.prepare(`
      SELECT user_id, title_id, watch_status, is_favorite, created_at, updated_at
      FROM user_titles ORDER BY user_id, title_id
    `).all()
    : db.prepare('SELECT * FROM user_titles WHERE user_id = ? ORDER BY title_id').all(userId);
  const progress = isAdmin
    ? db.prepare('SELECT * FROM progress ORDER BY user_id, episode_id').all()
    : db.prepare('SELECT * FROM progress WHERE user_id = ? ORDER BY episode_id').all(userId);
  const users = isAdmin ? db.prepare('SELECT id, username, display_name, role, status, created_at FROM users ORDER BY id').all() : undefined;
  const groups = db.prepare('SELECT * FROM title_groups ORDER BY id').all();
  const parsers = isAdmin ? db.prepare('SELECT * FROM parsers ORDER BY id').all() : undefined;
  return {
    format: 'screening-room-backup',
    version: 1,
    exportedAt: nowIso(),
    scope: isAdmin ? 'full' : 'personal',
    users,
    groups,
    titles,
    episodes,
    versions,
    sources,
    subtitles,
    userTitles,
    progress,
    parsers,
  };
}

router.get('/export', (req, res) => {
  const isAdmin = req.user.role === 'admin';
  const data = exportData(req.user.id, isAdmin);
  logActivity(req.user.id, 'export_data', 'backup', null, isAdmin ? '导出完整 JSON 资料' : '导出个人 JSON 资料');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="screening-room-${isAdmin ? 'full' : 'personal'}-${new Date().toISOString().slice(0, 10)}.json"`);
  res.send(JSON.stringify(data, null, 2));
});

router.get('/backup', requireAuth, requireAdmin, (req, res) => {
  const data = exportData(req.user.id, true);
  const archive = archiver('zip', { zlib: { level: 6 } });
  const date = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="screening-room-backup-${date}.zip"`);
  archive.on('error', (error) => {
    console.error('备份失败:', error);
    if (!res.headersSent) res.status(500).json({ error: { message: '备份打包失败' } });
    else res.destroy(error);
  });
  archive.pipe(res);
  archive.append(JSON.stringify(data, null, 2), { name: 'library.json' });
  const subtitles = db.prepare('SELECT stored_name FROM subtitles WHERE stored_name IS NOT NULL').all();
  for (const subtitle of subtitles) {
    const filePath = path.join(config.subtitleDir, subtitle.stored_name);
    if (fs.existsSync(filePath)) archive.file(filePath, { name: `subtitles/${subtitle.stored_name}` });
  }
  logActivity(req.user.id, 'backup_files', 'backup', null, '导出完整 ZIP 备份');
  archive.finalize();
});

export default router;
