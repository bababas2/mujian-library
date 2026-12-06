import express from 'express';
import { db, nowIso, logActivity } from '../db.js';
import {
  HttpError, requireAdmin, requiredText, cleanText, optionalUrl, optionalInt, idParam,
} from '../auth.js';
import { mapParser } from '../serializers.js';

const router = express.Router();

function templateValue(value, label = '解析接口模板') {
  const template = optionalUrl(value, label);
  if (!template.includes('{url}')) throw new HttpError(400, '模板必须包含 {url} 占位符');
  return template;
}

function ensureNameFree(name, excludeId = null) {
  const row = excludeId
    ? db.prepare('SELECT id FROM parsers WHERE name = ? COLLATE NOCASE AND id != ?').get(name, excludeId)
    : db.prepare('SELECT id FROM parsers WHERE name = ? COLLATE NOCASE').get(name);
  if (row) throw new HttpError(400, '已存在同名解析接口');
}

function booleanFlag(value, fallback) {
  if (value === undefined) return fallback;
  if (typeof value === 'boolean') return value;
  if (value === 1 || value === 0) return value === 1;
  if (value === '1' || value === '0') return value === '1';
  throw new HttpError(400, '启用状态不正确');
}

router.get('/', (req, res, next) => (req.query.all ? requireAdmin(req, res, next) : next()), (req, res) => {
  const rows = req.query.all
    ? db.prepare('SELECT * FROM parsers ORDER BY sort_order, id').all()
    : db.prepare('SELECT * FROM parsers WHERE enabled = 1 ORDER BY sort_order, id').all();
  res.json({ parsers: rows.map(mapParser) });
});

router.post('/', requireAdmin, (req, res) => {
  const name = requiredText(req.body.name, '名称', 60);
  const urlTemplate = templateValue(req.body.urlTemplate);
  const sortOrder = optionalInt(req.body.sortOrder, '排序', { min: 0, max: 999, fallback: 0 });
  const note = cleanText(req.body.note, 500);
  const enabled = booleanFlag(req.body.enabled, true);
  ensureNameFree(name);
  const timestamp = nowIso();
  const result = db.prepare(`
    INSERT INTO parsers (name, url_template, enabled, sort_order, note, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(name, urlTemplate, enabled ? 1 : 0, sortOrder, note, req.user.id, timestamp, timestamp);
  logActivity(req.user.id, 'create_parser', 'parser', result.lastInsertRowid, `添加解析接口：${name}`);
  const row = db.prepare('SELECT * FROM parsers WHERE id = ?').get(result.lastInsertRowid);
  res.status(201).json({ parser: mapParser(row) });
});

router.patch('/:id', requireAdmin, (req, res) => {
  const parserId = idParam(req.params.id, '解析接口');
  const existing = db.prepare('SELECT * FROM parsers WHERE id = ?').get(parserId);
  if (!existing) throw new HttpError(404, '解析接口不存在');
  const name = req.body.name === undefined ? existing.name : requiredText(req.body.name, '名称', 60);
  const urlTemplate = req.body.urlTemplate === undefined ? existing.url_template : templateValue(req.body.urlTemplate);
  const sortOrder = req.body.sortOrder === undefined
    ? Number(existing.sort_order)
    : optionalInt(req.body.sortOrder, '排序', { min: 0, max: 999, fallback: 0 });
  const note = req.body.note === undefined ? existing.note : cleanText(req.body.note, 500);
  const enabled = booleanFlag(req.body.enabled, Boolean(existing.enabled));
  if (name !== existing.name) ensureNameFree(name, parserId);
  const timestamp = nowIso();
  db.prepare(`
    UPDATE parsers SET name = ?, url_template = ?, enabled = ?, sort_order = ?, note = ?, updated_at = ?
    WHERE id = ?
  `).run(name, urlTemplate, enabled ? 1 : 0, sortOrder, note, timestamp, parserId);
  logActivity(req.user.id, 'update_parser', 'parser', parserId, `更新解析接口：${name}`);
  const row = db.prepare('SELECT * FROM parsers WHERE id = ?').get(parserId);
  res.json({ parser: mapParser(row) });
});

router.delete('/:id', requireAdmin, (req, res) => {
  const parserId = idParam(req.params.id, '解析接口');
  const existing = db.prepare('SELECT * FROM parsers WHERE id = ?').get(parserId);
  if (!existing) throw new HttpError(404, '解析接口不存在');
  if (req.body.confirm !== true) throw new HttpError(409, '删除解析接口需要二次确认');
  db.prepare('DELETE FROM parsers WHERE id = ?').run(parserId);
  logActivity(req.user.id, 'delete_parser', 'parser', parserId, `删除解析接口：${existing.name}`);
  res.status(204).end();
});

export default router;
