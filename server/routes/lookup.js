import express from 'express';
import { HttpError, optionalUrl, requireAdmin } from '../auth.js';
import { config } from '../config.js';
import { platformCookie, hasSavedPlatformCookie, platformCookieVersion, setPlatformCookie } from '../platform-cookies.js';
import { signStreamUrl, safeHostOf } from '../stream.js';
import { netdiskCookieStatus, resolveNetdisk } from './netdisk.js';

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

async function resolveShortLink(start, allowedHosts = BILIBILI_HOSTS) {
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
    if (next.protocol !== 'https:' || !allowedHosts.has(next.hostname.toLowerCase())) return null;
    current = next.toString();
  }
  return null;
}

/* --------------------------- B 站真实流（需 Cookie） --------------------------- */

const streamCache = new Map();
const STREAM_CACHE_TTL = 5 * 60 * 1000;
const bilibiliQualityCatalog = new Map();
const BILIBILI_QUALITY_TTL = 20 * 60 * 1000;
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

function mergeBilibiliQualities(key, stream, isFresh) {
  if (stream.authRejected) {
    bilibiliQualityCatalog.delete(key);
    for (const cacheKey of streamCache.keys()) {
      if (cacheKey.startsWith(`${key}:`)) streamCache.delete(cacheKey);
    }
  }
  const now = Date.now();
  const previous = bilibiliQualityCatalog.get(key);
  const known = new Map([...(previous || [])].filter(([, entry]) => now - entry.at < BILIBILI_QUALITY_TTL));
  const current = new Map((stream.qualities || []).map((item) => [item.key, item]));
  if (isFresh) for (const [id, item] of current) known.set(id, { item, at: now });
  if (known.size) {
    if (!bilibiliQualityCatalog.has(key) && bilibiliQualityCatalog.size >= 100) {
      bilibiliQualityCatalog.delete(bilibiliQualityCatalog.keys().next().value);
    }
    bilibiliQualityCatalog.set(key, known);
  } else {
    bilibiliQualityCatalog.delete(key);
  }
  const qualities = [...current.values()];
  for (const [id, { item }] of known) {
    if (!current.has(id)) qualities.push({ ...item, needsRefresh: true });
  }
  qualities.sort((a, b) => Number(b.key.slice(1)) - Number(a.key.slice(1)));
  return {
    ...stream,
    qualities,
    qualityNotice: qualities.some((item) => item.needsRefresh)
      ? '这次接口只返回了部分画质。标为「可重试」的档位以前可用，选择后会重新取流。'
      : stream.qualityNotice,
  };
}

/**
 * Range 探测直链是否可用（手动跟随重定向）。
 * B 站 playurl 会返回主节点 + 备用节点，不同地区/网络能连上的节点不同，
 * 解析阶段就挑一个确认可用的，避免浏览器端播放器报流加载失败。
 */
