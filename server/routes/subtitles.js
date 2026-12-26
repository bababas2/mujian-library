import express from 'express';
import multer from 'multer';
import path from 'node:path';
import { db, nowIso, logActivity } from '../db.js';
import {
  HttpError, requireAuth, requireAdmin, cleanText, enumValue, idParam,
  ensureEpisode, ensureVersion, resolveGroupId, requiredText,
} from '../auth.js';
import { mapSubtitle, subtitleSelect } from '../serializers.js';
import { config } from '../config.js';
import { saveSubtitleFile, subtitlePath, removeSubtitleFiles, toWebVtt, subtitleExtension } from '../files.js';
import { listQuarkSubtitles, downloadQuarkSubtitle } from './netdisk.js';

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxSupSubtitleSize, files: 1 },
});

const languages = ['zh-CN', 'zh-TW', 'en', 'ja', 'ko', 'other'];
const variants = ['simplified', 'traditional', 'unknown'];
const formats = ['srt', 'vtt', 'sup', 'ass', 'ssa', 'sub'];

router.get('/', (req, res) => {
  const conditions = [];
  const params = {};
  const q = cleanText(req.query.q, 200);
  if (q) {
    params.q = `%${q}%`;
    conditions.push('(t.name LIKE @q OR sub.file_name LIKE @q OR sub.note LIKE @q OR g.name LIKE @q)');
  }
  if (req.query.groupId) {
    params.groupId = idParam(req.query.groupId, '字幕组');
    conditions.push('sub.group_id = @groupId');
  }
  if (languages.includes(req.query.language)) {
    params.language = req.query.language;
    conditions.push('sub.language = @language');
  }
  if (variants.includes(req.query.variant)) {
    params.variant = req.query.variant;
    conditions.push('sub.variant = @variant');
  }
  if (formats.includes(req.query.format)) {
    params.format = req.query.format;
    conditions.push('sub.format = @format');
  }
  if (req.query.episodeId) {
    params.episodeId = idParam(req.query.episodeId, '分集');
    conditions.push('sub.episode_id = @episodeId');
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = db.prepare(`${subtitleSelect} ${where} ORDER BY sub.created_at DESC LIMIT 500`).all(params);
  res.json({ subtitles: rows.map(mapSubtitle) });
});

router.post('/episodes/:episodeId', upload.single('file'), (req, res) => {
  const episodeId = idParam(req.params.episodeId, '分集');
  ensureEpisode(episodeId);
  createSubtitle(req, res, episodeId, req.body, req.file);
});

router.post('/quark/scan', async (req, res) => {
  const { url, passcode } = req.body || {};
  res.json(await listQuarkSubtitles(url, cleanText(passcode, 100)));
});

router.post('/episodes/:episodeId/quark', async (req, res) => {
  const episodeId = idParam(req.params.episodeId, '分集');
  ensureEpisode(episodeId);
  const { url, passcode, fid } = req.body || {};
  const { name, buffer } = await downloadQuarkSubtitle(url, cleanText(passcode, 100), requiredText(fid, '字幕文件', 128));
  const { format } = subtitleExtension(name);
  if (format !== 'sup') {
    const text = toWebVtt(buffer, format);
    if (!/^\s*(?:\d{1,}:)?\d{2}:\d{2}\.\d{3}\s+-->\s+(?:\d{1,}:)?\d{2}:\d{2}\.\d{3}/m.test(text)) {
      throw new HttpError(422, '下载的文件没有有效的字幕时间轴');
    }
  }
  ensureEpisode(episodeId);
  createSubtitle(req, res, episodeId, { language: 'other' }, { buffer, originalname: name, mimetype: format === 'sup' ? 'application/octet-stream' : 'text/plain' });
});

function createSubtitle(req, res, episodeId, body, file) {
  const isEmbedded = body.isEmbedded === 'true' || body.isEmbedded === true;
  if (!isEmbedded && !file) throw new HttpError(400, '请选择要上传的字幕文件');
  let saved = null;
  if (file) {
    try {
      saved = saveSubtitleFile(file.buffer, file.originalname);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(400, '字幕文件保存失败，请检查文件名和格式');
    }
  }
  try {
    const format = saved?.format || enumValue(body.format, formats, 'srt', '字幕格式');
    const fileName = cleanText(body.fileName, 255) || file?.originalname || '内嵌字幕';
    const language = enumValue(body.language, languages, 'zh-CN', '字幕语言');
    const variant = enumValue(body.variant, variants, 'unknown', '简繁类型');
    const versionId = ensureVersion(body.versionId, episodeId);
    const groupId = resolveGroupId(body.groupId, body.groupName);
    const isDefault = body.isDefault === 'true' || body.isDefault === true;
    const timestamp = nowIso();
    if (isDefault) {
      db.prepare('UPDATE subtitles SET is_default = 0 WHERE episode_id = ? AND COALESCE(version_id, 0) = COALESCE(?, 0)')
        .run(episodeId, versionId);
    }
    const result = db.prepare(`
      INSERT INTO subtitles (episode_id, version_id, group_id, language, variant, format, is_embedded,
        file_name, stored_name, mime_type, size, note, is_default, uploaded_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      episodeId, versionId, groupId, language, variant, format, isEmbedded ? 1 : 0,
      fileName, saved?.storedName || null, file?.mimetype || '', saved?.size || 0,
      cleanText(body.note, 4000), isDefault ? 1 : 0, req.user.id, timestamp, timestamp,
    );
    db.prepare('UPDATE titles SET updated_at = ? WHERE id = (SELECT title_id FROM episodes WHERE id = ?)').run(timestamp, episodeId);
    logActivity(req.user.id, 'create_subtitle', 'subtitle', result.lastInsertRowid, `添加字幕 ${fileName}`);
    const row = db.prepare(`${subtitleSelect} WHERE sub.id = ?`).get(result.lastInsertRowid);
    res.status(201).json({ subtitle: mapSubtitle(row) });
  } catch (error) {
    if (saved?.storedName) removeSubtitleFiles([saved.storedName]);
    throw error;
  }
}

router.patch('/:id', (req, res) => {
  const subtitleId = idParam(req.params.id, '字幕');
  const existing = db.prepare('SELECT * FROM subtitles WHERE id = ?').get(subtitleId);
  if (!existing) throw new HttpError(404, '字幕不存在');
  const versionId = req.body.versionId === undefined ? existing.version_id : ensureVersion(req.body.versionId, existing.episode_id);
  const groupId = req.body.groupId === undefined && req.body.groupName === undefined
    ? existing.group_id
    : resolveGroupId(req.body.groupId, req.body.groupName);
  const isDefault = req.body.isDefault === undefined ? Boolean(existing.is_default) : Boolean(req.body.isDefault);
  if (isDefault) {
    db.prepare('UPDATE subtitles SET is_default = 0 WHERE episode_id = ? AND COALESCE(version_id, 0) = COALESCE(?, 0)')
      .run(existing.episode_id, versionId);
  }
  const timestamp = nowIso();
  db.prepare(`
    UPDATE subtitles SET version_id = ?, group_id = ?, language = ?, variant = ?, note = ?,
      is_default = ?, updated_at = ? WHERE id = ?
  `).run(
    versionId, groupId,
    req.body.language === undefined ? existing.language : enumValue(req.body.language, languages, existing.language),
    req.body.variant === undefined ? existing.variant : enumValue(req.body.variant, variants, existing.variant),
    req.body.note === undefined ? existing.note : cleanText(req.body.note, 4000),
    isDefault ? 1 : 0, timestamp, subtitleId,
  );
  logActivity(req.user.id, 'update_subtitle', 'subtitle', subtitleId, '更新字幕信息');
  const row = db.prepare(`${subtitleSelect} WHERE sub.id = ?`).get(subtitleId);
  res.json({ subtitle: mapSubtitle(row) });
});

router.get('/:id/download', (req, res) => {
  const subtitleId = idParam(req.params.id, '字幕');
  const subtitle = db.prepare('SELECT * FROM subtitles WHERE id = ?').get(subtitleId);
  if (!subtitle || !subtitle.stored_name) throw new HttpError(404, '字幕文件不存在或仅记录了内嵌字幕');
  const filePath = subtitlePath(subtitle.stored_name);
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.download(filePath, subtitle.file_name || path.basename(filePath));
});

router.get('/:id/vtt', (req, res) => {
  const subtitleId = idParam(req.params.id, '字幕');
  const subtitle = db.prepare('SELECT * FROM subtitles WHERE id = ?').get(subtitleId);
  if (!subtitle || !subtitle.stored_name) throw new HttpError(404, '没有可播放的字幕文件');
  if (!['srt', 'vtt'].includes(subtitle.format)) throw new HttpError(415, 'ASS/SSA 字幕请下载后使用支持特效的播放器');
  const filePath = subtitlePath(subtitle.stored_name);
  const buffer = requireFs().readFileSync(filePath);
  const vtt = toWebVtt(buffer, subtitle.format);
  res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.send(vtt);
});

router.delete('/:id', requireAuth, requireAdmin, (req, res) => {
  const subtitleId = idParam(req.params.id, '字幕');
  const subtitle = db.prepare('SELECT * FROM subtitles WHERE id = ?').get(subtitleId);
  if (!subtitle) throw new HttpError(404, '字幕不存在');
  if (req.body.confirm !== true) throw new HttpError(409, '删除字幕需要二次确认');
  db.prepare('DELETE FROM subtitles WHERE id = ?').run(subtitleId);
  if (subtitle.stored_name) removeSubtitleFiles([subtitle.stored_name]);
  logActivity(req.user.id, 'delete_subtitle', 'subtitle', subtitleId, `删除字幕 ${subtitle.file_name}`);
  res.status(204).end();
});

function requireFs() {
  return fs;
}
import fs from 'node:fs';

export default router;
