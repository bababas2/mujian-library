import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import { HttpError } from './auth.js';
import { parsePgs } from '../shared/pgs.js';

const allowedExtensions = new Map([
  ['.srt', 'srt'],
  ['.vtt', 'vtt'],
  ['.sup', 'sup'],
  ['.ass', 'ass'],
  ['.ssa', 'ssa'],
  ['.sub', 'sub'],
]);

export function subtitleExtension(fileName) {
  const extension = path.extname(String(fileName || '')).toLowerCase();
  const format = allowedExtensions.get(extension);
  if (!format) throw new HttpError(400, '字幕仅支持 SRT、VTT、SUP、ASS、SSA 或 SUB 文件');
  return { extension, format };
}

export function subtitleSizeLimit(fileName) {
  return path.extname(fileName).toLowerCase() === '.sup' ? config.maxSupSubtitleSize : config.maxSubtitleSize;
}

export function checkSubtitleSize(size, limit) {
  if (size > limit) throw new HttpError(413, `字幕文件超过 ${limit / (1024 * 1024)} MB 上限`);
}

export function saveSubtitleFile(buffer, originalName) {
  const { extension, format } = subtitleExtension(originalName);
  checkSubtitleSize(buffer.length, subtitleSizeLimit(originalName));
  if (format === 'sup') {
    try { parsePgs(buffer); } catch { throw new HttpError(422, '这不是有效的蓝光 PGS/SUP 字幕'); }
  }
  const storedName = `${Date.now()}-${randomUUID()}${extension}`;
  fs.writeFileSync(path.join(config.subtitleDir, storedName), buffer, { flag: 'wx' });
  return { storedName, format, size: buffer.length };
}

export function subtitlePath(storedName) {
  if (!storedName || !/^[\w.-]+$/.test(storedName)) throw new HttpError(400, '字幕文件路径无效');
  const filePath = path.join(config.subtitleDir, storedName);
  if (path.dirname(filePath) !== config.subtitleDir) throw new HttpError(400, '字幕文件路径无效');
  if (!fs.existsSync(filePath)) throw new HttpError(404, '字幕原文件已丢失，请重新上传');
  return filePath;
}

export function removeSubtitleFiles(storedNames) {
  for (const storedName of storedNames) {
    if (!storedName || !/^[\w.-]+$/.test(storedName)) continue;
    const filePath = path.join(config.subtitleDir, storedName);
    try {
      fs.unlinkSync(filePath);
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('删除字幕文件失败:', filePath, error.message);
    }
  }
}

export function decodeTextSubtitle(buffer) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    try {
      text = new TextDecoder('gb18030').decode(buffer);
    } catch {
      text = new TextDecoder('utf-8').decode(buffer);
    }
  }
  return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

export function toWebVtt(buffer, format) {
  if (format === 'vtt') {
    const text = decodeTextSubtitle(buffer);
    return text.startsWith('WEBVTT') ? text : `WEBVTT\n\n${text}`;
  }
  if (format !== 'srt') throw new HttpError(415, '该字幕格式暂不支持网页渲染，请下载后使用本地播放器');
  const text = decodeTextSubtitle(buffer);
  const converted = text
    .replace(/(\d{1,2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2')
    .replace(/(\d{1,2}:\d{2}),(\d{3})/g, '$1.$2');
  return `WEBVTT\n\n${converted}`;
}