async function probeStreamUrl(url, { referer }) {
  let current = String(url);
  for (let hop = 0; hop <= 4; hop += 1) {
    let response;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      try {
        response = await fetch(current, {
          headers: {
            'User-Agent': BROWSER_UA,
            Accept: '*/*',
            Range: 'bytes=0-1023',
            ...(referer ? { Referer: referer } : {}),
          },
          redirect: 'manual',
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
    } catch {
      return { ok: false, status: 0, host: safeHostOf(current) };
    }
    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get('location');
      response.body?.cancel?.();
      if (!location) return { ok: false, status: response.status, host: safeHostOf(current) };
      try {
        current = new URL(location, current).toString();
      } catch {
        return { ok: false, status: response.status, host: safeHostOf(current) };
      }
      continue;
    }
    response.body?.cancel?.();
    return { ok: response.status === 200 || response.status === 206, status: response.status, host: safeHostOf(current) };
  }
  return { ok: false, status: 0, host: safeHostOf(current) };
}

function qnLabelsOf(data) {
  const descriptions = Array.isArray(data.accept_description) ? data.accept_description : [];
  const map = new Map();
  (Array.isArray(data.accept_quality) ? data.accept_quality : []).forEach((value, index) => {
    map.set(Number(value), String(descriptions[index] || `${value}P`));
  });
  return map;
}

/** MP4 直链模式（durl）：单文件、浏览器原生播放，清晰度上限受 MP4 编码限制。 */
async function buildBilibiliStream(parsed, cid, qnNumber, platform, meta) {
  const base = config.bilibiliApiBase.replace(/\/+$/, '');
  const query = parsed.bvid ? `bvid=${parsed.bvid}` : `aid=${parsed.aid}`;
  const cookie = platformCookie('bilibili');
  // platform=pc 在登录 Cookie 下可拿到 1080P 的 MP4；html5 最高只有 720P，作为兜底链路。
  const play = await fetchJson(
    `${base}/x/player/playurl?${query}&cid=${cid}&qn=${qnNumber}&fnval=1&fnver=0&fourk=1&platform=${platform}&high_quality=1`,
    { referer: BILIBILI_REFERER, cookie, redirect: 'error' },
  );
  const data = play.ok ? play.data?.data : null;
  const durl = Array.isArray(data?.durl) ? data.durl[0] : null;
  if (!durl?.url) {
    return { error: play.data?.message || 'B 站没有返回可播放地址（Cookie 可能已失效）' };
  }
  const candidates = [durl.url, ...(Array.isArray(durl.backup_url) ? durl.backup_url : [])]
    .map((item) => String(item).trim())
    .filter(Boolean)
    .slice(0, 3);
  let lastProbe = null;
  let chosen = null;
  for (const candidate of candidates) {
    const probe = await probeStreamUrl(candidate, { referer: BILIBILI_REFERER });
    if (probe.ok) {
      chosen = candidate;
      break;
    }
    lastProbe = probe;
  }
  if (!chosen) {
    // 服务器侧 probe 不通不代表浏览器端不能播放（尤其海外/边缘 CDN 节点），
    // 让浏览器通过代理自行尝试第一个候选地址，失败时再报播放器错误。
    chosen = candidates[0];
    console.warn(`[bilibili] 服务器探测 B 站节点均失败，仍返回首个候选让浏览器代理尝试：${lastProbe?.host || 'unknown'} ${lastProbe?.status || ''}`);
  }
  const descriptions = Array.isArray(data.accept_description) ? data.accept_description : [];
  const qualities = (Array.isArray(data.accept_quality) ? data.accept_quality : [])
    .map((value, index) => ({ key: String(value), label: String(descriptions[index] || `${value}P`) }))
    .filter((item) => /^\d+$/.test(item.key) && Number(item.key) > 0);
  const timelength = Number(data.timelength);
  const durationSeconds = timelength > 0 ? timelength / 1000 : Number(meta?.duration) || 0;
  const quality = Number(data.quality) || Number(qnNumber);
  const labels = qnLabelsOf(data);
  return {
    streamType: 'mp4',
    // provider 标记让代理对第三方边缘 CDN 域名也补上 B 站 Referer（无 Referer 会 403）。
    streamUrl: `/api/proxy/stream?token=${encodeURIComponent(signStreamUrl(chosen, { provider: 'bilibili' }))}`,
    currentKey: `m${quality}`,
    qualities: [{ key: `m${quality}`, label: `${labels.get(quality) || `${quality}P`} · MP4` }],
    durationSeconds: durationSeconds > 0 ? durationSeconds : null,
    videoTitle: meta?.title || '',
    posterUrl: meta?.pic || '',
  };
}

const BILIBILI_HDR_QN = 125;
const BILIBILI_DASH_FLAGS = 16 | 64 | 128; // DASH、HDR、4K

/**
 * DASH 分片模式（fnval=16）：1080P+/4K 的唯一来源，音视频分离的 fMP4 流（m4s）。
 * 每个清晰度可能同时有 H.265/H.264 两路，优先 H.264（MSE 兼容性最好）。
 * 返回 pick(qn) 在真正选定档位时才做节点探测与签名，避免浪费请求。
 */
async function buildBilibiliDash(parsed, cid, meta, requestedQn) {
  const base = config.bilibiliApiBase.replace(/\/+$/, '');
  const query = parsed.bvid ? `bvid=${parsed.bvid}` : `aid=${parsed.aid}`;
  const cookie = platformCookie('bilibili');
  let dashError = 'B 站没有返回 DASH 分片流';
  let authRejected = false;
  async function loadDash(qn, flags) {
    const play = await fetchJson(
      `${base}/x/player/playurl?${query}&cid=${cid}&qn=${qn}&fnval=${flags}&fnver=0&fourk=1&platform=pc&high_quality=1`,
      { referer: BILIBILI_REFERER, cookie, redirect: 'error' },
    );
    const data = play.ok ? play.data?.data : null;
    authRejected ||= [401, 403].includes(play.status) || [-101, -111].includes(Number(play.data?.code));
    if (!play.ok) dashError = `B 站高清接口请求失败（HTTP ${play.status || '连接失败'}）`;
    else if (play.data?.code) dashError = `B 站高清接口返回错误（${play.data.code}）`;
    const video = data?.dash?.video;
    const audio = data?.dash?.audio;
    return Array.isArray(video) && video.length && Array.isArray(audio) && audio.length ? data : null;
  }

  let data = await loadDash(BILIBILI_HDR_QN, BILIBILI_DASH_FLAGS);
  if (!data || (requestedQn && requestedQn !== BILIBILI_HDR_QN
    && !data.dash.video.some((item) => Number(item.id) === requestedQn && item.base_url))) {
    const fallback = await loadDash(requestedQn === BILIBILI_HDR_QN ? 120 : requestedQn || 120, 16);
    if (!data || fallback?.dash.video.some((item) => Number(item.id) === requestedQn && item.base_url)) data = fallback;
  }
  const dash = data?.dash;
  if (!dash) {
    return { error: dashError, authRejected };
  }
  const labels = qnLabelsOf(data);
  const codecRank = (item) => (/avc1/i.test(String(item.codecs)) ? 0 : /hev1|hvc1/i.test(String(item.codecs)) ? 1 : 2);
  const byQn = new Map();
  for (const item of dash.video) {
    const qn = Number(item.id);
    if (!qn || !item.base_url) continue;
    const prev = byQn.get(qn);
    if (!prev || codecRank(item) < codecRank(prev)) byQn.set(qn, item);
  }
  if (byQn.size === 0) return { error: 'B 站 DASH 流缺少可用的视频档位' };
  const audio = dash.audio.slice().sort((a, b) => Number(b.bandwidth) - Number(a.bandwidth))[0];
  if (!audio?.base_url) return { error: 'B 站 DASH 流缺少可用的音频轨' };

  const qualities = [...byQn.keys()].sort((a, b) => b - a).map((qn) => {
    const videoCodecs = String(byQn.get(qn).codecs || '');
    const hevc = /hev1|hvc1/i.test(videoCodecs);
    const hdr = qn === BILIBILI_HDR_QN;
    const label = hdr ? 'HDR 真彩' : labels.get(qn) || `${qn}P`;
    return { key: `d${qn}`, label: `${label}${hevc ? '（HEVC）' : ''}`, videoCodecs, ...(hdr ? { hdr } : {}) };
  });
  const timelength = Number(data.timelength);
  const durationSeconds = timelength > 0 ? timelength / 1000 : Number(meta?.duration) || 0;

  const pickReachable = async (entry) => {
    const candidates = [entry.base_url, ...(Array.isArray(entry.backup_url) ? entry.backup_url : [])]
      .map((item) => String(item).trim())
      .filter(Boolean)
      .slice(0, 3);
    for (const candidate of candidates) {
      const probe = await probeStreamUrl(candidate, { referer: BILIBILI_REFERER });
      if (probe.ok) return candidate;
    }
    // 服务器侧探测失败时仍让浏览器端通过代理尝试主地址，避免高画质被错误丢弃。
    console.warn(`[bilibili] DASH 节点服务器探测失败，fallback 到 base_url：${safeHostOf(entry.base_url)}`);
    return entry.base_url;
  };

  return {
    byQn,
    qualities,
    async pick(qn) {
      // 未指定档位时优先选 H.264（avc1）：MSE 兼容性最好，4K 档常常只有 HEVC，
      // 盲选最高档会导致初始化成功但解码黑屏，宁可选 AVC 的 1080P。
      const keys = [...byQn.keys()].filter((key) => key !== BILIBILI_HDR_QN);
      if (qn === BILIBILI_HDR_QN && !byQn.has(qn)) return { error: 'B 站未提供这个片源的 HDR 档位' };
      if (qn && !byQn.has(qn)) return { error: 'B 站这次未返回所选画质，可以重新解析后再试' };
      let target = null;
      if (qn && byQn.get(qn)) {
        target = qn;
      } else {
        const avcKeys = keys.filter((key) => /avc1/i.test(String(byQn.get(key).codecs)));
        target = keys.length ? Math.max(...(avcKeys.length ? avcKeys : keys)) : null;
      }
      const video = byQn.get(target);
      if (!video) return { error: '没有找到这一清晰度的 DASH 分片' };
      const [videoUrl, audioUrl] = await Promise.all([
        pickReachable(video),
        pickReachable(audio).then((url) => url || audio.base_url),
      ]);
      if (!videoUrl) return { error: 'B 站 DASH 节点不可用，可稍后重试' };
      return {
        streamType: 'dash',
        videoUrl: `/api/proxy/stream?token=${encodeURIComponent(signStreamUrl(videoUrl, { provider: 'bilibili' }))}`,
        audioUrl: `/api/proxy/stream?token=${encodeURIComponent(signStreamUrl(audioUrl, { provider: 'bilibili' }))}`,
        videoCodecs: String(video.codecs || ''),
        audioCodecs: String(audio.codecs || ''),
        currentKey: `d${video.id}`,
        ...(target === BILIBILI_HDR_QN ? { hdr: true } : {}),
        qualities,
        durationSeconds: durationSeconds > 0 ? durationSeconds : null,
        videoTitle: meta?.title || '',
        posterUrl: meta?.pic || '',
      };
    },
  };
}

async function resolveBilibiliStream(parsed, qnKey) {
  const base = config.bilibiliApiBase.replace(/\/+$/, '');
  const query = parsed.bvid ? `bvid=${parsed.bvid}` : `aid=${parsed.aid}`;
  const cookie = platformCookie('bilibili');
  let meta = null;
  let cid = null;
  const view = await fetchJson(`${base}/x/web-interface/view?${query}`, { referer: BILIBILI_REFERER, cookie, redirect: 'error' });
  const pages = view.ok ? view.data?.data?.pages : null;
  if (Array.isArray(pages) && pages.length > 0) {
    const page = pages[Math.min(parsed.page, pages.length) - 1];
    cid = page?.cid;
    meta = {
      title: String(view.data?.data?.title || '').trim(),
      pic: String(view.data?.data?.pic || '').trim(),
      duration: Number(page?.duration) || 0,
    };
  } else {
    // view 接口可能被风控拦截：改用轻量的分 P 列表接口兜底。
    const pagelist = await fetchJson(`${base}/x/player/pagelist?${query}`, { referer: BILIBILI_REFERER, cookie, redirect: 'error' });
    const list = pagelist.ok ? pagelist.data?.data : null;
    if (Array.isArray(list) && list.length > 0) {
      const page = list[Math.min(parsed.page, list.length) - 1];
      cid = page?.cid;
      meta = { title: '', pic: '', duration: Number(page?.duration) || 0 };
    }
  }
  if (!cid) {
    return { error: view.ok ? '无法读取这个分 P 的信息' : '无法读取 B 站视频信息（接口被风控或 Cookie 失效）' };
  }

  const wanted = String(qnKey || 'auto');
  const dashQn = wanted.match(/^d(\d+)$/)?.[1];
  // MP4 回退仅改变当前播放方式，不能同时移除1080P/4K的DASH切换入口。
  const dashResult = await buildBilibiliDash(parsed, cid, meta, Number(dashQn) || null).catch(() => null);
  const dash = dashResult?.byQn ? dashResult : null;
  const dashOnly = wanted === 'd';
  const mp4Qn = wanted.match(/^[md](\d+)$/)?.[1] || (/^\d+$/.test(wanted) ? wanted : '80');

  console.log(`[bilibili] ${parsed.bvid || `av${parsed.aid}`} p${parsed.page} 请求=${wanted} DASH 档位=[${dash ? [...dash.byQn.keys()].sort((a, b) => b - a).join(',') : '无'}]`);

  // 明确选择 DASH（d / d数字）时才走分片引擎；自动档一律以 MP4 直链打底（兼容性最好），
  // 并把 DASH 档位合并进清晰度列表供用户手动切换（选择后由播放页回退链兜底）。
  if (dash && (dashQn || dashOnly)) {
    const dashResult = await dash.pick(dashQn ? Number(dashQn) : null);
    if (dashResult.videoUrl) {
      console.log(`[bilibili] 使用 DASH ${dashResult.currentKey}`);
      return dashResult;
    }
    console.warn(`[bilibili] DASH 取链失败：${dashResult.error}`);
    return { error: dashResult.error, qualities: dash.qualities };
  }

  let attempt = null;
  if (!dashQn && !dashOnly) {
    attempt = await buildBilibiliStream(parsed, cid, mp4Qn, 'pc', meta);
    if (!attempt.streamUrl) {
      // PC 接口/节点全部不可用时退回 html5 链路（最高 720P），保证至少能看。
      const fallback = await buildBilibiliStream(parsed, cid, mp4Qn, 'html5', meta);
      if (fallback.streamUrl) attempt = fallback;
    }
    if (attempt.streamUrl && dash) {
      attempt.qualities = [...(attempt.qualities || []), ...dash.qualities.filter((item) => !attempt.qualities.some((q) => q.key === item.key))];
    }
  }

  if (attempt?.streamUrl) {
    if (!dash) attempt.qualityNotice = `${dashResult?.error || '暂未取得高清分片列表'}；当前显示实际可用的 MP4 画质，可稍后重试或使用官方播放器。`;
    return { ...attempt, authRejected: dashResult?.authRejected };
  }
  return { error: attempt?.error || dashResult?.error || '无法获取 B 站播放地址',
    authRejected: dashResult?.authRejected, qualities: dash?.qualities };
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
  if (!platformCookie('bilibili')) {
    return res.json({ ...parsed, mode: 'embed', streamError: '未配置 B 站 Cookie，清晰度受限' });
  }
  const wanted = /^(m\d*|d\d*)$/.test(String(req.query.qn || '')) ? String(req.query.qn) : 'auto';
  const identity = `bilibili:${platformCookieVersion('bilibili')}:${parsed.bvid || `av${parsed.aid}`}:${parsed.page}`;
  const cacheKey = `${identity}:${wanted}`;
  const cached = req.query.refresh === '1' ? null : readStreamCache(cacheKey);
  if (cached) return res.json({ ...parsed, mode: 'stream', ...mergeBilibiliQualities(identity, cached, false) });
  const stream = await resolveBilibiliStream(parsed, wanted);
  const result = mergeBilibiliQualities(identity, stream, true);
  if (stream.streamUrl || stream.videoUrl) {
    if (!stream.authRejected) writeStreamCache(cacheKey, stream);
    return res.json({ ...parsed, mode: 'stream', ...result });
  }
  res.json({ ...parsed, mode: 'embed', streamError: stream.error, qualities: result.qualities, qualityNotice: result.qualityNotice });
});

