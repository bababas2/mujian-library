import { parseJsonArray } from './auth.js';

export function mapTitle(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    name: row.name,
    originalName: row.original_name,
    aliases: row.aliases,
    kind: row.kind,
    year: row.year,
    region: row.region,
    language: row.language,
    genres: parseJsonArray(row.genres),
    tags: parseJsonArray(row.tags),
    overview: row.overview,
    posterUrl: row.poster_url,
    airingStatus: row.airing_status,
    addedBy: row.added_by ? Number(row.added_by) : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    episodeCount: Number(row.episode_count || 0),
    watchedCount: Number(row.watched_count || 0),
    sourceCount: Number(row.source_count || 0),
    deadCount: Number(row.dead_count || 0),
    subtitleCount: Number(row.subtitle_count || 0),
    latestAirDate: row.latest_air_date || '',
    personal: row.watch_status ? {
      watchStatus: row.watch_status,
      isFavorite: Boolean(row.is_favorite),
      rating: row.rating,
      privateNote: row.private_note || '',
      updatedAt: row.personal_updated_at,
    } : {
      watchStatus: 'want', isFavorite: false, rating: null, privateNote: '', updatedAt: null,
    },
  };
}

export function mapEpisode(row) {
  return {
    id: Number(row.id),
    titleId: Number(row.title_id),
    seasonNumber: Number(row.season_number),
    episodeNumber: row.episode_number === null ? null : Number(row.episode_number),
    airDate: row.air_date,
    title: row.title,
    duration: row.duration,
    overview: row.overview,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    titleName: row.title_name || '',
    titleKind: row.title_kind || '',
    posterUrl: row.poster_url || '',
    airingStatus: row.airing_status || '',
    progress: row.status ? {
      status: row.status,
      positionSeconds: Number(row.position_seconds || 0),
      durationSeconds: Number(row.duration_seconds || 0),
      lastSourceId: row.last_source_id ? Number(row.last_source_id) : null,
      lastNetdiskFid: row.last_netdisk_fid || '',
      lastSubtitleId: row.last_subtitle_id ? Number(row.last_subtitle_id) : null,
      manuallyCompleted: Boolean(row.manually_completed),
      updatedAt: row.progress_updated_at,
    } : {
      status: 'unwatched', positionSeconds: 0, durationSeconds: 0,
      lastSourceId: null, lastNetdiskFid: '', lastSubtitleId: null, manuallyCompleted: false, updatedAt: null,
    },
  };
}

