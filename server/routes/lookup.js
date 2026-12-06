import express from 'express';
import { HttpError, optionalUrl } from '../auth.js';
import { config } from '../config.js';
import { signStreamUrl } from '../stream.js';

const router = express.Router();

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
const BILIBILI_HOSTS = new Set(['bilibili.com', 'www.bilibili.com', 'm.bilibili.com', 'b23.tv']);
const DOUBAN_HOSTS = new Set(['movie.douban.com', 'm.douban.com', 'www.douban.com', 'douban.com']);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function arr(value) {
  if (Array.isArray(value)) return value.map((item) => String(item ?? '').trim()).filter(Boolean);
  if (typeof value === 'string' && value.trim()) return [value.trim()];
  return [];
}

function parseInputUrl(value, message) {
  const raw = optionalUrl(value, '链接');
  try {
    return new URL(raw);
  } catch {
    throw new HttpError(400, message);
  }
}

/* ------------------------------ B 站官方内嵌 ------------------------------ */

function parseBilibili(url) {
  if (!BILIBILI_HOSTS.has(url.hostname.toLowerCase())) return null;
  if (/\/bangumi\/play\/(ep|ss)/i.test(url.pathname)) return { supported: false, reason: 'bangumi' };
  const bv = url.pathname.match(/\/video\/(BV[0-9A-Za-z]{10})/);
  const av = url.pathname.match(/\/video\/av(\d+)/i);
  if (!bv && !av) return null;
  const requested = Number(url.searchParams.get('p') || 1);
  const page = Number.isInteger(requested) && requested >= 1 && requested <= 999 ? requested : 1;
  const query = bv ? `bvid=${bv[1]}` : `aid=${av[1]}`;
  return {
    supported: true,
    bvid: bv ? bv[1] : null,
    aid: bv ? null : Number(av[1]),
    page,
    embedUrl: `https://player.bilibili.com/player.html?${query}&page=${page}&high_quality=1&danmaku=0&autoplay=0`,
    canonicalUrl: `https://www.bilibili.com/video/${bv ? bv[1] : `av${av[1]}`}${page > 1 ? `?p=${page}` : ''}`,
  };
}

async function resolveShortLink(start) {
  let current = start;
  for (let hop = 0; hop < 3; hop += 1) {
    const response = await fetch(current, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
    response.body?.cancel?.();
    if (!REDIRECT_STATUSES.has(response.status)) return current;
    const location = response.headers.get('location');
    if (!location) return null;
    let next;
    try {
      next = new URL(location, current);
    } catch {
      return null;
    }
    if (next.protocol !== 'https:' || !BILIBILI_HOSTS.has(next.hostname.toLowerCase())) return null;
    current = next.toString();
  }
  return null;
}

/* --------------------------- B 站真实流（需 Cookie） --------------------------- */

const streamCache = new Map();
const STREAM_CACHE_TTL = 5 * 60 * 1000;
const BILIBILI_REFERER = 'https://www.bilibili.com/';

function readStreamCache(key) {
  const hit = streamCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > STREAM_CACHE_TTL) {
    streamCache.delete(key);
    return null;
  }
  return hit.payload;
}

function writeStreamCache(key, payload) {
  if (streamCache.size >= 100) {
    const oldest = streamCache.keys().next().value;
    if (oldest !== undefined) streamCache.delete(oldest);
  }
  streamCache.set(key, { at: Date.now(), payload });
}

