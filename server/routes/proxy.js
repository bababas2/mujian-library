import { platformCookieVersion } from '../platform-cookies.js';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import express from 'express';
import { HttpError } from '../auth.js';
import { NETDISK_STREAM_TTL_MS, signStreamUrl, getStreamTicket, safeHostOf, streamProvider, streamUpstreamContext, streamUrlAllowed, verifyStreamToken } from '../stream.js';

const router = express.Router();

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
const FORWARD_HEADERS = ['content-type', 'content-length', 'content-range', 'accept-ranges'];
const PLAYLIST_SNIFF = /^\uFEFF?\s*#EXTM3U/;
const PLAYLIST_MAX_BYTES = 8 * 1024 * 1024;
const CHILD_TOKEN_TTL_MS = 25 * 60 * 1000;
const NETDISK_READ_IDLE_MS = 20000;

function matchesMediaRange(requested, response) {
  const request = /^bytes=(\d*)-(\d*)$/i.exec(requested || '');
  if (!request || (!request[1] && !request[2])) return true;
  const [, from, to] = request;
  if (response.status === 200) return from === '0' && to === '';
  const range = /^bytes (\d+)-(\d+)\/(\d+|\*)$/i.exec(response.headers.get('content-range') || '');
  if (response.status !== 206 || !range) return false;
  const start = Number(range[1]);
  const end = Number(range[2]);
  const total = range[3] === '*' ? null : Number(range[3]);
  const length = response.headers.get('content-length');
  if (![start, end].every(Number.isSafeInteger) || end < start
    || (total !== null && (!Number.isSafeInteger(total) || end >= total))
    || (length !== null && Number(length) !== end - start + 1)) return false;
  if (!from) return total !== null && end === total - 1 && start === Math.max(0, total - Number(to));
  return start === Number(from) && (!to || end <= Number(to));
}

/**
 * 把 m3u8 播放列表里的分片 / 变体 / 密钥地址重新签名成本站代理地址。
 * 网盘转码流的分片可能落在任意 CDN 子域，浏览器直接请求会因 Referer/Cookie/跨域失败，
 * 因此必须让所有子请求都经过 /api/proxy/stream，由服务端补齐请求头。
 */
export async function rewritePlaylistToProxy(text, baseUrl, tokenData) {
  const hostChecks = new Map();
  const signChild = async (raw) => {
    const value = String(raw || '').trim();
    if (!value || value.startsWith('#')) return value;
    let child;
    try {
      child = new URL(value, baseUrl);
    } catch {
      return value;
    }
    const target = child.toString();
    const deny = () => new HttpError(403, '播放清单中存在无法通过代理安全校验的地址', { code: 'manifest-host-denied' });
    if (child.username || child.password || !['https:', 'http:'].includes(child.protocol)) throw deny();

    // 清单常含数百条同域分片。每个域名只检查一次，分片真正请求时仍会再次校验。
    if (!hostChecks.has(child.origin)) {
      hostChecks.set(child.origin, streamUrlAllowed(target, { provider: tokenData.provider }));
    }
    if (!(await hostChecks.get(child.origin))) throw deny();
    const token = signStreamUrl(target, {
      ttlMs: ['quark', 'uc'].includes(tokenData.provider) ? NETDISK_STREAM_TTL_MS : CHILD_TOKEN_TTL_MS,
      ...(tokenData.provider ? { provider: tokenData.provider } : {}),
      ...(tokenData.tid ? { ticketId: tokenData.tid } : {}),
    });
    return `/api/proxy/stream?token=${encodeURIComponent(token)}`;
  };
  return Promise.all(text.split(/\r?\n/).map(async (sourceLine) => {
    let line = sourceLine;
    const trimmed = line.trim();
    if (!trimmed) return line;
    if (trimmed.startsWith('#')) {
      // #EXT-X-KEY / #EXT-X-MAP 的 URI 属性同样需要代理（密钥/fMP4 初始化段请求也带凭据）。
      // 注意：不能把 async signChild 直接传给 String.replace，否则会被转成 "[object Promise]"。
      const matches = [...line.matchAll(/URI="([^"]+)"/g)];
      for (const match of matches) {
        const signed = await signChild(match[1]);
        line = line.replace(match[0], `URI="${signed}"`);
      }
      return line;
    }
    return signChild(trimmed);
  })).then((lines) => lines.join('\n'));
}

/**
 * 代理 B 站等平台的真实视频流：浏览器 <video> 无法自定义 Referer / Cookie，
 * 因此由服务端带上必要请求头转发，并透传 Range 以支持拖动进度。
 * 只接受签名令牌 + 白名单域名，不缓存、不落盘。
 */
