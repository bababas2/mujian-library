import path from 'node:path';
import { mp4Info } from '../mp4-info.js';
import { setTimeout as delay } from 'node:timers/promises';
import { platformCookie, platformCookieVersion } from '../platform-cookies.js';
import { config } from '../config.js';
import { HttpError, optionalUrl } from '../auth.js';
import { checkSubtitleSize, subtitleSizeLimit } from '../files.js';
import { NETDISK_STREAM_TTL_MS, extraStreamHostAllowed, getStreamTicket, signStreamUrl, streamProvider, streamUrlAllowed, verifyStreamToken } from '../stream.js';

/**
 * 夸克 / UC 分享解析：
 * token（提取码）→ detail（逐层列目录）→ file/download（临时直链）。
 * 列表可匿名访问；取下载直链需要账号 Cookie。解析结果只缓存在内存，不落库。
 */

const API_QUERY = {
  quark: 'pr=ucpro&fr=pc',
  uc: 'pr=UCBrowser&fr=pc',
};

const VIDEO_EXTENSIONS = new Set([
  'mp4', 'm4v', 'mov', 'webm', 'mkv', 'ts', 'm2ts', 'avi', 'wmv', 'flv',
  'f4v', 'rmvb', 'rm', 'mpg', 'mpeg', '3gp', 'asf',
]);

const PROVIDERS = {
  quark: {
    label: '夸克网盘',
    shareHosts: ['pan.quark.cn'],
    origin: 'https://pan.quark.cn',
    referer: 'https://pan.quark.cn/',
    apiBase: () => config.quarkApiBase,
    cookie: () => platformCookie('quark'),
  },
  uc: {
    label: 'UC 网盘',
    shareHosts: ['drive.uc.cn'],
    origin: 'https://drive.uc.cn',
    referer: 'https://drive.uc.cn/',
    apiBase: () => config.ucApiBase,
    cookie: () => config.ucCookie,
  },
};

const NETDISK_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const REQUEST_TIMEOUT = 15000;
const MAX_DEPTH = 3;
const MAX_FOLDERS = 60;
const MAX_ENTRIES = 800;
const MAX_PAGE_SIZE = 100;
// 列目录与播放地址的缓存时间：夸克转码地址有效期通常在 1 小时以上，
// 加长缓存可以避免每次打开/换集都重新解析（多层目录的解析要几十秒）。
const CACHE_TTL = 30 * 60 * 1000;
const LIST_CONCURRENCY = 6;
const shareCache = new Map();
let nextShareSessionId = 0;

function isVideo(fileName) {
  const match = /\.([a-z0-9]{2,5})$/i.exec(String(fileName || ''));
  return Boolean(match && VIDEO_EXTENSIONS.has(match[1].toLowerCase()));
}

function formatSize(value) {
  const size = Number(value);
  return Number.isFinite(size) && size > 0 ? size : 0;
}

/** 简单的 Cookie 罐：合并配置中的登录态与接口下发的访客/续期 Cookie。 */
function createCookieJar(initial) {
  const values = new Map();
  for (const part of String(initial || '').split(';')) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name) values.set(name, value);
  }
  return {
    header() {
      return [...values.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
    },
    absorb(response) {
      const list = typeof response.headers.getSetCookie === 'function'
        ? response.headers.getSetCookie()
        : [response.headers.get('set-cookie')].filter(Boolean);
      for (const line of list) {
        const first = String(line).split(';', 1)[0];
        const index = first.indexOf('=');
        if (index <= 0) continue;
        values.set(first.slice(0, index).trim(), first.slice(index + 1).trim());
      }
    },
  };
}

async function readJson(response) {
  const text = await response.text();
  let payload = null;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new HttpError(502, '网盘接口返回了无法解析的内容');
  }
  return payload;
}

async function apiRequest(provider, pathname, options = {}) {
  const profile = PROVIDERS[provider];
  const base = profile.apiBase().replace(/\/+$/, '');
  const url = new URL(`${base}/1/clouddrive${pathname}`);
  const fixed = new URLSearchParams(API_QUERY[provider]);
  for (const [key, value] of fixed) url.searchParams.set(key, value);
  for (const [key, value] of Object.entries(options.query || {})) {
    if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, String(value));
  }
  const cookie = options.jar.header();
  let response;
  try {
    response = await fetch(url, {
      method: options.method || 'GET',
      headers: {
        Accept: 'application/json, text/plain, */*',
        'Content-Type': 'application/json;charset=UTF-8',
        'User-Agent': NETDISK_UA,
        Origin: profile.origin,
        Referer: profile.referer,
        ...(cookie ? { Cookie: cookie } : {}),
      },
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      redirect: provider === 'quark' ? 'error' : 'follow',
      signal: options.signal
        ? AbortSignal.any([options.signal, AbortSignal.timeout(REQUEST_TIMEOUT)])
        : AbortSignal.timeout(REQUEST_TIMEOUT),
    });
  } catch {
    throw new HttpError(502, `连接${profile.label}接口失败，请稍后重试`);
  }
  options.jar.absorb(response);
  const payload = await readJson(response);
  if (!response.ok || Number(payload.code) !== 0) {
    const error = new Error(payload.message || `网盘接口返回 ${response.status}`);
    error.code = Number(payload.code);
    error.httpStatus = response.status;
    throw error;
  }
  return payload;
}