let loginCheckCache = { at: 0, valid: null };

function updateBilibiliCookie(cookie) {
  setPlatformCookie('bilibili', cookie);
  loginCheckCache = { at: 0, valid: null };
  bilibiliQualityCatalog.clear();
  for (const key of streamCache.keys()) {
    if (key.startsWith('bilibili:')) streamCache.delete(key);
  }
}

router.put('/bilibili-cookie', requireAdmin, (req, res) => {
  const raw = req.body?.cookie;
  if (typeof raw !== 'string' || raw.length > 8192) throw new HttpError(400, '请输入有效的 B 站 SESSDATA');
  const text = raw.trim().replace(/^cookie:\s*/i, '');
  const session = text.match(/(?:^|;\s*)SESSDATA=([^;]+)/)?.[1]?.trim() || text;
  if (!/^[A-Za-z0-9._,%+~:-]{16,2048}$/.test(session)) {
    throw new HttpError(400, '请输入 SESSDATA 的值，或包含 SESSDATA 的完整 Cookie');
  }
  updateBilibiliCookie(`SESSDATA=${session}`);
  res.status(204).end();
});

router.delete('/bilibili-cookie', requireAdmin, (_req, res) => {
  updateBilibiliCookie('');
  res.status(204).end();
});

for (const [provider, label] of [['quark', '夸克网盘'], ['weibo', '微博']]) {
  router.put(`/${provider}-cookie`, requireAdmin, (req, res) => {
    const raw = req.body?.cookie;
    if (typeof raw !== 'string' || raw.length > 8192) throw new HttpError(400, `请输入${label}的完整 Cookie`);
    const parts = raw.trim().replace(/^cookie:\s*/i, '').split(';').map((part) => part.trim()).filter(Boolean);
    const pair = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+=[\x21-\x3A\x3C-\x7E]*$/;
    if (!parts.length || parts.some((part) => !pair.test(part))) {
      throw new HttpError(400, `请输入${label}的完整 Cookie，格式为名称=值，多项之间用分号分隔`);
    }
    setPlatformCookie(provider, parts.join('; '));
    res.status(204).end();
  });

  router.delete(`/${provider}-cookie`, requireAdmin, (_req, res) => {
    setPlatformCookie(provider, '');
    res.status(204).end();
  });
}