async function resolveBilibiliStream(parsed, qn) {
  const base = config.bilibiliApiBase.replace(/\/+$/, '');
  const query = parsed.bvid ? `bvid=${parsed.bvid}` : `aid=${parsed.aid}`;
  const cookie = config.bilibiliCookie;
  const view = await fetchJson(`${base}/x/web-interface/view?${query}`, { referer: BILIBILI_REFERER, cookie });
  const pages = view.ok ? view.data?.data?.pages : null;
  if (!Array.isArray(pages) || pages.length === 0) {
    return { error: view.data?.message || '无法读取 B 站视频信息' };
  }
  const page = pages[Math.min(parsed.page, pages.length) - 1];
  const cid = page?.cid;
  if (!cid) return { error: '无法读取这个分 P 的信息' };
  const requested = Number.isInteger(qn) && qn > 0 ? qn : 80;
  const play = await fetchJson(
    `${base}/x/player/playurl?${query}&cid=${cid}&qn=${requested}&fnval=1&platform=html5&high_quality=1`,
    { referer: BILIBILI_REFERER, cookie },
  );
  const data = play.ok ? play.data?.data : null;
  const durl = Array.isArray(data?.durl) ? data.durl[0] : null;
  if (!durl?.url) {
    return { error: play.data?.message || 'B 站没有返回可播放地址（Cookie 可能已失效）' };
  }
  const descriptions = Array.isArray(data.accept_description) ? data.accept_description : [];
  const qualities = (Array.isArray(data.accept_quality) ? data.accept_quality : [])
    .map((value, index) => ({ qn: Number(value), label: String(descriptions[index] || `${value}P`) }))
    .filter((item) => Number.isInteger(item.qn) && item.qn > 0);
  const timelength = Number(data.timelength);
  const durationSeconds = timelength > 0 ? timelength / 1000 : Number(page.duration) || 0;
  return {
    streamUrl: `/api/proxy/stream?token=${encodeURIComponent(signStreamUrl(durl.url))}`,
    currentQn: Number(data.quality) || requested,
    qualities,
    durationSeconds: durationSeconds > 0 ? durationSeconds : null,
    videoTitle: String(view.data?.data?.title || '').trim(),
    posterUrl: String(view.data?.data?.pic || '').trim(),
  };
}

router.get('/bilibili', async (req, res) => {
  const message = '链接不是可站内播放的 B 站视频';
  let url = parseInputUrl(req.query.url, message);
  if (url.protocol !== 'https:') throw new HttpError(400, message);
  if (url.hostname.toLowerCase() === 'b23.tv') {
    const resolved = await resolveShortLink(url.toString()).catch(() => null);
    if (!resolved) throw new HttpError(502, '短链解析失败');
    url = new URL(resolved);
  }
  const parsed = parseBilibili(url);
  if (!parsed) throw new HttpError(400, message);
  if (parsed.supported === false) return res.json({ ...parsed, mode: 'embed', streamError: null });
  if (!config.bilibiliCookie) {
    return res.json({ ...parsed, mode: 'embed', streamError: '未配置 B 站 Cookie，清晰度受限' });
  }
  const requested = Number(req.query.qn);
  const wanted = Number.isInteger(requested) && requested > 0 ? requested : 80;
  const cacheKey = `${parsed.bvid || `av${parsed.aid}`}:${parsed.page}:${wanted}`;
  const cached = readStreamCache(cacheKey);
  if (cached) return res.json({ ...parsed, mode: 'stream', ...cached });
  const stream = await resolveBilibiliStream(parsed, wanted);
  if (stream.streamUrl) {
    writeStreamCache(cacheKey, stream);
    return res.json({ ...parsed, mode: 'stream', ...stream });
  }
  res.json({ ...parsed, mode: 'embed', streamError: stream.error });
});

router.get('/status', (_req, res) => {
  res.json({ bilibiliCookie: Boolean(config.bilibiliCookie) });
});

/* -------------------------------- 豆瓣识别 -------------------------------- */

const doubanCache = new Map();
const CACHE_TTL = 30 * 60 * 1000;
const CACHE_MAX = 200;
const MAX_BYTES = 512 * 1024;

function readCache(id) {
  const hit = doubanCache.get(id);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL) {
    doubanCache.delete(id);
    return null;
  }
  return hit.payload;
}

function writeCache(id, payload) {
  if (doubanCache.size >= CACHE_MAX) {
    const oldest = doubanCache.keys().next().value;
    if (oldest !== undefined) doubanCache.delete(oldest);
  }
  doubanCache.set(id, { at: Date.now(), payload });
}