export function parseNetdiskUrl(raw, fallbackPasscode = '') {
  const value = optionalUrl(raw, '网盘链接');
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new HttpError(400, '网盘链接格式不正确');
  }
  if (url.protocol !== 'https:') throw new HttpError(400, '网盘链接必须是 https 地址');
  const provider = Object.keys(PROVIDERS).find((key) => PROVIDERS[key].shareHosts.includes(url.hostname.toLowerCase()));
  if (!provider) throw new HttpError(400, '目前只支持夸克网盘（pan.quark.cn）和 UC 网盘（drive.uc.cn）的分享链接');
  let decodedPath = url.pathname;
  try {
    decodedPath = decodeURIComponent(url.pathname);
  } catch {
    // 保留原始路径继续匹配
  }
  const match = decodedPath.match(/^\/s\/([0-9A-Za-z_-]+)/);
  if (!match) throw new HttpError(400, '无法识别分享 ID，请粘贴完整的 /s/ 分享链接');
  const hashQuery = String(url.hash || '').replace(/^#/, '');
  const hashParams = new URLSearchParams(hashQuery.includes('?') ? hashQuery.slice(hashQuery.indexOf('?') + 1) : '');
  const passcode = url.searchParams.get('pwd')
    || url.searchParams.get('passcode')
    || url.searchParams.get('code')
    || hashParams.get('pwd')
    || hashParams.get('passcode')
    || '';
  return { provider, pwdId: match[1], passcode: (passcode || String(fallbackPasscode || '').trim()) };
}

function shareErrorMessage(provider, error) {
  const message = String(error?.message || '').trim();
  if (error?.code === 31001 || /require login|登录|登陆|cookie/i.test(message)) {
    return `${PROVIDERS[provider].label}登录态无效或已过期，请管理员更新 Cookie 后重试`;
  }
  if (error?.code === 41008 || /提取码|passcode|password/i.test(message)) {
    return '提取码不正确，请在来源链接后补上 ?pwd=提取码';
  }
  if (error?.code === 41004 || /expired|失效|过期|取消|删除/i.test(message)) {
    return '分享链接已失效、过期或被取消';
  }
  if (error?.code === 41038) {
    return '网盘拒绝了这个文件的下载请求，请尝试选择其他文件，或在原平台打开';
  }
  if (/size limit|文件过大|file size/i.test(message)) {
    return `${PROVIDERS[provider].label}限制当前账号直接下载大文件（非会员限制），请稍后重试或联系管理员`;
  }
  return message || '网盘接口暂时不可用';
}

async function getShareSession(parsed, refresh = false) {
  const profile = PROVIDERS[parsed.provider];
  const cookie = profile.cookie();
  const cookieVersion = parsed.provider === 'quark' ? platformCookieVersion('quark') : 0;
  const cacheKey = `${parsed.provider}:${cookieVersion}:${parsed.pwdId}:${parsed.passcode}:${cookie ? 'auth' : 'guest'}`;
  const cached = shareCache.get(cacheKey);
  if (!refresh && cached && Date.now() - cached.at < CACHE_TTL) return cached;

  const jar = createCookieJar(cookie);
  let tokenPayload;
  try {
    tokenPayload = await apiRequest(parsed.provider, '/share/sharepage/token', {
      method: 'POST',
      body: { pwd_id: parsed.pwdId, passcode: parsed.passcode },
      jar,
    });
  } catch (error) {
    throw new HttpError(502, shareErrorMessage(parsed.provider, error));
  }
  const stoken = String(tokenPayload.data?.stoken || '');
  if (!stoken) throw new HttpError(502, '网盘没有返回分享访问令牌，请检查链接与提取码');

  const session = { id: ++nextShareSessionId, at: Date.now(), key: cacheKey, provider: parsed.provider, pwdId: parsed.pwdId, stoken, jar, cookieVersion, files: null, truncated: false };
  if (shareCache.size >= 50) {
    const oldest = shareCache.keys().next().value;
    if (oldest) shareCache.delete(oldest);
  }
  shareCache.set(cacheKey, session);
  return session;
}