export function mapVersion(row) {
  return {
    id: Number(row.id),
    episodeId: Number(row.episode_id),
    name: row.name,
    quality: row.quality,
    duration: row.duration,
    note: row.note,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function sourcePlatformForUrl(url, platform) {
  return /^https?:\/\/t\.cn\/[a-z0-9]+(?:\/)?(?:[?#]|$)/i.test(url) ? 'weibo' : platform;
}

export function mapSource(row) {
  return {
    id: Number(row.id),
    episodeId: Number(row.episode_id),
    versionId: row.version_id ? Number(row.version_id) : null,
    platform: sourcePlatformForUrl(row.url, row.platform),
    url: row.url,
    extractCode: row.extract_code,
    archivePassword: row.archive_password,
    status: row.status,
    quality: row.quality,
    groupId: row.group_id ? Number(row.group_id) : null,
    groupName: row.group_name || '',
    publisher: row.publisher,
    note: row.note,
    lastCheckedAt: row.last_checked_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    titleId: row.title_id ? Number(row.title_id) : null,
    titleName: row.title_name || '',
    titleKind: row.title_kind || '',
    episodeTitle: row.episode_title || '',
    episodeNumber: row.episode_number === null || row.episode_number === undefined ? null : Number(row.episode_number),
    seasonNumber: row.season_number === null || row.season_number === undefined ? null : Number(row.season_number),
    airDate: row.air_date || '',
  };
}

export function mapSubtitle(row) {
  return {
    id: Number(row.id),
    episodeId: Number(row.episode_id),
    versionId: row.version_id ? Number(row.version_id) : null,
    groupId: row.group_id ? Number(row.group_id) : null,
    groupName: row.group_name || '',
    language: row.language,
    variant: row.variant,
    format: row.format,
    isEmbedded: Boolean(row.is_embedded),
    fileName: row.file_name,
    mimeType: row.mime_type,
    size: Number(row.size || 0),
    note: row.note,
    isDefault: Boolean(row.is_default),
    uploadedBy: row.uploaded_by ? Number(row.uploaded_by) : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    titleId: row.title_id ? Number(row.title_id) : null,
    titleName: row.title_name || '',
    titleKind: row.title_kind || '',
    episodeTitle: row.episode_title || '',
    episodeNumber: row.episode_number === null || row.episode_number === undefined ? null : Number(row.episode_number),
    seasonNumber: row.season_number === null || row.season_number === undefined ? null : Number(row.season_number),
    airDate: row.air_date || '',
    hasFile: Boolean(row.stored_name),
  };
}

export function mapParser(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    name: row.name,
    urlTemplate: row.url_template,
    enabled: Boolean(row.enabled),
    sortOrder: Number(row.sort_order || 0),
    note: row.note || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export const titleSelect = `
  SELECT t.*,
    ut.watch_status, ut.is_favorite, ut.rating, ut.private_note, ut.updated_at AS personal_updated_at,
    (SELECT COUNT(*) FROM episodes e WHERE e.title_id = t.id) AS episode_count,
    (SELECT COUNT(*) FROM episodes e JOIN progress p ON p.episode_id = e.id AND p.user_id = @userId AND p.status = 'watched' WHERE e.title_id = t.id) AS watched_count,
    (SELECT COUNT(*) FROM episodes e JOIN sources s ON s.episode_id = e.id WHERE e.title_id = t.id) AS source_count,
    (SELECT COUNT(*) FROM episodes e JOIN sources s ON s.episode_id = e.id WHERE e.title_id = t.id AND s.status = 'dead') AS dead_count,
    (SELECT COUNT(*) FROM episodes e JOIN subtitles sub ON sub.episode_id = e.id WHERE e.title_id = t.id) AS subtitle_count,
    (SELECT MAX(e.air_date) FROM episodes e WHERE e.title_id = t.id) AS latest_air_date
  FROM titles t
  LEFT JOIN user_titles ut ON ut.title_id = t.id AND ut.user_id = @userId
`;

export function episodeSelect(userId) {
  return `
    SELECT e.*, t.name AS title_name, t.kind AS title_kind, t.poster_url, t.airing_status,
      p.status, p.position_seconds, p.duration_seconds, p.last_source_id, p.last_netdisk_fid,
      p.last_subtitle_id, p.manually_completed, p.updated_at AS progress_updated_at
    FROM episodes e
    JOIN titles t ON t.id = e.title_id
    LEFT JOIN progress p ON p.episode_id = e.id AND p.user_id = ${Number(userId)}
  `;
}

export const sourceSelect = `
  SELECT s.*, g.name AS group_name,
    e.title_id, e.title AS episode_title, e.episode_number, e.season_number, e.air_date,
    t.name AS title_name, t.kind AS title_kind
  FROM sources s
  LEFT JOIN title_groups g ON g.id = s.group_id
  JOIN episodes e ON e.id = s.episode_id
  JOIN titles t ON t.id = e.title_id
`;

export const subtitleSelect = `
  SELECT sub.*, g.name AS group_name,
    e.title_id, e.title AS episode_title, e.episode_number, e.season_number, e.air_date,
    t.name AS title_name, t.kind AS title_kind
  FROM subtitles sub
  LEFT JOIN title_groups g ON g.id = sub.group_id
  JOIN episodes e ON e.id = sub.episode_id
  JOIN titles t ON t.id = e.title_id
`;
