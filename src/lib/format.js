import { KIND_LABELS } from './constants.js';

export function formatDate(value, withTime = false) {
  if (!value) return '—';
  const date = new Date(value.length === 10 ? `${value}T00:00:00` : value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit',
    ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}),
  }).format(date);
}

export function formatRelative(value) {
  if (!value) return '暂无记录';
  const date = new Date(value);
  const diff = Date.now() - date.getTime();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} 天前`;
  return formatDate(value);
}

export function formatFileSize(value) {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const index = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const size = bytes / 1024 ** index;
  return `${size >= 100 || index === 0 ? size.toFixed(0) : size.toFixed(1)} ${units[index]}`;
}

export function formatSeconds(value) {
  const seconds = Math.max(0, Math.floor(Number(value) || 0));
  if (!seconds) return '00:00';
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  return hours
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`
    : `${minutes}:${String(rest).padStart(2, '0')}`;
}

export function episodeNumberLabel(episode, kind = 'series') {
  if (!episode) return '正片';
  if (episode.episodeNumber === null || episode.episodeNumber === undefined) {
    return episode.airDate || episode.title || '正片';
  }
  const prefix = kind === 'variety' ? '期' : '集';
  return `${episode.episodeNumber}${prefix}`;
}

export function episodeFullLabel(episode, kind = 'series') {
  const number = episodeNumberLabel(episode, kind);
  const season = episode.seasonNumber > 1 && kind === 'series' ? `S${String(episode.seasonNumber).padStart(2, '0')} · ` : '';
  const title = episode.title ? ` · ${episode.title}` : '';
  return `${season}${number}${title}`;
}

export function titleInitials(name) {
  if (!name) return '幕';
  return name.replace(/[《》\s]/g, '').slice(0, 2);
}

export function kindLabel(kind) {
  return KIND_LABELS[kind] || '其他';
}