async function listDirectory(session, pdirFid) {
  const entries = [];
  for (let page = 1; page <= 8; page += 1) {
    const payload = await apiRequest(session.provider, '/share/sharepage/detail', {
      jar: session.jar,
      query: {
        pwd_id: session.pwdId,
        stoken: session.stoken,
        pdir_fid: pdirFid,
        force: 0,
        _page: page,
        _size: MAX_PAGE_SIZE,
        _fetch_banner: 0,
        _fetch_share: 0,
        _fetch_total: 1,
        _sort: 'file_type:asc,file_name:asc',
      },
    });
    const list = Array.isArray(payload.data?.list) ? payload.data.list : [];
    entries.push(...list);
    const total = Number(payload.metadata?._total ?? payload.data?._total ?? 0);
    if (!list.length || (total > 0 ? entries.length >= total : list.length < MAX_PAGE_SIZE)) {
      return { entries, truncated: total > entries.length };
    }
  }
  return { entries, truncated: true };
}

function isPlayableSubtitle(name) {
  return ['.srt', '.vtt', '.sup'].includes(path.extname(name).toLowerCase());
}

async function collectShareFiles(session, subtitles = false) {
  const cacheField = subtitles ? 'subtitles' : 'files';
  if (session[cacheField]) return session[cacheField];
  const files = [];
  let queue = [{ fid: '0', path: '', depth: 0 }];
  const visited = new Set();
  let folderCount = 0;
  let truncated = false;
  let incomplete = false;

  // 逐层并发读取文件夹（夸克单个请求 1-2 秒，串行会让多层目录的解析慢到不可用）。
  while (queue.length > 0 && files.length < MAX_ENTRIES) {
    const batch = queue.splice(0, LIST_CONCURRENCY);
    const outcomes = await Promise.all(batch.map(async (folder) => {
      if (visited.has(folder.fid)) return { folder, entries: [] };
      visited.add(folder.fid);
      try {
        return { folder, ...await listDirectory(session, folder.fid) };
      } catch (error) {
        // 根目录读取失败仍然抛出（包装成可读的错误并触发 stoken 重试）；子目录失败不影响其他视频。
        if (folder.depth === 0) throw new HttpError(502, shareErrorMessage(session.provider, error));
        return { folder, entries: [], incomplete: true };
      }
    }));
    for (const result of outcomes) {
      const { folder, entries } = result;
      if (result.truncated) truncated = true;
      if (result.incomplete) incomplete = true;
      for (const item of entries) {
        if (files.length >= MAX_ENTRIES) {
          truncated = true;
          break;
        }
        const name = String(item.file_name || '').trim();
        const fid = String(item.fid || '');
        if (!name || !fid) continue;
        const isDir = item.dir === true || item.file_type === 0;
        if (isDir) {
          if (folder.depth < MAX_DEPTH && folderCount < MAX_FOLDERS) {
            folderCount += 1;
            queue.push({ fid, path: folder.path ? `${folder.path} / ${name}` : name, depth: folder.depth + 1 });
          } else {
            truncated = true;
          }
        } else if (subtitles ? isPlayableSubtitle(name) : isVideo(name)) {
          files.push({
            fid,
            shareFidToken: String(item.share_fid_token || ''),
            name,
            path: folder.path,
            size: formatSize(item.size),
            duration: Number(item.duration) > 0 ? Number(item.duration) : null,
          });
        }
      }
      if (files.length >= MAX_ENTRIES) {
        truncated = true;
        break;
      }
    }
  }

  const result = { files, truncated: truncated || incomplete };
  if (!incomplete) session[cacheField] = result;
  return result;
}

function pickDownloadUrl(data) {
  const list = Array.isArray(data) ? data : Array.isArray(data?.data) ? data.data : [];
  for (const item of list) {
    const url = item?.download_url || item?.downloadUrl;
    if (url) return String(url);
  }
  if (typeof data?.download_url === 'string') return data.download_url;
  if (Array.isArray(data?.data)) return pickDownloadUrl(data.data);
  return null;
}

/* ------------------------- 转码播放流（file/v2/play） ------------------------- */