/**
 * 探测 B 站 Cookie 是否真的生效（登录态）。
 * 匿名请求 playurl 最高只给 720P（accept_quality 最大 64），登录后才会出现 80/112/120，
 * 因此用“是否拿到高于 720P 的档位”判断，比 nav 接口更抗风控。
 */
async function bilibiliLoginValid() {
  const cookie = platformCookie('bilibili');
  if (!cookie) return null;
  const version = platformCookieVersion('bilibili');
  if (Date.now() - loginCheckCache.at < 5 * 60 * 1000) return loginCheckCache.valid;
  const base = config.bilibiliApiBase.replace(/\/+$/, '');
  const play = await fetchJson(
    `${base}/x/player/playurl?bvid=BV1GJ411x7h7&cid=91102397&qn=120&fnval=16&fnver=0&fourk=1&platform=pc&high_quality=1`,
    { referer: BILIBILI_REFERER, cookie, redirect: 'error' },
  );
  const qualities = play.ok ? play.data?.data?.accept_quality : null;
  const valid = Array.isArray(qualities) ? qualities.some((value) => Number(value) > 64) : null;
  if (version !== platformCookieVersion('bilibili')) return null;
  loginCheckCache = { at: Date.now(), valid };
  console.log(`[bilibili] Cookie 登录态检测：${valid === null ? '无法检测' : valid ? '有效' : '未返回高清档位'}（返回档位 ${Array.isArray(qualities) ? qualities.join('/') : '无'}）`);
  return valid;
}

