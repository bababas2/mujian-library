import express from 'express';
import { db, nowIso } from '../db.js';
import { HttpError, enumValue, idParam, ensureEpisode } from '../auth.js';
import { mapEpisode, mapSource, mapSubtitle, episodeSelect, sourceSelect, subtitleSelect } from '../serializers.js';

const router = express.Router();

function episodeSourceValid(episodeId, sourceId) {
  if (!sourceId) return null;
  const source = db.prepare('SELECT id FROM sources WHERE id = ? AND episode_id = ?').get(sourceId, episodeId);
  if (!source) throw new HttpError(400, '所选来源不属于这一分集');
  return Number(source.id);
}

function episodeSubtitleValid(episodeId, subtitleId) {
  if (!subtitleId) return null;
  const subtitle = db.prepare('SELECT id FROM subtitles WHERE id = ? AND episode_id = ?').get(subtitleId, episodeId);
  if (!subtitle) throw new HttpError(400, '所选字幕不属于这一分集');
  return Number(subtitle.id);
}

router.put('/episodes/:id', (req, res) => {
  const episodeId = idParam(req.params.id, '分集');
  const episode = ensureEpisode(episodeId);
  const existing = db.prepare('SELECT * FROM progress WHERE user_id = ? AND episode_id = ?').get(req.user.id, episodeId);
  let status = req.body.status === undefined ? existing?.status || 'unwatched' : enumValue(req.body.status, ['unwatched', 'watching', 'watched'], 'unwatched');
  let position = req.body.positionSeconds === undefined ? Number(existing?.position_seconds || 0) : Number(req.body.positionSeconds);
  let duration = req.body.durationSeconds === undefined ? Number(existing?.duration_seconds || 0) : Number(req.body.durationSeconds);
  if (!Number.isFinite(position) || position < 0 || position > 86400) throw new HttpError(400, '播放位置无效');
  if (!Number.isFinite(duration) || duration < 0 || duration > 86400) throw new HttpError(400, '视频时长无效');
  if (req.body.completed === true) status = 'watched';
  if (req.body.watched === true) status = 'watched';
  if (req.body.watched === false && status === 'watched') status = 'unwatched';
  const manuallyCompleted = status === 'watched' && (req.body.manuallyCompleted === true || req.body.completed === true || req.body.watched !== undefined);
  if (status === 'unwatched') {
    position = 0;
  } else if (status === 'watched' && position === 0 && duration > 0) {
    position = duration;
  }
  if (status === 'watching' && position <= 0 && !existing) {
    // A manual "watching" marker is valid without a player position.
    position = 0;
  }
  const sourceId = req.body.lastSourceId === undefined ? existing?.last_source_id || null : episodeSourceValid(episodeId, req.body.lastSourceId);
  const subtitleId = req.body.lastSubtitleId === undefined ? existing?.last_subtitle_id || null : episodeSubtitleValid(episodeId, req.body.lastSubtitleId);
  const netdiskFid = String(req.body.netdiskFid || '').slice(0, 128);
  const timestamp = nowIso();
  if (netdiskFid && !sourceId) throw new HttpError(400, '记录网盘播放位置时缺少来源');
  if (netdiskFid && sourceId) {
    db.prepare(`
      INSERT INTO netdisk_progress (user_id, episode_id, source_id, fid, position_seconds, duration_seconds, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, source_id, fid) DO UPDATE SET
        episode_id = excluded.episode_id, position_seconds = excluded.position_seconds,
        duration_seconds = excluded.duration_seconds, updated_at = excluded.updated_at
    `).run(req.user.id, episodeId, sourceId, netdiskFid, position, duration, timestamp);
  }
  if (duration > 0 && position / duration >= 0.9 && status !== 'unwatched') {
    status = 'watched';
  } else if (status === 'watching' && duration > 0 && position / duration < 0.9) {
    status = 'watching';
  }
  db.prepare(`
    INSERT INTO progress (user_id, episode_id, status, position_seconds, duration_seconds,
      last_source_id, last_netdisk_fid, last_subtitle_id, manually_completed, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, episode_id) DO UPDATE SET
      status = excluded.status, position_seconds = excluded.position_seconds,
      duration_seconds = excluded.duration_seconds, last_source_id = excluded.last_source_id,
      last_netdisk_fid = CASE WHEN excluded.last_netdisk_fid = '' THEN progress.last_netdisk_fid ELSE excluded.last_netdisk_fid END,
      last_subtitle_id = excluded.last_subtitle_id,
      manually_completed = excluded.manually_completed, updated_at = excluded.updated_at
  `).run(req.user.id, episodeId, status, position, duration, sourceId, netdiskFid || existing?.last_netdisk_fid || '', subtitleId, manuallyCompleted ? 1 : Number(existing?.manually_completed || 0), timestamp);
  syncTitleStatus(req.user.id, episode.title_id);
  const row = db.prepare(`${episodeSelect(req.user.id)} WHERE e.id = ?`).get(episodeId);
  res.json({ episode: mapEpisode(row) });
});