const RESOLUTION_LABELS = { low: '流畅', normal: '标清', high: '高清', super: '超清', '2k': '2K', '4k': '4K' };
// 夸克 / UC 对分享文件的下载直链有账号等级限制（非会员大文件报 “download file size limit”，
// UC 非会员甚至会换成宣传片），因此视频一律优先走 file/v2/play 的转码播放流，下载直链只作兜底。
const playCache = new Map();
const PLAY_TOKEN_TTL = NETDISK_STREAM_TTL_MS;
// 取链缓存保持 20 分钟，独立于站内签名的有效期。
const PLAY_CACHE_TTL = 20 * 60 * 1000;
const PLAY_CACHE_LIMIT = 200;

function isBrowserFriendlyName(name) {
  const match = /\.([a-z0-9]{2,5})$/i.exec(String(name || ''));
  return Boolean(match && ['mp4', 'm4v', 'mov', 'webm'].includes(match[1].toLowerCase()));
}

function isMatroskaFile(name) {
  return /\.mkv$/i.test(name);
}

function rememberPlay(key, value, token) {
  if (playCache.size >= PLAY_CACHE_LIMIT) {
    const oldest = playCache.keys().next().value;
    if (oldest !== undefined) playCache.delete(oldest);
  }
  playCache.set(key, { at: Date.now(), value, ticketId: verifyStreamToken(token)?.tid });
}

/**
 * 通过 file/v2/play 获取分享内视频的转码播放流（HLS，多清晰度）；
 * 播放接口会通过 Set-Cookie 下发 Video-Auth，取流必须使用响应更新后的 Cookie。
 */
async function resolvePlaybackEntries(session, file) {
  const attempts = session.provider === 'uc' ? ['/file/v2/play', '/file/v2/play/project'] : ['/file/v2/play'];
  let lastError = null;
  for (const pathname of attempts) {
    try {
      const payload = await apiRequest(session.provider, pathname, {
        method: 'POST',
        jar: session.jar,
        body: {
          fid: file.fid,
          pwd_id: session.pwdId,
          stoken: session.stoken,
          share_fid_token: file.shareFidToken,
          resolutions: 'normal,low,high,super,2k,4k',
          supports: 'fmp4,m3u8',
        },
      });
      const list = Array.isArray(payload.data?.video_list) ? payload.data.video_list : [];
      const entries = [];
      for (const item of list) {
        const url = String(item?.video_info?.url || '').trim();
        if (!url) continue;
        const raw = String(item?.trans_status || '') === 'raw';
        const width = Number(item?.video_info?.width) || 0;
        const height = Number(item?.video_info?.height) || 0;
        const resolution = String(item?.resolution || '').toLowerCase();
        const supports = String(item?.support || item?.supports || item?.format || '').toLowerCase();
        const mediaType = String(item?.video_info?.format || item?.video_info?.media_type || '').toLowerCase();
        entries.push({
          key: raw ? 'original' : (resolution || (height ? `h${height}` : `w${width}`)),
          label: raw
            ? '原画'
            : (height ? `${height}P` : (RESOLUTION_LABELS[resolution] || resolution.toUpperCase() || '转码')),
          url,
          width,
          raw,
          // 先保留接口线索；最终是否 HLS 由服务端探测响应内容决定（见 resolveNetdiskStream）。
          hls: /m3u8|hls/.test(supports) || /m3u8|hls/.test(mediaType) || /\.m3u8(\?|$)/i.test(url),
        });
      }
      console.log(`[netdisk] ${session.provider} file/v2/play fid=${file.fid} size=${file.size} 返回 ${list.length} 路流，可用 ${entries.length} 路：${entries.map((e) => `${e.label}${e.raw ? '(raw)' : ''}`).join(', ') || '无'}`);
      if (entries.length > 0) return entries;
    } catch (error) {
      lastError = error;
      console.error(`[netdisk] ${session.provider} ${pathname} 失败（fid=${file.fid}，size=${file.size}）：code=${error.code ?? '-'} ${error.message || error}`);
    }
  }
  throw lastError || new Error('夸克没有返回这个视频的转码播放流（体积很大的文件可能尚未完成后台转码）');
}

