import express from 'express';
import { db, nowIso, logActivity } from '../db.js';
import {
  HttpError, requireAuth, requireAdmin, cleanText, optionalUrl, enumValue,
  idParam, ensureEpisode, ensureVersion, resolveGroupId,
} from '../auth.js';
import { mapSource, sourceSelect, sourcePlatformForUrl } from '../serializers.js';

const router = express.Router();
const platforms = ['weibo', 'bilibili', 'netdisk', 'direct', 'other'];
const statuses = ['unknown', 'valid', 'dead', 'review'];

function sourcePayload(body, episodeId, existing = null) {
  const url = body.url === undefined ? existing?.url : optionalUrl(body.url, '来源链接');
  if (!url) throw new HttpError(400, '请填写来源链接');
  const platform = body.platform === undefined
    ? existing?.platform
    : enumValue(body.platform, platforms, 'other', '来源平台');
  const status = body.status === undefined
    ? existing?.status || 'unknown'
    : enumValue(body.status, statuses, 'unknown', '来源状态');
  const statusChanged = status !== (existing?.status || 'unknown');
  const markChecked = body.lastCheckedAt !== undefined
    ? body.lastCheckedAt
    : statusChanged && body.markChecked !== false;
  const lastCheckedAt = markChecked === true || (statusChanged && body.lastCheckedAt !== null)
    ? nowIso()
    : body.lastCheckedAt === null ? null : existing?.last_checked_at || null;
  return {
    episodeId,
    versionId: body.versionId === undefined
      ? existing?.version_id || null
      : ensureVersion(body.versionId, episodeId),
    platform: sourcePlatformForUrl(url, platform),
    url,
    extractCode: body.extractCode === undefined ? existing?.extract_code || '' : cleanText(body.extractCode, 120),
    archivePassword: body.archivePassword === undefined ? existing?.archive_password || '' : cleanText(body.archivePassword, 120),
    status,
    quality: body.quality === undefined ? existing?.quality || '' : cleanText(body.quality, 80),
    groupId: body.groupId === undefined && body.groupName === undefined
      ? existing?.group_id || null
      : resolveGroupId(body.groupId, body.groupName),
    publisher: body.publisher === undefined ? existing?.publisher || '' : cleanText(body.publisher, 120),
    note: body.note === undefined ? existing?.note || '' : cleanText(body.note, 4000),
    lastCheckedAt,
  };
}

router.get('/', (req, res) => {
  const conditions = [];
  const params = {};
  if (statuses.includes(req.query.status) || req.query.status === 'all') {
    if (req.query.status !== 'all') {
      conditions.push('s.status = @status');
      params.status = req.query.status;
    }
  }
  if (platforms.includes(req.query.platform)) {
    conditions.push('s.platform = @platform');
    params.platform = req.query.platform;
  }
  if (req.query.q) {
    params.q = `%${cleanText(req.query.q, 200)}%`;
    conditions.push('(t.name LIKE @q OR s.note LIKE @q OR s.publisher LIKE @q OR g.name LIKE @q)');
  }
  const rows = db.prepare(`${sourceSelect} WHERE 1=1 ${conditions.length ? `AND ${conditions.join(' AND ')}` : ''} ORDER BY s.updated_at DESC LIMIT 300`).all(params);
  res.json({ sources: rows.map(mapSource) });
});

router.get('/:id', (req, res) => {
  const sourceId = idParam(req.params.id, '来源');
  const row = db.prepare(`${sourceSelect} WHERE s.id = ?`).get(sourceId);
  if (!row) throw new HttpError(404, '来源不存在');
  res.json({ source: mapSource(row) });
});

router.post('/episodes/:episodeId', (req, res) => {
  const episodeId = idParam(req.params.episodeId, '分集');
  ensureEpisode(episodeId);
  const data = sourcePayload(req.body, episodeId);
  const timestamp = nowIso();
  const result = db.prepare(`
    INSERT INTO sources (episode_id, version_id, platform, url, extract_code, archive_password,
      status, quality, group_id, publisher, note, last_checked_at, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    data.episodeId, data.versionId, data.platform, data.url, data.extractCode, data.archivePassword,
    data.status, data.quality, data.groupId, data.publisher, data.note, data.lastCheckedAt,
    req.user.id, timestamp, timestamp,
  );
  db.prepare('UPDATE titles SET updated_at = ? WHERE id = (SELECT title_id FROM episodes WHERE id = ?)').run(timestamp, episodeId);
  logActivity(req.user.id, 'create_source', 'source', result.lastInsertRowid, `添加${data.platform}来源`);
  const row = db.prepare(`${sourceSelect} WHERE s.id = ?`).get(result.lastInsertRowid);
  res.status(201).json({ source: mapSource(row) });
});

router.patch('/:id', (req, res) => {
  const sourceId = idParam(req.params.id, '来源');
  const existing = db.prepare('SELECT * FROM sources WHERE id = ?').get(sourceId);
  if (!existing) throw new HttpError(404, '来源不存在');
  const data = sourcePayload(req.body, existing.episode_id, existing);
  const timestamp = nowIso();
  db.prepare(`
    UPDATE sources SET version_id = ?, platform = ?, url = ?, extract_code = ?, archive_password = ?,
      status = ?, quality = ?, group_id = ?, publisher = ?, note = ?, last_checked_at = ?, updated_at = ?
    WHERE id = ?
  `).run(
    data.versionId, data.platform, data.url, data.extractCode, data.archivePassword, data.status,
    data.quality, data.groupId, data.publisher, data.note, data.lastCheckedAt, timestamp, sourceId,
  );
  db.prepare('UPDATE titles SET updated_at = ? WHERE id = (SELECT title_id FROM episodes WHERE id = ?)').run(timestamp, existing.episode_id);
  logActivity(req.user.id, 'update_source', 'source', sourceId, `更新来源状态：${data.status}`);
  const row = db.prepare(`${sourceSelect} WHERE s.id = ?`).get(sourceId);
  res.json({ source: mapSource(row) });
});

router.delete('/:id', requireAuth, requireAdmin, (req, res) => {
  const sourceId = idParam(req.params.id, '来源');
  const source = db.prepare('SELECT * FROM sources WHERE id = ?').get(sourceId);
  if (!source) throw new HttpError(404, '来源不存在');
  if (req.body.confirm !== true) throw new HttpError(409, '删除来源需要二次确认');
  db.prepare('DELETE FROM sources WHERE id = ?').run(sourceId);
  logActivity(req.user.id, 'delete_source', 'source', sourceId, '删除播放来源');
  res.status(204).end();
});

export default router;
