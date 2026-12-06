import express from 'express';
import { db, nowIso, logActivity } from '../db.js';
import {
  HttpError, requireAuth, requireAdmin, requiredText, cleanText, optionalInt, optionalUrl,
  stringArray, enumValue, idParam, ensureTitle,
} from '../auth.js';
import {
  mapTitle, mapEpisode, mapVersion, mapSource, mapSubtitle,
  titleSelect, episodeSelect, sourceSelect, subtitleSelect,
} from '../serializers.js';

const router = express.Router();

const kinds = ['movie', 'series', 'variety', 'other'];
const airingStatuses = ['ongoing', 'completed', 'unknown'];
const watchStatuses = ['want', 'watching', 'completed', 'on_hold', 'dropped'];

function titlePayload(body, existing = null) {
  const name = body.name === undefined ? existing?.name : requiredText(body.name, '作品名称', 200);
  const kind = body.kind === undefined ? existing?.kind : enumValue(body.kind, kinds, 'other', '作品类型');
  const airingStatus = body.airingStatus === undefined
    ? existing?.airing_status || 'unknown'
    : enumValue(body.airingStatus, airingStatuses, 'unknown', '连载状态');
  let year = body.year === undefined ? existing?.year ?? null : optionalInt(body.year, '年份', { min: 1888, max: 2100, fallback: null });
  if (body.year === '') year = null;
  return {
    name,
    originalName: body.originalName === undefined ? existing?.original_name || '' : cleanText(body.originalName, 200),
    aliases: body.aliases === undefined ? existing?.aliases || '' : cleanText(body.aliases, 500),
    kind,
    year,
    region: body.region === undefined ? existing?.region || '' : cleanText(body.region, 80),
    language: body.language === undefined ? existing?.language || '' : cleanText(body.language, 80),
    genres: body.genres === undefined ? JSON.parse(existing?.genres || '[]') : stringArray(body.genres),
    tags: body.tags === undefined ? JSON.parse(existing?.tags || '[]') : stringArray(body.tags),
    overview: body.overview === undefined ? existing?.overview || '' : cleanText(body.overview, 10000),
    posterUrl: body.posterUrl === undefined ? existing?.poster_url || '' : optionalUrl(body.posterUrl, '海报地址'),
    airingStatus,
  };
}