async function probeNetdiskPlayback(session, entry, credential) {
  const profile = PROVIDERS[session.provider];
  const signal = AbortSignal.timeout(4000);
  try {
    let probeUrl = entry.url;
    for (let hop = 0; hop < 4; hop += 1) {
      if (!(await streamUrlAllowed(probeUrl, { provider: session.provider }))) {
        return { error: '播放地址域名不在代理允许范围内' };
      }
      const response = await fetch(probeUrl, {
        headers: {
          'User-Agent': NETDISK_UA,
          Referer: profile.referer,
          Origin: profile.origin,
          ...(new URL(probeUrl).protocol === 'https:' && streamProvider(probeUrl) === session.provider && credential.cookie ? { Cookie: credential.cookie } : {}),
          Range: 'bytes=0-4095',
        },
        redirect: 'manual',
        signal,
      });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        await response.body?.cancel().catch(() => {});
        if (!location || hop === 3) throw new Error('播放地址重定向失败');
        probeUrl = new URL(location, probeUrl).toString();
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        if ([400, 401, 403, 404, 410, 412].includes(response.status)) return { error: `视频地址返回 HTTP ${response.status}` };
        throw new Error(`播放地址探测返回 HTTP ${response.status}`);
      }
      const contentType = String(response.headers.get('content-type') || '');
      // 复用已有的 4KB 探测，不额外请求整段 MP4 元数据。
      const reader = response.body?.getReader();
      let head = new Uint8Array(0);
      if (reader) {
        const chunks = [];
        let length = 0;
        try {
          while (length < 4096) {
            const { done, value } = await reader.read();
            if (done) break;
            const chunk = value.subarray(0, 4096 - length);
            chunks.push(chunk);
            length += chunk.length;
            if (response.status !== 206 && length >= 8) break;
          }
        } catch (error) {
          if (!length) throw error;
        } finally {
          await reader.cancel().catch(() => {});
        }
        head = Buffer.concat(chunks, length);
      }
      const text = Buffer.from(head).toString('utf8').trimStart();
      if (!head.length || /^text\/html|application\/json/i.test(contentType) || /^(?:<!doctype html|<html)/i.test(text)) {
        return { error: '播放地址没有返回视频数据' };
      }
      const hls = /mpegurl/i.test(contentType) || /^#EXTM3U/.test(text);
      const ebml = head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3;
      if (!hls && (/matroska/i.test(contentType) || (ebml && Buffer.from(head).includes('matroska')))) {
        return { error: '夸克返回的是 MKV 原文件', originalFile: true };
      }
      const mp4 = Buffer.from(head.subarray(4, 8)).toString('ascii') === 'ftyp';
      return { hls, mp4, mediaInfo: mp4 ? mp4Info(head) : null };
    }
  } catch {
    // 网络超时、网关错误或探测限制：允许下一个候选先试。
    return { uncertain: true };
  }
  return { uncertain: true };
}

async function resolveNetdiskStream(session, file, qualityKey, freshStream) {
  const profile = PROVIDERS[session.provider];
  const cacheKey = `${session.id}:${file.fid}:${qualityKey || 'auto'}`;
  const cached = playCache.get(cacheKey);
  if (!freshStream && cached && Date.now() - cached.at < PLAY_CACHE_TTL && getStreamTicket(cached.ticketId)) return cached.value;

  const entries = (await resolvePlaybackEntries(session, file)).sort((a, b) => b.width - a.width);
  // 夸克在播放接口响应中下发/轮换 Video-Auth 与 __puus。
  // 旧快照缺少本次播放授权，会使已经转码成功的地址返回 HTTP 412。
  // 此处复制字符串，后续换集更新 Cookie 时不影响已签发的播放票据。
  const credential = {
    cookie: session.jar.header(),
    cookieVersion: session.cookieVersion,
    userAgent: NETDISK_UA,
    referer: profile.referer,
    origin: profile.origin,
  };

  const requested = entries.find((item) => item.key === qualityKey);
  const fixedQuality = Boolean(qualityKey && qualityKey !== 'auto');
  const qualityError = (message) => Object.assign(new Error(message), {
    qualities: entries.map(({ key, label }) => ({ key, label })),
  });
  if (fixedQuality && !requested) throw qualityError('所选画质暂不可用，请重试或手动选择其他画质');
  const preferOriginal = isBrowserFriendlyName(file.name);
  const candidates = [...entries].sort((a, b) => {
    if (a === requested || b === requested) return a === requested ? -1 : 1;
    return preferOriginal ? Number(b.raw) - Number(a.raw) : Number(a.raw) - Number(b.raw);
  });
  const preferred = candidates[0];
  let transient = null;
  let chosen = null;
  let hls = false;
  let mediaInfo = null;
  let lastError = '';
  const originalKeys = new Set();
  for (const entry of fixedQuality ? [requested] : candidates.slice(0, 3)) {
    const result = await probeNetdiskPlayback(session, entry, credential);
    if (result.error) {
      lastError = result.error;
      if (result.originalFile) originalKeys.add(entry.key);
      continue;
    }
    const rawMatroska = entry.raw && isMatroskaFile(file.name);
    if (result.uncertain) {
      if (!rawMatroska || entry.hls) transient ??= entry;
      continue;
    }
    if (rawMatroska && !result.hls && !result.mp4) {
      originalKeys.add(entry.key);
      lastError = '夸克返回的是 MKV 原文件';
      continue;
    }
    chosen = entry;
    hls = result.hls;
    mediaInfo = result.mediaInfo;
    break;
  }
  if (!chosen && transient) {
    // 有些 CDN 不支持服务端探测。保留该候选，但下次取链仍需重新尝试。
    chosen = transient;
    hls = transient.hls;
  }
  if (!chosen) throw qualityError(lastError || '网盘未返回可用的转码地址');

  const token = signStreamUrl(chosen.url, {
    ttlMs: PLAY_TOKEN_TTL,
    provider: session.provider,
    credential,
  });
  const value = {
    streamUrl: `/api/proxy/stream?token=${encodeURIComponent(token)}`,
    currentKey: chosen.key,
    playNotice: chosen === preferred ? null : `首选画质暂时无法加载，已切换到 ${chosen.label}`,
    qualities: entries.filter((item) => !originalKeys.has(item.key)).map((item) => ({ key: item.key, label: item.label })),
    hls,
    mediaInfo,
  };
  if (chosen !== transient) rememberPlay(cacheKey, value, token);
  return value;
}