router.get('/player/:episodeId', (req, res) => {
  const episodeId = idParam(req.params.episodeId, '分集');
  const episode = db.prepare(`${episodeSelect(req.user.id)} WHERE e.id = ?`).get(episodeId);
  if (!episode) throw new HttpError(404, '分集不存在');
  const sources = db.prepare(`${sourceSelect} WHERE s.episode_id = ? ORDER BY s.status = 'dead', s.created_at DESC`).all(episodeId);
  const subtitles = db.prepare(`${subtitleSelect} WHERE sub.episode_id = ? ORDER BY sub.is_default DESC, sub.created_at DESC`).all(episodeId);
  const episodes = db.prepare(`${episodeSelect(req.user.id)} WHERE e.title_id = ? ORDER BY e.season_number, e.episode_number NULLS LAST, e.air_date, e.id`).all(episode.title_id);
  const netdiskProgress = db.prepare('SELECT source_id, fid, position_seconds, duration_seconds, updated_at FROM netdisk_progress WHERE user_id = ? AND episode_id = ?').all(req.user.id, episodeId);
  res.json({
    episode: mapEpisode(episode),
    sources: sources.map(mapSource),
    subtitles: subtitles.map(mapSubtitle),
    episodes: episodes.map(mapEpisode),
    netdiskProgress: netdiskProgress.map((row) => ({
      sourceId: Number(row.source_id),
      fid: row.fid,
      positionSeconds: Number(row.position_seconds || 0),
      durationSeconds: Number(row.duration_seconds || 0),
      updatedAt: row.updated_at,
    })),
  });
});

router.get('/history', (req, res) => {
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
  const rows = db.prepare(`${episodeSelect(req.user.id)} WHERE p.updated_at IS NOT NULL ORDER BY p.updated_at DESC LIMIT ${limit}`).all();
  res.json({ episodes: rows.map(mapEpisode) });
});

function syncTitleStatus(userId, titleId) {
  const counts = db.prepare(`
    SELECT COUNT(*) AS total,
      SUM(CASE WHEN p.status = 'watched' THEN 1 ELSE 0 END) AS watched,
      SUM(CASE WHEN p.status = 'watching' THEN 1 ELSE 0 END) AS watching
    FROM episodes e LEFT JOIN progress p ON p.episode_id = e.id AND p.user_id = ?
    WHERE e.title_id = ?
  `).get(userId, titleId);
  const existing = db.prepare('SELECT watch_status FROM user_titles WHERE user_id = ? AND title_id = ?').get(userId, titleId);
  if (!existing) return;
  let next = null;
  if (Number(counts.total) > 0 && Number(counts.watched) === Number(counts.total)) next = 'completed';
  else if (Number(counts.watched) > 0 || Number(counts.watching) > 0) {
    if (existing.watch_status === 'want' || existing.watch_status === 'completed') next = 'watching';
  }
  if (next) {
    db.prepare('UPDATE user_titles SET watch_status = ?, updated_at = ? WHERE user_id = ? AND title_id = ?')
      .run(next, nowIso(), userId, titleId);
  }
}

export default router;