router.get('/status', async (_req, res) => {
  let bilibiliLogin = null;
  if (platformCookie('bilibili')) {
    bilibiliLogin = await bilibiliLoginValid().catch(() => null);
  }
  res.json({
    bilibiliCookie: Boolean(platformCookie('bilibili')),
    bilibiliCookieSaved: hasSavedPlatformCookie('bilibili'),
    // null 表示无法判断；false 表示测试视频未返回高于 720P 的档位。
    bilibiliLogin,
    weiboCookie: Boolean(platformCookie('weibo')),
    weiboCookieSaved: hasSavedPlatformCookie('weibo'),
    quarkCookieSaved: hasSavedPlatformCookie('quark'),
    ...netdiskCookieStatus(),
  });
});

/* ------------------------------ 夸克 / UC 网盘 ------------------------------ */

router.get('/netdisk', async (req, res) => {
  const result = await resolveNetdisk(req.query.url, req.query.fid, req.query.pwd, req.query.quality || '', {
    refresh: req.query.refresh === '1', freshStream: req.query.refresh === 'stream',
  });
  res.json(result);
});

/* ------------------------------ 微博视频真实流 ------------------------------ */

const WEIBO_DOMAIN_SUFFIXES = ['weibo.com', 'weibo.cn', 'weibocdn.com'];
const WEIBO_MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const BID_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
const WEIBO_QUALITY_MAP = { '1080p': '1080P', '720p': '720P', '540p': '540P', '480p': '480P', '360p': '360P', hd: '高清', sd: '流畅', ld: '流畅' };
const WEIBO_QUALITY_LABELS = {
  mp4_1080p_mp4: '1080P',
  mp4_720p_mp4: '720P',
  mp4_hd_mp4: '高清',
  stream_url_hd: '高清',
  mp4_hd_url: '高清',
  mp4_ld_mp4: '流畅',
  stream_url: '流畅',
  mp4_sd_url: '流畅',
};
/** 页面域名是否属于微博（含任意子域，如 h5.video.weibo.com）。 */
function isWeiboPageHost(host) {
  const name = String(host || '').toLowerCase();
  return WEIBO_DOMAIN_SUFFIXES.some((suffix) => name === suffix || name.endsWith(`.${suffix}`));
}

/** 微博网页版用 base62 的 bid 表示同一篇内容，这里换算回数字 mid。 */
function weiboBidToMid(bid) {
  const chunks = [];
  for (let end = bid.length; end > 0; end -= 4) chunks.unshift(bid.slice(Math.max(0, end - 4), end));
  let mid = '';
  for (const chunk of chunks) {
    let value = 0n;
    for (const char of chunk) {
      const index = BID_ALPHABET.indexOf(char);
      if (index < 0) return null;
      value = value * 62n + BigInt(index);
    }
    mid += String(value).padStart(7, '0');
  }
  const trimmed = mid.replace(/^0+/, '');
  return /^\d+$/.test(trimmed) ? trimmed : null;
}

function parseWeibo(url) {
  if (!isWeiboPageHost(url.hostname)) return null;
  let pathname = url.pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    // 保留原始路径
  }
  // 路径里直接就带着 oid 的形态：/tv/show/1034:xxx、h5.video.weibo.com/show/1034:xxx 等
  const oidMatch = pathname.match(/1034:[0-9A-Za-z:~._-]+/);
  if (oidMatch) return { kind: 'oid', oid: oidMatch[0] };
  const oidParam = url.searchParams.get('fid') || url.searchParams.get('oid');
  if (oidParam && /^\d+:[\w-]+$/.test(oidParam)) return { kind: 'oid', oid: oidParam };
  const idMatch = pathname.match(/\/(?:detail|status)\/([0-9A-Za-z]+)/i);
  if (idMatch) {
    const value = idMatch[1];
    if (/^\d+$/.test(value)) return { kind: 'mid', mid: value };
    const converted = weiboBidToMid(value);
    if (converted) return { kind: 'mid', mid: converted };
    return null;
  }
  const parts = pathname.split('/').filter(Boolean);
  if (parts.length === 2 && /^\d+$/.test(parts[0]) && /^[0-9A-Za-z]{4,22}$/.test(parts[1])) {
    const converted = weiboBidToMid(parts[1]);
    if (converted) return { kind: 'mid', mid: converted };
  }
  return null;
}

/** 从 urls 的 h264/h265 各档 key 推断清晰度标签，如 mp4_720p_mp4 / h265_1080p_mp4。 */
function weiboQualityLabelFromKey(key) {
  const match = /^(?:mp4|h264|h265|m3u8)?[_-]?(1080p|720p|540p|480p|360p|hd|sd|ld)(?:[_-]?(?:mp4|m3u8))?$/i.exec(String(key));
  if (!match) return null;
  const base = WEIBO_QUALITY_MAP[match[1].toLowerCase()];
  if (!base) return null;
  return /^h265/i.test(key) && !/h264/i.test(key) ? `${base} HEVC` : base;
}

/** 用分辨率给清晰度打分；数字标签（1080P / 高清 720P）取数字，中文标签按常识映射。 */
function weiboQualityScore(label) {
  const text = String(label || '');
  const resolution = /(\d{3,4})\s*P/i.exec(text);
  if (resolution) {
    const value = Number(resolution[1]);
    return Number.isFinite(value) && value >= 200 && value <= 4320 ? value : 0;
  }
  if (/4K|2160|超清|蓝光/i.test(text)) return 2160;
  if (/高清/i.test(text)) return 720;
  if (/标清/i.test(text)) return 480;
  return 360;
}