async function getDownloadTarget(session, file, signal) {
  const profile = PROVIDERS[session.provider];
  // 直链按取链请求携带的 Cookie 签发，必须在接口响应轮换 Cookie 之前快照。
  const cookieSnapshot = session.jar.header();
  let payload;
  try {
    payload = await apiRequest(session.provider, '/file/download', {
      method: 'POST',
      jar: session.jar,
      signal,
      body: {
        fids: [file.fid],
        share_fid_tokens: [file.shareFidToken],
        pwd_id: session.pwdId,
        stoken: session.stoken,
      },
    });
  } catch (error) {
    if (signal?.aborted) throw new Error('网盘直链准备超时，可手动选择下载直链重试');
    const wrapped = new Error(shareErrorMessage(session.provider, error));
    wrapped.code = error.code;
    throw wrapped;
  }

  let downloadUrl = pickDownloadUrl(payload.data);
  const taskId = payload.data?.task_id;
  let taskStatus = null;
  if (!downloadUrl && taskId) {
    // 大文件（几十 GB）生成下载直链可能需要 10-30 秒，拉长轮询窗口。
    const maxAttempts = 30;
    for (let attempt = 0; attempt < maxAttempts && !downloadUrl && !signal?.aborted; attempt += 1) {
      try {
        await delay(1000 + attempt * 200, undefined, { signal });
        const task = await apiRequest(session.provider, '/task', {
          jar: session.jar,
          signal,
          query: { task_id: taskId, retry_index: attempt },
        });
        downloadUrl = pickDownloadUrl(task.data) || pickDownloadUrl(task.data?.data);
        taskStatus = Number(task.data?.status);
        if ((taskStatus === 2 || taskStatus === -1) && !downloadUrl) break;
      } catch {
        // 单次任务查询失败时继续重试
      }
    }
  }
  if (!downloadUrl) {
    if (taskId && taskStatus !== 2 && taskStatus !== -1) {
      throw new Error('网盘仍在准备下载直链（大文件需要较长时间），请关闭播放页后稍等再试');
    }
    throw new Error('网盘没有返回下载地址，可能是登录态失效、文件过大或该文件不支持下载');
  }

  let parsed;
  try {
    parsed = new URL(downloadUrl);
  } catch {
    throw new Error('网盘返回的下载地址无效');
  }
  const host = parsed.hostname.toLowerCase();
  const expectedSuffix = session.provider === 'quark' ? '.quark.cn' : '.uc.cn';
  if (host !== expectedSuffix.slice(1) && !host.endsWith(expectedSuffix) && !extraStreamHostAllowed(host)) {
    throw new Error(`下载地址域名（${host}）不在允许范围内，请联系管理员检查代理白名单`);
  }

  return {
    url: parsed,
    credential: {
      cookie: cookieSnapshot,
      cookieVersion: session.cookieVersion,
      userAgent: NETDISK_UA,
      referer: profile.referer,
      origin: profile.origin,
    },
  };
}

async function resolveDownloadUrl(session, file, signal) {
  const { url, credential } = await getDownloadTarget(session, file, signal);
  const token = signStreamUrl(url.href, { ttlMs: PLAY_TOKEN_TTL, provider: session.provider, credential });
  return `/api/proxy/stream?token=${encodeURIComponent(token)}`;
}