async function fetchJson(url, { referer, cookie } = {}) {
  try {
    const response = await fetch(url, {
      headers: {
        'User-Agent': BROWSER_UA,
        Accept: 'application/json, text/plain, */*',
        ...(referer ? { Referer: referer } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return { ok: false, status: response.status, data: null };
    const reader = response.body?.getReader();
    if (!reader) return { ok: false, status: response.status, data: null };
    const chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) {
        await reader.cancel();
        return { ok: false, status: 413, data: null };
      }
      chunks.push(Buffer.from(value));
    }
    return { ok: true, status: response.status, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  } catch {
    return { ok: false, status: 0, data: null };
  }
}

function doubanId(input) {
  const raw = String(input ?? '').trim();
  if (/^\d{1,12}$/.test(raw)) return raw;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (!DOUBAN_HOSTS.has(url.hostname.toLowerCase())) return null;
  const match = url.pathname.match(/\/(?:movie\/)?subject\/(\d{1,12})/);
  return match ? match[1] : null;
}

function validYear(value) {
  const year = Number(value);
  return Number.isInteger(year) && year > 1888 && year < 2100 ? year : null;
}

function doubanKind(subtype, genres) {
  const type = String(subtype || '').toLowerCase();
  if (type === 'movie') return 'movie';
  if (type === 'tv') return /真人秀|综艺|脱口秀|选秀/.test(genres.join(' ')) ? 'variety' : 'series';
  return null;
}

function mapDoubanDetail(detail) {
  const fields = {};
  if (detail.title) fields.name = String(detail.title).trim();
  if (detail.original_title) fields.originalName = String(detail.original_title).trim();
  const aka = arr(detail.aka);
  if (aka.length) fields.aliases = aka.slice(0, 10).join('、');
  const year = validYear(detail.year);
  if (year) fields.year = year;
  const countries = arr(detail.countries);
  if (countries.length) fields.region = countries.join(' / ');
  const languages = arr(detail.languages);
  if (languages.length) fields.language = languages.join(' / ');
  const genres = arr(detail.genres);
  if (genres.length) fields.genres = genres.slice(0, 20).join('、');
  if (detail.intro) fields.overview = String(detail.intro).trim();
  const poster = detail.pic?.large || detail.pic?.normal || detail.cover_url || detail.cover?.large;
  if (typeof poster === 'string' && /^https?:\/\//.test(poster)) fields.posterUrl = poster;
  const kind = doubanKind(detail.subtype || detail.type, genres);
  if (kind) fields.kind = kind;
  const rating = Number(detail.rating?.value);
  return { fields, doubanRating: Number.isFinite(rating) && rating > 0 ? rating : null };
}

function mapDoubanAbstract(subject) {
  const fields = {};
  const cleaned = String(subject.title || '').trim().replace(/\s*[(（]\s*\d{4}\s*[)）]\s*$/, '').trim();
  const split = cleaned.match(/^(.*[\u4e00-\u9fff])\s+([A-Za-z0-9][\w\s:.'\-&]*)$/);
  if (split) {
    fields.name = split[1].trim();
    fields.originalName = split[2].trim();
  } else if (cleaned) {
    fields.name = cleaned;
  }
  const year = validYear(subject.release_year);
  if (year) fields.year = year;
  if (subject.region) fields.region = String(subject.region).trim();
  const types = arr(subject.types);
  if (types.length) fields.genres = types.slice(0, 20).join('、');
  const kind = doubanKind(subject.subtype, types);
  if (kind) fields.kind = kind;
  const rating = Number(subject.rate);
  return { fields, doubanRating: Number.isFinite(rating) && rating > 0 ? rating : null };
}

async function loadDouban(id) {
  const doubanUrl = `https://movie.douban.com/subject/${id}/`;
  const detail = await fetchJson(`https://m.douban.com/rexxar/api/v2/movie/${id}`, {
    referer: `https://m.douban.com/movie/subject/${id}/`,
  });
  if (detail.ok && detail.data?.title) {
    const mapped = mapDoubanDetail(detail.data);
    return { title: mapped.fields, doubanRating: mapped.doubanRating, doubanUrl, source: 'detail' };
  }
  const abstract = await fetchJson(`https://movie.douban.com/j/subject_abstract?subject_id=${id}`);
  const subject = abstract.ok ? abstract.data?.subject : null;
  if (subject?.title) {
    const mapped = mapDoubanAbstract(subject);
    return { title: mapped.fields, doubanRating: mapped.doubanRating, doubanUrl, source: 'abstract' };
  }
  if (detail.status === 404 || abstract.status === 404 || abstract.ok) {
    throw new HttpError(404, '豆瓣没有这部作品');
  }
  throw new HttpError(502, '豆瓣接口暂时不可用，请稍后重试');
}

router.get('/douban', async (req, res) => {
  const id = doubanId(req.query.url);
  if (!id) throw new HttpError(400, '无法识别豆瓣链接');
  const cached = readCache(id);
  if (cached) return res.json(cached);
  const payload = await loadDouban(id);
  writeCache(id, payload);
  res.json(payload);
});

export default router;