function collectWeiboStreams(info) {
  if (!info || typeof info !== 'object') return [];
  const found = [];
  const push = (key, label, url) => {
    const text = String(label || '').trim();
    if (!text || typeof url !== 'string' || !/^https?:\/\/\S+$/i.test(url)) return;
    let target;
    try {
      target = new URL(url);
    } catch {
      return;
    }
    if (/\.(?:jpe?g|png|webp|gif|avif)(?:$|\/)/i.test(target.pathname)) return;
    if (target.protocol === 'http:' && target.hostname.endsWith('.weibocdn.com')) target.protocol = 'https:';
    found.push({ key, label: text.replace(/\s+/g, ' '), url: target.href });
  };
  const urls = info.urls && typeof info.urls === 'object' ? info.urls : {};
  for (const [key, value] of Object.entries(urls)) {
    push(`urls:${key}`, WEIBO_QUALITY_LABELS[key] || weiboQualityLabelFromKey(key), value);
  }
  const playback = Array.isArray(info.playback_list) ? info.playback_list : [];
  for (const [index, item] of playback.entries()) {
    const mime = String(item?.play_info?.mime || '').toLowerCase();
    if (mime && !mime.startsWith('video/') && !mime.includes('mpegurl')) continue;
    const url = item?.play_info?.url;
    if (typeof url !== 'string' || !/^https?:\/\/\S+$/i.test(url)) continue;
    const label = String(item?.play_info?.quality_label || item?.play_info?.quality || '播放').trim();
    push(`playback:${label}:${index}`, label, url);
  }
  const streamList = Array.isArray(info.streams) ? info.streams : [];
  for (const [index, item] of streamList.entries()) {
    const options = Array.isArray(item?.options) ? item.options : [];
    for (const [optionIndex, option] of options.entries()) {
      const url = typeof option?.url === 'string' ? option.url : '';
      if (!/^https?:\/\/\S+$/i.test(url)) continue;
      const label = String(option?.quality_label || option?.quality || '播放').trim();
      push(`streams:${label}:${index}:${optionIndex}`, label, url);
    }
  }
  for (const field of ['stream_url_hd', 'mp4_hd_url', 'stream_url', 'mp4_sd_url']) {
    const value = typeof info[field] === 'string' ? info[field] : '';
    push(field, WEIBO_QUALITY_LABELS[field], value);
  }
  return mergeWeiboStreams(found);
}

function mergeWeiboStreams(...lists) {
  const streams = lists.flat().map((item) => {
    const url = new URL(item.url);
    const cdnFile = url.hostname.endsWith('.weibocdn.com') && /\.mp4$/i.test(url.pathname);
    const template = cdnFile ? url.searchParams.get('template') : null;
    const dimensions = /^(\d{3,4})x(\d{3,4})(?:\.|$)/i.exec(template || '');
    const explicit = /(\d{3,4})\s*p\b/i.exec(item.label);
    const resolution = explicit ? Number(explicit[1]) : dimensions ? Math.min(Number(dimensions[1]), Number(dimensions[2])) : 0;
    const hevc = /HEVC/i.test(item.label);
    const label = resolution >= 200 && resolution <= 4320 ? `${resolution}P${hevc ? ' HEVC' : ''}` : item.label;
    return {
      ...item, label,
      // CDN 签名参数可能不同；文件路径与转码模板相同时仍是同一清晰度。
      identity: cdnFile && template ? `${url.origin}${url.pathname}?${template}` : url.href,
      priority: (explicit ? 2 : 0) + (item.key.startsWith('playback:') ? 1 : 0),
      score: weiboQualityScore(label) - (hevc ? 0.2 : 0),
    };
  });

  streams.sort((a, b) => b.priority - a.priority);
  const seenFiles = new Set();
  const seenLabels = new Set();
  const unique = [];
  for (const item of streams) {
    const label = item.label.toUpperCase();
    if (seenFiles.has(item.identity) || seenLabels.has(label)) continue;
    seenFiles.add(item.identity);
    seenLabels.add(label);
    unique.push(item);
  }
  return unique.sort((a, b) => b.score - a.score)
    .map(({ key, label, url }) => ({ key, label, url }));
}