async function quarkSubtitleFiles(rawUrl, passcode) {
  const parsed = parseNetdiskUrl(rawUrl, passcode);
  if (parsed.provider !== 'quark') throw new HttpError(400, '请选择夸克网盘分享链接');
  if (!platformCookie('quark')) throw new HttpError(409, '请先在管理页设置夸克网盘 Cookie');
  let session = await getShareSession(parsed);
  let result;
  try {
    result = await collectShareFiles(session, true);
  } catch (error) {
    if (error.status !== 502) throw error;
    shareCache.delete(session.key);
    session = await getShareSession(parsed);
    result = await collectShareFiles(session, true);
  }
  return { session, ...result };
}

export async function listQuarkSubtitles(rawUrl, passcode) {
  const { files, truncated } = await quarkSubtitleFiles(rawUrl, passcode);
  return { files: files.map(({ fid, name, path, size }) => ({ fid, name, path, size })), truncated };
}

export async function downloadQuarkSubtitle(rawUrl, passcode, fid) {
  const { session, files } = await quarkSubtitleFiles(rawUrl, passcode);
  const file = files.find((item) => item.fid === fid);
  if (!file) throw new HttpError(404, '分享中找不到这份 SRT、VTT 或 SUP 字幕');
  const limit = subtitleSizeLimit(file.name);
  checkSubtitleSize(file.size, limit);

  let target;
  try {
    target = await getDownloadTarget(session, file);
  } catch (error) {
    throw new HttpError(502, error.message || '夸克网盘未返回字幕下载地址');
  }
  let url = target.url;
  const signal = AbortSignal.timeout(limit > config.maxSubtitleSize ? 60000 : REQUEST_TIMEOUT);
  for (let hop = 0; hop <= 4; hop += 1) {
    const owned = url.hostname === 'quark.cn' || url.hostname.endsWith('.quark.cn');
    if (url.protocol !== 'https:' || (!owned && !extraStreamHostAllowed(url.hostname))
      || !(await streamUrlAllowed(url.href, { provider: 'quark' }))) {
      throw new HttpError(502, '夸克返回了无法使用的字幕下载地址');
    }

    let response;
    try {
      response = await fetch(url, {
        redirect: 'manual',
        signal,
        headers: {
          Referer: target.credential.referer,
          'User-Agent': target.credential.userAgent,
          ...(owned && target.credential.cookie ? { Cookie: target.credential.cookie } : {}),
        },
      });
    } catch {
      throw new HttpError(502, '无法连接夸克字幕下载服务，请稍后重试');
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel().catch(() => {});
      const location = response.headers.get('location');
      if (!location || hop === 4) throw new HttpError(502, '夸克字幕下载跳转失败');
      try {
        url = new URL(location, url);
      } catch {
        throw new HttpError(502, '夸克返回了无效的字幕下载地址');
      }
      continue;
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => {});
      throw new HttpError(502, `夸克字幕下载失败（HTTP ${response.status}）`);
    }
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    try {
      checkSubtitleSize(Number(response.headers.get('content-length')), limit);
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        checkSubtitleSize(size, limit);
        chunks.push(value);
      }
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(502, '夸克字幕下载中断，请稍后重试');
    } finally {
      await reader.cancel().catch(() => {});
    }
    return { name: file.name, buffer: Buffer.concat(chunks, size) };
  }
}

export function netdiskCookieStatus() {
  return {
    quarkCookie: Boolean(platformCookie('quark')),
    ucCookie: Boolean(config.ucCookie),
  };
}