router.get('/', (req, res) => {
  const conditions = [];
  const params = { userId: req.user.id };
  const search = cleanText(req.query.q, 200);
  if (search) {
    params.search = `%${search}%`;
    conditions.push(`(
      t.name LIKE @search OR t.original_name LIKE @search OR t.aliases LIKE @search
      OR t.tags LIKE @search OR t.genres LIKE @search
      OR EXISTS (SELECT 1 FROM episodes e WHERE e.title_id = t.id AND (e.title LIKE @search OR e.overview LIKE @search))
      OR EXISTS (SELECT 1 FROM episodes e JOIN sources s ON s.episode_id = e.id WHERE e.title_id = t.id AND (s.note LIKE @search OR s.publisher LIKE @search OR s.extract_code LIKE @search))
      OR EXISTS (SELECT 1 FROM episodes e JOIN subtitles sub ON sub.episode_id = e.id LEFT JOIN title_groups g ON g.id = sub.group_id WHERE e.title_id = t.id AND (g.name LIKE @search OR sub.note LIKE @search))
      OR EXISTS (SELECT 1 FROM episodes e JOIN sources s ON s.episode_id = e.id LEFT JOIN title_groups g ON g.id = s.group_id WHERE e.title_id = t.id AND g.name LIKE @search)
    )`);
  }
  if (kinds.includes(req.query.kind)) {
    conditions.push('t.kind = @kind');
    params.kind = req.query.kind;
  }
  if (airingStatuses.includes(req.query.airingStatus)) {
    conditions.push('t.airing_status = @airingStatus');
    params.airingStatus = req.query.airingStatus;
  }
  if (watchStatuses.includes(req.query.watchStatus)) {
    conditions.push('ut.watch_status = @watchStatus');
    params.watchStatus = req.query.watchStatus;
  }
  if (req.query.favorite === 'true') conditions.push('ut.is_favorite = 1');
  if (req.query.favorite === 'false') conditions.push('COALESCE(ut.is_favorite, 0) = 0');
  if (req.query.groupId) {
    const groupId = idParam(req.query.groupId, '字幕组');
    params.groupId = groupId;
    conditions.push(`(
      EXISTS (SELECT 1 FROM episodes e JOIN sources s ON s.episode_id = e.id WHERE e.title_id = t.id AND s.group_id = @groupId)
      OR EXISTS (SELECT 1 FROM episodes e JOIN subtitles sub ON sub.episode_id = e.id WHERE e.title_id = t.id AND sub.group_id = @groupId)
    )`);
  }
  if (['dead', 'review', 'valid', 'unknown'].includes(req.query.sourceStatus)) {
    params.sourceStatus = req.query.sourceStatus;
    conditions.push(`EXISTS (
      SELECT 1 FROM episodes e JOIN sources s ON s.episode_id = e.id
      WHERE e.title_id = t.id AND s.status = @sourceStatus
    )`);
  }
  if (req.query.hasSubtitles === 'true') {
    conditions.push('EXISTS (SELECT 1 FROM episodes e JOIN subtitles sub ON sub.episode_id = e.id WHERE e.title_id = t.id)');
  }
  if (req.query.tag) {
    params.tag = JSON.stringify(cleanText(req.query.tag, 40));
    conditions.push('(t.tags LIKE @tag OR t.genres LIKE @tag)');
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const sortMap = {
    updated: 't.updated_at DESC',
    added: 't.created_at DESC',
    name: 't.name COLLATE NOCASE ASC',
    year: 't.year DESC, t.name COLLATE NOCASE ASC',
    rating: 'ut.rating DESC NULLS LAST, t.updated_at DESC',
    watched: 'ut.updated_at DESC NULLS LAST, t.updated_at DESC',
    latest: 'latest_air_date DESC NULLS LAST, t.updated_at DESC',
  };
  const sort = sortMap[req.query.sort] || sortMap.added;
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
  const offset = Math.max(0, Number(req.query.offset) || 0);
  const total = db.prepare(`SELECT COUNT(*) AS count FROM titles t LEFT JOIN user_titles ut ON ut.title_id = t.id AND ut.user_id = @userId ${where}`).get(params).count;
  const rows = db.prepare(`${titleSelect} ${where} ORDER BY ${sort} LIMIT ${limit} OFFSET ${offset}`).all(params);
  res.json({ titles: rows.map(mapTitle), pagination: { total: Number(total), limit, offset } });
});

router.post('/', (req, res) => {
  const data = titlePayload(req.body);
  const timestamp = nowIso();
  const result = db.prepare(`
    INSERT INTO titles (name, original_name, aliases, kind, year, region, language, genres, tags,
      overview, poster_url, airing_status, added_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    data.name, data.originalName, data.aliases, data.kind, data.year, data.region, data.language,
    JSON.stringify(data.genres), JSON.stringify(data.tags), data.overview, data.posterUrl,
    data.airingStatus, req.user.id, timestamp, timestamp,
  );
  const titleId = Number(result.lastInsertRowid);
  const watchStatus = enumValue(req.body.watchStatus, watchStatuses, 'want', '观看状态');
  db.prepare(`
    INSERT INTO user_titles (user_id, title_id, watch_status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(req.user.id, titleId, watchStatus, timestamp, timestamp);
  if (data.kind === 'movie') {
    db.prepare(`INSERT INTO episodes (title_id, season_number, episode_number, title, created_at, updated_at)
                VALUES (?, 1, 1, '正片', ?, ?)`).run(titleId, timestamp, timestamp);
    db.prepare(`INSERT INTO versions (episode_id, name, created_by, created_at, updated_at)
                SELECT id, '默认版本', ?, ?, ? FROM episodes WHERE title_id = ?`)
      .run(req.user.id, timestamp, timestamp, titleId);
  }
  logActivity(req.user.id, 'create_title', 'title', titleId, data.name);
  const row = db.prepare(`${titleSelect} WHERE t.id = @id`).get({ userId: req.user.id, id: titleId });
  res.status(201).json({ title: mapTitle(row) });
});

router.get('/:id', (req, res) => {
  const titleId = idParam(req.params.id, '作品');
  const row = db.prepare(`${titleSelect} WHERE t.id = @id`).get({ userId: req.user.id, id: titleId });
  if (!row) throw new HttpError(404, '作品不存在');
  const episodes = db.prepare(`${episodeSelect(req.user.id)} WHERE e.title_id = ? ORDER BY e.season_number ASC, e.episode_number ASC NULLS LAST, e.air_date ASC, e.id ASC`).all(titleId);
  const versions = db.prepare(`SELECT * FROM versions WHERE episode_id IN (SELECT id FROM episodes WHERE title_id = ?) ORDER BY id`).all(titleId);
  const sources = db.prepare(`${sourceSelect} WHERE e.title_id = ? ORDER BY s.status = 'dead', s.created_at DESC`).all(titleId);
  const subtitles = db.prepare(`${subtitleSelect} WHERE e.title_id = ? ORDER BY sub.created_at DESC`).all(titleId);
  res.json({
    title: mapTitle(row),
    episodes: episodes.map(mapEpisode),
    versions: versions.map(mapVersion),
    sources: sources.map(mapSource),
    subtitles: subtitles.map(mapSubtitle),
  });
});

router.patch('/:id', (req, res) => {
  const titleId = idParam(req.params.id, '作品');
  const existing = ensureTitle(titleId);
  const data = titlePayload(req.body, existing);
  db.prepare(`
    UPDATE titles SET name = ?, original_name = ?, aliases = ?, kind = ?, year = ?, region = ?,
      language = ?, genres = ?, tags = ?, overview = ?, poster_url = ?, airing_status = ?, updated_at = ?
    WHERE id = ?
  `).run(
    data.name, data.originalName, data.aliases, data.kind, data.year, data.region, data.language,
    JSON.stringify(data.genres), JSON.stringify(data.tags), data.overview, data.posterUrl,
    data.airingStatus, nowIso(), titleId,
  );
  logActivity(req.user.id, 'update_title', 'title', titleId, data.name);
  const row = db.prepare(`${titleSelect} WHERE t.id = @id`).get({ userId: req.user.id, id: titleId });
  res.json({ title: mapTitle(row) });
});

router.put('/:id/personal', (req, res) => {
  const titleId = idParam(req.params.id, '作品');
  ensureTitle(titleId);
  const existing = db.prepare('SELECT * FROM user_titles WHERE user_id = ? AND title_id = ?').get(req.user.id, titleId);
  const watchStatus = req.body.watchStatus === undefined
    ? existing?.watch_status || 'want'
    : enumValue(req.body.watchStatus, watchStatuses, 'want', '观看状态');
  const isFavorite = req.body.isFavorite === undefined ? Boolean(existing?.is_favorite) : Boolean(req.body.isFavorite);
  let rating = req.body.rating === undefined ? existing?.rating ?? null : optionalInt(req.body.rating, '评分', { min: 1, max: 10, fallback: null });
  if (req.body.rating === '' || req.body.rating === null) rating = null;
  const privateNote = req.body.privateNote === undefined ? existing?.private_note || '' : cleanText(req.body.privateNote, 10000);
  const timestamp = nowIso();
  db.prepare(`
    INSERT INTO user_titles (user_id, title_id, watch_status, is_favorite, rating, private_note, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, title_id) DO UPDATE SET
      watch_status = excluded.watch_status, is_favorite = excluded.is_favorite,
      rating = excluded.rating, private_note = excluded.private_note, updated_at = excluded.updated_at
  `).run(req.user.id, titleId, watchStatus, isFavorite ? 1 : 0, rating, privateNote, existing?.created_at || timestamp, timestamp);
  const row = db.prepare(`${titleSelect} WHERE t.id = @id`).get({ userId: req.user.id, id: titleId });
  res.json({ title: mapTitle(row) });
});

router.delete('/:id', requireAuth, requireAdmin, (req, res) => {
  const titleId = idParam(req.params.id, '作品');
  const title = ensureTitle(titleId);
  const counts = {
    episodes: db.prepare('SELECT COUNT(*) AS count FROM episodes WHERE title_id = ?').get(titleId).count,
    sources: db.prepare('SELECT COUNT(*) AS count FROM sources WHERE episode_id IN (SELECT id FROM episodes WHERE title_id = ?)').get(titleId).count,
    subtitles: db.prepare('SELECT COUNT(*) AS count FROM subtitles WHERE episode_id IN (SELECT id FROM episodes WHERE title_id = ?)').get(titleId).count,
  };
  if (req.body.confirm !== true) throw new HttpError(409, '删除作品需要二次确认', counts);
  const stored = db.prepare('SELECT stored_name FROM subtitles WHERE episode_id IN (SELECT id FROM episodes WHERE title_id = ?) AND stored_name IS NOT NULL').all(titleId);
  db.prepare('DELETE FROM titles WHERE id = ?').run(titleId);
  removeSubtitleFiles(stored.map((item) => item.stored_name));
  logActivity(req.user.id, 'delete_title', 'title', titleId, `删除作品《${title.name}》及 ${counts.episodes} 个分集`);
  res.status(204).end();
});

import { removeSubtitleFiles } from '../files.js';

// ---------------- Episodes ----------------

router.get('/:titleId/episodes', (req, res) => {
  const titleId = idParam(req.params.titleId, '作品');
  ensureTitle(titleId);
  const episodes = db.prepare(`${episodeSelect(req.user.id)} WHERE e.title_id = ? ORDER BY e.season_number, e.episode_number NULLS LAST, e.air_date, e.id`).all(titleId);
  res.json({ episodes: episodes.map(mapEpisode) });
});

router.post('/:titleId/episodes/batch', (req, res) => {
  const titleId = idParam(req.params.titleId, '作品');
  ensureTitle(titleId);
  const from = optionalInt(req.body.from, '起始集数', { min: 1, max: 1000 });
  const to = optionalInt(req.body.to, '结束集数', { min: 1, max: 1000 });
  if (from === null || to === null) throw new HttpError(400, '请填写起始和结束集数');
  if (to < from) throw new HttpError(400, '结束集数不能小于起始集数');
  if (to - from > 200) throw new HttpError(400, '一次最多创建 201 个分集');
  const season = optionalInt(req.body.seasonNumber, '季号', { min: 1, max: 100, fallback: 1 });
  const timestamp = nowIso();
  const created = [];
  const insert = db.prepare(`INSERT INTO episodes (title_id, season_number, episode_number, title, air_date, created_at, updated_at) VALUES (?, ?, ?, '', ?, ?, ?)`);
  db.exec('BEGIN');
  try {
    for (let number = from; number <= to; number += 1) {
      const result = insert.run(titleId, season, number, cleanText(req.body.airDate, 10), timestamp, timestamp);
      const episodeId = Number(result.lastInsertRowid);
      db.prepare(`INSERT INTO versions (episode_id, name, created_by, created_at, updated_at) VALUES (?, '默认版本', ?, ?, ?)`)
        .run(episodeId, req.user.id, timestamp, timestamp);
      created.push(episodeId);
    }
    db.prepare('UPDATE titles SET updated_at = ? WHERE id = ?').run(timestamp, titleId);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  logActivity(req.user.id, 'batch_create_episodes', 'title', titleId, `批量创建第 ${from}–${to} 集`);
  const episodes = db.prepare(`${episodeSelect(req.user.id)} WHERE e.id IN (${created.map(() => '?').join(',')}) ORDER BY e.episode_number`).all(...created);
  res.status(201).json({ episodes: episodes.map(mapEpisode) });
});

router.post('/:titleId/episodes', (req, res) => {
  const titleId = idParam(req.params.titleId, '作品');
  ensureTitle(titleId);
  const season = optionalInt(req.body.seasonNumber, '季号', { min: 0, max: 100, fallback: 1 });
  const episodeNumber = optionalInt(req.body.episodeNumber, '集数/期号', { min: 0, max: 10000, fallback: null });
  const airDate = cleanText(req.body.airDate, 10);
  if (airDate && !/^\d{4}-\d{2}-\d{2}$/.test(airDate)) throw new HttpError(400, '播出日期格式应为 YYYY-MM-DD');
  const timestamp = nowIso();
  const result = db.prepare(`
    INSERT INTO episodes (title_id, season_number, episode_number, air_date, title, duration, overview, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    titleId, season, episodeNumber, airDate, cleanText(req.body.title, 300),
    optionalInt(req.body.duration, '时长', { min: 1, max: 600, fallback: null }),
    cleanText(req.body.overview, 10000), timestamp, timestamp,
  );
  const episodeId = Number(result.lastInsertRowid);
  db.prepare(`INSERT INTO versions (episode_id, name, created_by, created_at, updated_at) VALUES (?, '默认版本', ?, ?, ?)`)
    .run(episodeId, req.user.id, timestamp, timestamp);
  db.prepare('UPDATE titles SET updated_at = ? WHERE id = ?').run(timestamp, titleId);
  logActivity(req.user.id, 'create_episode', 'episode', episodeId, `添加分集 ${episodeNumber ?? ''}`);
  const row = db.prepare(`${episodeSelect(req.user.id)} WHERE e.id = ?`).get(episodeId);
  res.status(201).json({ episode: mapEpisode(row) });
});

router.patch('/episodes/:id', (req, res) => {
  const episodeId = idParam(req.params.id, '分集');
  const existing = db.prepare('SELECT * FROM episodes WHERE id = ?').get(episodeId);
  if (!existing) throw new HttpError(404, '分集不存在');
  const season = req.body.seasonNumber === undefined ? existing.season_number : optionalInt(req.body.seasonNumber, '季号', { min: 0, max: 100 });
  const episodeNumber = req.body.episodeNumber === undefined ? existing.episode_number : optionalInt(req.body.episodeNumber, '集数/期号', { min: 0, max: 10000, fallback: null });
  const duration = req.body.duration === undefined ? existing.duration : optionalInt(req.body.duration, '时长', { min: 1, max: 600, fallback: null });
  const airDate = req.body.airDate === undefined ? existing.air_date : cleanText(req.body.airDate, 10);
  if (airDate && !/^\d{4}-\d{2}-\d{2}$/.test(airDate)) throw new HttpError(400, '播出日期格式应为 YYYY-MM-DD');
  const timestamp = nowIso();
  db.prepare(`UPDATE episodes SET season_number = ?, episode_number = ?, air_date = ?, title = ?, duration = ?, overview = ?, updated_at = ? WHERE id = ?`)
    .run(season, episodeNumber, airDate,
      req.body.title === undefined ? existing.title : cleanText(req.body.title, 300),
      duration,
      req.body.overview === undefined ? existing.overview : cleanText(req.body.overview, 10000),
      timestamp, episodeId);
  db.prepare('UPDATE titles SET updated_at = ? WHERE id = ?').run(timestamp, existing.title_id);
  logActivity(req.user.id, 'update_episode', 'episode', episodeId, `编辑分集 ${episodeNumber ?? ''}`);
  const row = db.prepare(`${episodeSelect(req.user.id)} WHERE e.id = ?`).get(episodeId);
  res.json({ episode: mapEpisode(row) });
});

router.delete('/episodes/:id', requireAuth, requireAdmin, (req, res) => {
  const episodeId = idParam(req.params.id, '分集');
  const episode = db.prepare('SELECT * FROM episodes WHERE id = ?').get(episodeId);
  if (!episode) throw new HttpError(404, '分集不存在');
  const counts = {
    sources: db.prepare('SELECT COUNT(*) AS count FROM sources WHERE episode_id = ?').get(episodeId).count,
    subtitles: db.prepare('SELECT COUNT(*) AS count FROM subtitles WHERE episode_id = ?').get(episodeId).count,
  };
  if (req.body.confirm !== true) throw new HttpError(409, '删除分集需要二次确认', counts);
  const files = db.prepare('SELECT stored_name FROM subtitles WHERE episode_id = ? AND stored_name IS NOT NULL').all(episodeId);
  db.prepare('DELETE FROM episodes WHERE id = ?').run(episodeId);
  removeSubtitleFiles(files.map((file) => file.stored_name));
  logActivity(req.user.id, 'delete_episode', 'episode', episodeId, `删除分集 ${episode.episode_number ?? episode.id}`);
  res.status(204).end();
});

// ---------------- Versions ----------------

router.post('/episodes/:episodeId/versions', (req, res) => {
  const episodeId = idParam(req.params.episodeId, '分集');
  ensureEpisodeExists(episodeId);
  const name = requiredText(req.body.name, '版本名称', 120);
  const timestamp = nowIso();
  const result = db.prepare(`INSERT INTO versions (episode_id, name, quality, duration, note, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(episodeId, name, cleanText(req.body.quality, 80), optionalInt(req.body.duration, '时长', { min: 1, max: 600, fallback: null }), cleanText(req.body.note, 2000), req.user.id, timestamp, timestamp);
  const version = db.prepare('SELECT * FROM versions WHERE id = ?').get(result.lastInsertRowid);
  res.status(201).json({ version: mapVersion(version) });
});

router.patch('/versions/:id', (req, res) => {
  const versionId = idParam(req.params.id, '版本');
  const existing = db.prepare('SELECT * FROM versions WHERE id = ?').get(versionId);
  if (!existing) throw new HttpError(404, '片源版本不存在');
  const name = req.body.name === undefined ? existing.name : requiredText(req.body.name, '版本名称', 120);
  db.prepare('UPDATE versions SET name = ?, quality = ?, duration = ?, note = ?, updated_at = ? WHERE id = ?')
    .run(name,
      req.body.quality === undefined ? existing.quality : cleanText(req.body.quality, 80),
      req.body.duration === undefined ? existing.duration : optionalInt(req.body.duration, '时长', { min: 1, max: 600, fallback: null }),
      req.body.note === undefined ? existing.note : cleanText(req.body.note, 2000),
      nowIso(), versionId);
  res.json({ version: mapVersion(db.prepare('SELECT * FROM versions WHERE id = ?').get(versionId)) });
});

router.delete('/versions/:id', requireAuth, requireAdmin, (req, res) => {
  const versionId = idParam(req.params.id, '版本');
  const version = db.prepare('SELECT * FROM versions WHERE id = ?').get(versionId);
  if (!version) throw new HttpError(404, '片源版本不存在');
  if (req.body.confirm !== true) {
    return res.status(409).json({
      error: { message: '删除版本后，其来源和字幕将变为“未指定版本”；确认删除？', details: { sources: countVersion('sources', versionId), subtitles: countVersion('subtitles', versionId) } },
    });
  }
  db.prepare('DELETE FROM versions WHERE id = ?').run(versionId);
  logActivity(req.user.id, 'delete_version', 'version', versionId, version.name);
  res.status(204).end();
});

function countVersion(table, versionId) {
  return db.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE version_id = ?`).get(versionId).count;
}

function ensureEpisodeExists(episodeId) {
  if (!db.prepare('SELECT id FROM episodes WHERE id = ?').get(episodeId)) throw new HttpError(404, '分集不存在');
}

export default router;