function weiboDuration(info) {
  const value = Number(info?.duration ?? info?.duration_time);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function weiboXsrf(cookie) {
  const match = /(?:^|;\s*)(?:x-xsrf-token|xsrf-token|xsrf_token)=([^;]+)/i.exec(cookie || '');
  if (!match) return '';
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

/** m.weibo.cn 移动端接口（无需登录也能拿到基础流）。 */
async function resolveWeiboByMidMobile(mid) {
  const base = config.weiboApiBase.replace(/\/+$/, '');
  const result = await fetchJson(`${base}/statuses/show?id=${mid}`, {
    userAgent: WEIBO_MOBILE_UA,
    referer: `https://m.weibo.cn/detail/${mid}`,
    cookie: platformCookie('weibo'),
    redirect: 'error',
  });
  const payload = result.ok ? result.data : null;
  if (!payload || Number(payload.ok) !== 1 || !payload.data) {
    return { error: payload?.msg || payload?.message || '微博接口没有返回这条内容（可能需要在管理页配置微博 Cookie）' };
  }
  const info = payload.data.page_info?.media_info;
  const streams = collectWeiboStreams(info);
  if (streams.length === 0) return { error: '这条微博里没有可解析的视频' };
  return { streams, durationSeconds: weiboDuration(info) };
}

/**
 * weibo.com PC 版 ajax 接口：配置 Cookie 后可用，
 * playback_list 里的清晰度最全（高清 1080P / 高清 720P / 标清 480P）。
 */
async function resolveWeiboByMidAjax(mid) {
  if (!platformCookie('weibo')) return null;
  const result = await fetchJson(`https://weibo.com/ajax/statuses/show?id=${mid}`, {
    userAgent: BROWSER_UA,
    referer: `https://weibo.com/detail/${mid}`,
    cookie: platformCookie('weibo'),
    redirect: 'error',
  });
  if (!result.ok || !result.data) return null;
  const info = result.data.page_info?.media_info;
  const streams = collectWeiboStreams(info);
  if (streams.length === 0) return null;
  return { streams, durationSeconds: weiboDuration(info) };
}

async function resolveWeiboByMid(mid) {
  const [mobile, ajax] = await Promise.all([
    resolveWeiboByMidMobile(mid).catch((err) => ({ error: err?.message || '解析失败' })),
    resolveWeiboByMidAjax(mid).catch(() => null),
  ]);
  if (mobile.streams?.length && ajax?.streams?.length) {
    return {
      streams: mergeWeiboStreams(ajax.streams, mobile.streams),
      durationSeconds: ajax.durationSeconds || mobile.durationSeconds,
    };
  }
  return ajax?.streams?.length ? ajax : mobile;
}

/** 从 tv/show 页面 HTML 里挖 mid（组件接口拿不到时的兜底）。 */
async function resolveWeiboMidFromTvPage(oid) {
  if (!platformCookie('weibo')) return null;
  const response = await fetch(`https://weibo.com/tv/show/${oid}`, {
    headers: { 'User-Agent': BROWSER_UA, Cookie: platformCookie('weibo'), Referer: 'https://weibo.com/' },
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  }).catch(() => null);
  if (!response?.ok) return null;
  const html = (await response.text().catch(() => '')).slice(0, 1024 * 1024);
  const match = /"mid"\s*:\s*"?(\d{10,})"?/.exec(html) || /"id"\s*:\s*(\d{16,})/.exec(html);
  return match ? match[1] : null;
}

async function resolveWeiboByOid(oid) {
  const page = `/tv/show/${oid}`;
  const data = JSON.stringify({ Component_Play_Playinfo: { oid } });
  const result = await fetchJson(
    `https://weibo.com/tv/api/component?page=${encodeURIComponent(page)}&data=${encodeURIComponent(data)}`,
    {
      userAgent: BROWSER_UA,
      referer: `https://weibo.com${page}`,
      cookie: platformCookie('weibo'),
      redirect: 'error',
      xsrf: weiboXsrf(platformCookie('weibo')),
    },
  );
  const info = result.ok ? result.data?.data?.Component_Play_Playinfo : null;
  let streams = collectWeiboStreams(info);
  const mid = info?.mid ? String(info.mid) : '';

  // 组件接口只给了一条流时，尝试用 PC ajax 接口补齐全档清晰度。
  if (streams.length > 0 && platformCookie('weibo') && /^\d+$/.test(mid)) {
    const extra = await resolveWeiboByMidAjax(mid).catch(() => null);
    if (extra?.streams?.length) streams = mergeWeiboStreams(extra.streams, streams);
  }
  if (streams.length > 0) return { streams, durationSeconds: weiboDuration(info) };

  if (/^\d+$/.test(mid)) return resolveWeiboByMid(mid);
  const pageMid = await resolveWeiboMidFromTvPage(oid).catch(() => null);
  if (pageMid) return resolveWeiboByMid(pageMid);
  return { error: '微博视频组件接口没有返回播放地址（可能需要在管理页配置微博 Cookie）' };
}

/** t.cn 落地页（weibo.cn/sinaurl 等）里常见的几种目标地址写法。 */
function extractWeiboTargetFromHtml(html) {
  const patterns = [/URL='([^']+)'/i, /URL="([^"]+)"/i, /location\.replace\(['"]([^'"]+)['"]\)/i, /location\.href\s*=\s*['"]([^'"]+)['"]/];
  for (const pattern of patterns) {
    const match = pattern.exec(html);
    if (!match) continue;
    try {
      const target = new URL(match[1], 'https://t.cn');
      if (isWeiboPageHost(target.hostname)) return target.toString();
    } catch {
      // 继续尝试下一个模式
    }
  }
  return null;
}

/**
 * t.cn 短链手动逐跳跟随（最多 5 跳），允许 http 中间跳转，
 * 失败时抛出带原因的错误，便于把问题反馈给用户。
 */
async function resolveWeiboShortLink(start) {
  let current = start;
  for (let hop = 0; hop < 5; hop += 1) {
    const destination = new URL(current);
    const host = destination.hostname.toLowerCase();
    if (!['http:', 'https:'].includes(destination.protocol) || (host !== 't.cn' && !isWeiboPageHost(host))) {
      throw new Error('短链跳转到了非微博地址');
    }
    if (parseWeibo(destination)) return destination.href;
    const cookie = isWeiboPageHost(host) && destination.protocol === 'https:' ? platformCookie('weibo') : '';
    let response;
    try {
      response = await fetch(current, {
        redirect: 'manual',
        headers: {
          'User-Agent': WEIBO_MOBILE_UA,
          Accept: 'text/html,application/xhtml+xml,*/*',
          Referer: 'https://t.cn/',
          ...(cookie ? { Cookie: cookie } : {}),
        },
        signal: AbortSignal.timeout(8000),
      });
    } catch (err) {
      const code = err?.cause?.code || err?.name || '网络错误';
      throw new Error(`访问短链失败（${code}）`);
    }
    if (REDIRECT_STATUSES.has(response.status)) {
      await response.body?.cancel().catch(() => {});
      const location = response.headers.get('location');
      if (!location) throw new Error(`短链返回 ${response.status} 但没有跳转地址`);
      current = new URL(location, current).toString();
      continue;
    }
    if (!(host === 't.cn' && response.status === 200)) await response.body?.cancel().catch(() => {});
    if (host.includes('passport.weibo.cn') || host.includes('visitor.weibo.com')) {
      throw new Error('短链被要求微博访客验证（请在管理页配置有效的微博 Cookie 后重试）');
    }
    if (host === 't.cn' && response.status === 200) {
      const text = await response.text().catch(() => '');
      const extracted = text ? extractWeiboTargetFromHtml(text) : null;
      if (extracted) {
        current = extracted;
        continue;
      }
      throw new Error('短链没有内容或已失效');
    }
    if (isWeiboPageHost(host)) return destination.toString();
    throw new Error(`跳转到了非微博地址（${host}）`);
  }
  throw new Error('短链跳转层级过多');
}