export async function resolveNetdisk(rawUrl, selectedFid, fallbackPasscode = '', qualityKey = '', { refresh = false, freshStream = false } = {}) {
  const parsed = parseNetdiskUrl(rawUrl, fallbackPasscode);
  let session = await getShareSession(parsed, refresh);
  let collected;
  try {
    collected = await collectShareFiles(session);
  } catch (error) {
    // 缓存的 stoken 可能已过期：淘汰后重新换取一次，仍失败则把原因返回给前端。
    if (error.status >= 500) {
      shareCache.delete(session.key);
      session = await getShareSession(parsed);
      collected = await collectShareFiles(session);
    } else {
      throw error;
    }
  }
  const { files, truncated } = collected;
  if (files.length === 0) {
    throw new HttpError(404, truncated ? '目录未能完整读取，暂未找到视频。请重试或使用视频所在子目录的分享链接' : '这个分享里没有找到视频文件（仅支持常见视频格式，压缩包需先下载解压）');
  }
  const requested = selectedFid ? String(selectedFid) : '';
  const selected = files.find((file) => file.fid === requested) || files[0];
  const profile = PROVIDERS[parsed.provider];
  const cookieConfigured = Boolean(profile.cookie());
  const originalDownloadOnly = isMatroskaFile(selected.name)
    && /(?:^|[^a-z0-9])(?:hevc|[hx][ ._-]?265|dts(?:[- ._]?hd)?|dolby[ ._-]+vision|dv)(?:$|[^a-z0-9])/i.test(selected.name);

  let streamUrl = null;
  let downloadUrl = null;
  let playError = null;
  let playNotice = null;
  let currentKey = 'original';
  let qualities = [];
  let hls = false;
  let mediaInfo = null;
  if (!cookieConfigured) {
    playError = `管理员尚未配置${profile.label} Cookie，暂时只能选择文件，无法站内播放`;
  } else if (String(qualityKey || '').toLowerCase() === 'download') {
    // 手动指定的下载直链模式：转码流可用但播放失败时，可在页面里直接切到直链。
    try {
      const url = await resolveDownloadUrl(session, selected);
      if (originalDownloadOnly) {
        downloadUrl = url;
        playNotice = 'MKV 原文件已就绪，可下载后用本地播放器观看';
      } else {
        streamUrl = url;
      }
      currentKey = 'download';
      console.log(`[netdisk] 手动下载直链模式成功（fid=${selected.fid}）`);
    } catch (downloadError) {
      console.error(`[netdisk] 手动下载直链模式失败（fid=${selected.fid}）：${downloadError.message || downloadError}`);
      playError = `${downloadError.message || '获取下载直链失败'}${/登录态|Cookie/i.test(String(downloadError.message || '')) ? '；请更新对应平台的 Cookie 后重试' : ''}`;
    }
  } else {
    try {
      const played = await resolveNetdiskStream(session, selected, qualityKey, freshStream);
      streamUrl = played.streamUrl;
      currentKey = played.currentKey;
      qualities = played.qualities;
      playNotice = played.playNotice;
      hls = played.hls;
      mediaInfo = played.mediaInfo;
    } catch (error) {
      if (qualityKey && qualityKey !== 'auto') {
        currentKey = qualityKey;
        qualities = error.qualities || [];
        playError = `所选画质加载失败：${error.message}。已保留画质，可重新解析重试，或手动切换画质。`;
      } else if (originalDownloadOnly) {
        const reason = shareErrorMessage(parsed.provider, error);
        playError = `当前未取得可在网页播放的转码流。MKV 原文件可选择下载后播放。${reason ? `（${reason}）` : ''}`;
      } else {
        // 转码流失败时退回下载直链：大文件对非会员会被限制（报 size limit），但管理员若是会员账号则能正常取链，
        // 因此不再按体积提前跳过，失败时把原因讲清楚。
        console.error(`[netdisk] 转码流失败，尝试下载直链兜底（fid=${selected.fid}，size=${selected.size}）：${error.message || error}`);
        try {
          streamUrl = await resolveDownloadUrl(session, selected, AbortSignal.timeout(20000));
          currentKey = 'download';
          playNotice = '转码暂不可用，已切换到下载直链';
          console.log(`[netdisk] 下载直链兜底成功（fid=${selected.fid}）`);
        } catch (downloadError) {
          console.error(`[netdisk] 下载直链兜底也失败（fid=${selected.fid}）：${downloadError.message || downloadError}`);
          playError = downloadError.message || error.message || '获取播放地址失败';
          if (!/size limit|文件过大|准备下载直链/i.test(String(downloadError.message || ''))) {
            shareCache.delete(session.key);
          }
          if (error.code === 31001 || /登录态|Cookie/i.test(playError)) {
            playError += '；请更新对应平台的 Cookie 后重试';
          } else if (/size limit|文件过大/i.test(String(downloadError.message || ''))) {
            playError += '（这类超大文件需要夸克会员账号才能直链下载，且暂无转码流；建议换用体积较小的分享源）';
          } else if (/准备下载直链/i.test(String(downloadError.message || ''))) {
            playError += '；若几分钟后仍无法播放，请检查当前账号是否为夸克会员，或直接用夸克客户端下载该文件';
          }
        }
      }
    }
  }

  return {
    supported: true,
    mode: 'netdisk',
    provider: parsed.provider,
    providerLabel: profile.label,
    cookieConfigured,
    files: files.map((file) => ({
      fid: file.fid,
      name: file.name,
      path: file.path,
      size: file.size,
      duration: file.duration,
    })),
    selectedFid: selected.fid,
    truncated,
    streamUrl,
    downloadUrl,
    originalDownloadOnly,
    currentKey,
    qualities,
    hls,
    mediaInfo,
    playError,
    playNotice,
  };
}