router.get('/stream', async (req, res) => {
  const tokenData = verifyStreamToken(req.query.token);
  if (!tokenData) throw new HttpError(403, '站内播放地址已过期，请重新解析', { code: 'stream-token-expired' });
  const target = tokenData.url;
  if (!(await streamUrlAllowed(target, { provider: tokenData.provider }))) {
    console.error(`[proxy] 拒绝代理：${safeHostOf(target) || target.slice(0, 60)}`);
    throw new HttpError(403, '播放地址无法通过代理安全校验', { code: 'stream-host-denied' });
  }

  const upstreamContext = streamUpstreamContext(target, { fallbackProvider: tokenData.provider });
  const ticket = getStreamTicket(tokenData.tid);
  if (tokenData.tid && (!ticket || (tokenData.provider === 'quark' && ticket.cookieVersion !== platformCookieVersion('quark')))) throw new HttpError(403, '站内播放凭据已失效，请重新解析', { code: 'stream-ticket-expired' });
  // 凭据只允许发回给签发它的平台；重定向到其他平台时剥离 Cookie/Origin。
  const credentialProvider = tokenData.provider || upstreamContext.provider;
  const buildHeaders = (currentTarget) => {
    const context = streamUpstreamContext(currentTarget, { fallbackProvider: tokenData.provider });
    const targetProvider = streamProvider(currentTarget);
    // 票据里的 Cookie/UA/Origin 只允许发回签发平台自有域名；
    // 重定向到第三方 CDN 时使用该 CDN 的通用上下文，避免网盘 Cookie 外泄。
    const sameProvider = targetProvider === credentialProvider
      || (targetProvider === 'extra' && credentialProvider === 'bilibili');
    const headers = {
      'User-Agent': (sameProvider && ticket?.userAgent) || context.userAgent || BROWSER_UA,
      Accept: '*/*',
    };
    const referer = sameProvider ? ticket?.referer || context.referer : context.referer;
    const origin = sameProvider ? ticket?.origin || context.origin : context.origin;
    if (referer) headers.Referer = referer;
    if (origin) headers.Origin = origin;
    const cookie = sameProvider && new URL(currentTarget).protocol === 'https:' ? ticket?.cookie || context.cookie : '';
    if (cookie) headers.Cookie = cookie;
    if (req.headers.range) headers.Range = req.headers.range;
    if (req.headers['if-range']) headers['If-Range'] = req.headers['if-range'];
    return headers;
  };

  let upstream;
  let currentTarget = target;
  const isNetdisk = ['quark', 'uc'].includes(tokenData.provider);
  const requestedRange = /^bytes=\d*-\d*$/.test(req.headers.range || '') ? req.headers.range : '-';
  let upstreamController;
  const cancelUpstream = () => upstreamController?.abort();
  res.once('close', cancelUpstream);
  try {
    // 手动跟随重定向，每一跳都重新校验域名白名单，避免重定向成为 SSRF 跳板。
    for (let hop = 0; hop <= 4; hop += 1) {
      // 超时只约束“建立连接并拿到响应头”，不能覆盖整个响应体：
      // 否则视频播到 20 秒时上游连接会被强制中断，表现为画面卡住不动。
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const controller = new AbortController();
        upstreamController = controller;
        if (res.destroyed) return;
        const timer = setTimeout(() => controller.abort(), 20000);
        try {
          upstream = await fetch(currentTarget, {
            headers: buildHeaders(currentTarget),
            redirect: 'manual',
            signal: controller.signal,
          });
        } catch (error) {
          if (res.destroyed) return;
          if (!isNetdisk || attempt) throw error;
          continue;
        } finally {
          clearTimeout(timer);
        }
        // 网盘 CDN 偶发拒绝某个 Range；只在尚未向客户端传数据时重试一次。
        if (attempt || !isNetdisk
          || ![502, 503, 504].includes(upstream.status) || res.destroyed) break;
        upstream.body?.cancel?.().catch(() => {});
        await new Promise((resolve) => setTimeout(resolve, 250));
        if (res.destroyed) return;
      }
      if ([301, 302, 303, 307, 308].includes(upstream.status)) {
        const location = upstream.headers.get('location');
        upstream.body?.cancel?.();
        if (!location || hop === 4) throw new Error('redirect');
        currentTarget = new URL(location, currentTarget).toString();
        if (!(await streamUrlAllowed(currentTarget, { provider: tokenData.provider }))) {
          console.error(`[proxy] 重定向到不允许的域名：${safeHostOf(currentTarget)}`);
          throw new HttpError(403, '视频源跳转到了无法通过代理安全校验的地址', { code: 'stream-host-denied' });
        }
        continue;
      }
      break;
    }
  } catch (error) {
    if (error instanceof HttpError) throw error;
    console.error(`[proxy] 连接上游失败：${safeHostOf(currentTarget) || currentTarget.slice(0, 60)}（${String(error).slice(0, 80)}）`);
    throw new HttpError(502, '视频源连接失败', { code: 'upstream-connect' });
  }
  if (!upstream.ok && upstream.status !== 206) {
    upstream.body?.cancel?.();
    console.error(`[proxy] 上游返回 ${upstream.status}：${safeHostOf(currentTarget)} range=${requestedRange}`);
    throw new HttpError(502, `视频源返回 ${upstream.status}`, { code: 'upstream-status', status: upstream.status });
  }

  res.setHeader('Cache-Control', 'no-store');
  if (!upstream.body) return res.end();

  const reader = upstream.body.getReader();
  let bytesSent = 0;
  let readTimedOut = false;
  async function readChunk() {
    const timer = isNetdisk ? setTimeout(() => {
      readTimedOut = true;
      cancelUpstream();
      reader.cancel().catch(() => {});
    }, NETDISK_READ_IDLE_MS) : null;
    try {
      const chunk = await reader.read();
      if (!readTimedOut) return chunk;
    } catch (error) {
      if (!readTimedOut) throw error;
    } finally {
      clearTimeout(timer);
    }
    throw new HttpError(504, '网盘源站长时间未返回视频数据', { code: 'upstream-read-timeout' });
  }
  try {
    const first = await readChunk();
    if (first.done && isNetdisk && !res.destroyed) {
      throw new HttpError(502, '网盘源站返回了空响应', { code: 'upstream-empty' });
    }
    if (first.done) return res.end();
    const contentType = String(upstream.headers.get('content-type') || '');
    const headText = Buffer.from(first.value.slice(0, 100)).toString('utf8');
    const looksLikePlaylist = PLAYLIST_SNIFF.test(headText);
    const isPlaylist = /mpegurl/i.test(contentType) || looksLikePlaylist;
    if (isPlaylist) {
      // 播放列表：整段读出后重写子地址，再以文本形式返回。
      const chunks = [Buffer.from(first.value)];
      let size = chunks[0].length;
      for (;;) {
        const { done, value } = await readChunk();
        if (done) break;
        chunks.push(Buffer.from(value));
        size += value.length;
        if (size > PLAYLIST_MAX_BYTES) break;
      }
      const text = Buffer.concat(chunks).toString('utf8');
      const rewritten = PLAYLIST_SNIFF.test(text)
        ? await rewritePlaylistToProxy(text, currentTarget, tokenData)
        : text;
      if (res.writableEnded) return;
      res.status(200);
      res.setHeader('Content-Type', /mpegurl/i.test(contentType) ? contentType : 'application/vnd.apple.mpegurl');
      res.setHeader('Content-Length', Buffer.byteLength(rewritten));
      return res.end(rewritten);
    }
    // 普通媒体流：透传 Range 相关响应头并保持 206 状态，支持拖动进度。
    if (isNetdisk && !matchesMediaRange(req.headers.range, upstream)) {
      throw new HttpError(502, '网盘源站返回了不匹配的视频字节区间', { code: 'upstream-range-mismatch' });
    }
    res.status(upstream.status);
    for (const name of FORWARD_HEADERS) {
      const value = upstream.headers.get(name);
      if (value) res.setHeader(name, value);
    }
    res.setHeader('Content-Type', contentType || 'application/octet-stream');
    async function* mediaChunks() {
      const expectedLength = upstream.headers.get('content-length');
      bytesSent += first.value.byteLength;
      yield first.value;
      for (;;) {
        const { done, value } = await readChunk();
        if (done) break;
        bytesSent += value.byteLength;
        yield value;
      }
      if (isNetdisk && expectedLength !== null && bytesSent !== Number(expectedLength)) {
        throw new HttpError(502, '网盘源站未发送完整视频数据', { code: 'upstream-incomplete' });
      }
    }
    await pipeline(Readable.from(mediaChunks(), { objectMode: false }), res);
  } catch (error) {
    if (isNetdisk && (readTimedOut || !res.destroyed || !['ERR_STREAM_PREMATURE_CLOSE', 'AbortError'].includes(error.code || error.name))) {
      console.warn('[proxy] 网盘传输异常', { host: safeHostOf(currentTarget), range: requestedRange, bytesSent, code: error.details?.code || error.code || error.name });
    }
    if (!res.headersSent && !res.destroyed) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(502, '视频源读取中断', { code: 'upstream-read-failed' });
    }
    if (!res.destroyed) res.destroy();
  } finally {
    res.off('close', cancelUpstream);
    await reader.cancel().catch(() => {});
  }
});

export default router;