/** 从微博落地页 HTML 兜底提取视频资源（oid 或 mid），用于链接形态无法直接识别时。 */
async function extractWeiboResourceFromPage(targetUrl) {
  const url = new URL(targetUrl);
  if (!isWeiboPageHost(url.hostname)) return null;
  const cookie = url.protocol === 'https:' ? platformCookie('weibo') : '';
  const response = await fetch(url, {
    redirect: 'error',
    headers: {
      'User-Agent': WEIBO_MOBILE_UA,
      Accept: 'text/html,application/xhtml+xml,*/*',
      ...(cookie ? { Cookie: cookie } : {}),
    },
    signal: AbortSignal.timeout(8000),
  }).catch(() => null);
  if (!response?.ok) return null;
  const html = (await response.text().catch(() => '')).slice(0, 1024 * 1024);
  const oid = /1034:[0-9A-Za-z:~._-]+/.exec(html);
  if (oid) return { kind: 'oid', oid: oid[0] };
  const mid = /"(?:mid|id)"\s*:\s*"?(\d{16,})"?/.exec(html);
  if (mid) return { kind: 'mid', mid: mid[1] };
  return null;
}

router.get('/weibo', async (req, res) => {
  const message = '链接不是可解析的微博视频';
  let url = parseInputUrl(req.query.url, message);
  if (url.hostname.toLowerCase() === 't.cn') {
    // t.cn 短链的常见形态就是 http，统一升级为 https 再跟随。
    const httpsStart = `https://t.cn${url.pathname}${url.search || ''}`;
    const resolved = await resolveWeiboShortLink(httpsStart).catch((err) => ({ error: err?.message || '未知原因' }));
    if (!resolved || resolved.error) throw new HttpError(502, `短链解析失败：${resolved?.error || '未知原因'}`);
    url = new URL(resolved);
  } else if (url.protocol !== 'https:') {
    throw new HttpError(400, message);
  }
  let parsed = parseWeibo(url);
  if (!parsed) {
    // 链接形态不认识但确实落在微博页面上：抓页面内容兜底找 oid/mid。
    parsed = await extractWeiboResourceFromPage(url.toString()).catch(() => null);
  }
  if (!parsed) throw new HttpError(400, message);
  const baseKey = `weibo:${platformCookieVersion('weibo')}:${parsed.kind}:${parsed.kind === 'oid' ? parsed.oid : parsed.mid}`;
  let cached = readStreamCache(`${baseKey}:list`);
  if (!cached) {
    const resolved = parsed.kind === 'oid' ? await resolveWeiboByOid(parsed.oid) : await resolveWeiboByMid(parsed.mid);
    if (!resolved.streams?.length) {
      return res.json({ supported: false, mode: 'embed', message: resolved.error });
    }
    cached = { streams: resolved.streams, duration: resolved.durationSeconds };
    writeStreamCache(`${baseKey}:list`, cached);
  }
  const requestedKey = String(req.query.quality || '').trim();
  const picked = cached.streams.find((item) => item.key === requestedKey) || cached.streams[0];
  res.json({
    supported: true,
    mode: 'stream',
    streamUrl: `/api/proxy/stream?token=${encodeURIComponent(signStreamUrl(picked.url))}`,
    qualities: cached.streams.map(({ key, label }) => ({ key, label })),
    currentKey: picked.key,
    duration: cached.duration,
  });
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

async function fetchJson(url, { referer, cookie, userAgent, xsrf, redirect } = {}) {
  try {
    const response = await fetch(url, {
      headers: {
        'User-Agent': userAgent || BROWSER_UA,
        Accept: 'application/json, text/plain, */*',
        ...(referer ? { Referer: referer } : {}),
        ...(cookie ? { Cookie: cookie } : {}),
        ...(xsrf ? { 'X-XSRF-TOKEN': xsrf } : {}),
      },
      redirect,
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
  const poster = detail.pic?.large || detail.pic?.normal || detail.cover_url
    || detail.cover?.image?.normal?.url || detail.cover?.image?.large?.url || detail.cover?.large;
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

const POSTER_MAX_BYTES = 4 * 1024 * 1024;

router.get('/douban/poster/:shard/:preset/:file', async (req, res) => {
  const { shard, preset, file } = req.params;
  if (!/^[1-9]$/.test(shard) || !/^[sml]_ratio_poster$/.test(preset) || !/^p\d{1,20}\.(?:jpe?g|png|webp)$/.test(file)) {
    throw new HttpError(400, '无效的豆瓣海报地址');
  }
  const target = `https://img${shard}.doubanio.com/view/photo/${preset}/public/${file}`;
  let response;
  try {
    response = await fetch(target, {
      headers: {
        'User-Agent': BROWSER_UA,
        Referer: 'https://movie.douban.com/',
        Accept: 'image/jpeg,image/png,image/webp',
      },
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new HttpError(502, '无法连接豆瓣海报服务');
  }

  const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (!response.ok || !['image/jpeg', 'image/png', 'image/webp'].includes(contentType) || !response.body) {
    await response.body?.cancel().catch(() => {});
    throw new HttpError(response.status === 404 ? 404 : 502, '豆瓣海报暂时无法加载');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    if (Number(response.headers.get('content-length')) > POSTER_MAX_BYTES) throw new HttpError(413, '豆瓣海报超过大小限制');
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > POSTER_MAX_BYTES) throw new HttpError(413, '豆瓣海报超过大小限制');
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, '豆瓣海报下载中断');
  } finally {
    await reader.cancel().catch(() => {});
  }
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.send(Buffer.concat(chunks, size));
});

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
