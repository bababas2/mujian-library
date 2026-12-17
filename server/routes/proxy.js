import { platformCookieVersion } from '../platform-cookies.js';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import express from 'express';
import { HttpError } from '../auth.js';
import { signStreamUrl, getStreamTicket, safeHostOf, streamProvider, streamUpstreamContext, streamUrlAllowed, verifyStreamToken } from '../stream.js';

const router = express.Router();

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
const FORWARD_HEADERS = ['content-type', 'content-length', 'content-range', 'accept-ranges'];
const PLAYLIST_SNIFF = /^\uFEFF?\s*#EXTM3U/;
const PLAYLIST_MAX_BYTES = 8 * 1024 * 1024;
const CHILD_TOKEN_TTL_MS = 25 * 60 * 1000;

/**
 * 把 m3u8 播放列表里的分片 / 变体 / 密钥地址重新签名成本站代理地址。
 * 网盘转码流的分片可能落在任意 CDN 子域，浏览器直接请求会因 Referer/Cookie/跨域失败，
 * 因此必须让所有子请求都经过 /api/proxy/stream，由服务端补齐请求头。
 */
export async function rewritePlaylistToProxy(text, baseUrl, tokenData) {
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
    if (!(await streamUrlAllowed(target, { provider: tokenData.provider }))) throw new HttpError(403, '视频分片地址指向了不允许代理的域名');
    const token = signStreamUrl(target, {
      ttlMs: CHILD_TOKEN_TTL_MS,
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
  if (!tokenData) throw new HttpError(403, '播放地址已过期，请重新打开播放页');
  const target = tokenData.url;
  if (!(await streamUrlAllowed(target, { provider: tokenData.provider }))) {
    console.error(`[proxy] 拒绝代理：${safeHostOf(target) || target.slice(0, 60)}`);
    throw new HttpError(403, '不允许代理该地址');
  }

  const upstreamContext = streamUpstreamContext(target, { fallbackProvider: tokenData.provider });
  const ticket = getStreamTicket(tokenData.tid);
  if (tokenData.tid && (!ticket || (tokenData.provider === 'quark' && ticket.cookieVersion !== platformCookieVersion('quark')))) throw new HttpError(403, '播放凭据已过期，请重新打开播放页');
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
  try {
    // 手动跟随重定向，每一跳都重新校验域名白名单，避免重定向成为 SSRF 跳板。
    for (let hop = 0; hop <= 4; hop += 1) {
      // 超时只约束“建立连接并拿到响应头”，不能覆盖整个响应体：
      // 否则视频播到 20 秒时上游连接会被强制中断，表现为画面卡住不动。
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20000);
      try {
        upstream = await fetch(currentTarget, {
          headers: buildHeaders(currentTarget),
          redirect: 'manual',
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
      if ([301, 302, 303, 307, 308].includes(upstream.status)) {
        const location = upstream.headers.get('location');
        upstream.body?.cancel?.();
        if (!location || hop === 4) throw new Error('redirect');
        currentTarget = new URL(location, currentTarget).toString();
        if (!(await streamUrlAllowed(currentTarget, { provider: tokenData.provider }))) {
          console.error(`[proxy] 重定向到不允许的域名：${safeHostOf(currentTarget)}`);
          throw new HttpError(403, '视频源跳转到了不允许的域名');
        }
        continue;
      }
      break;
    }
  } catch (error) {
    if (error instanceof HttpError) throw error;
    console.error(`[proxy] 连接上游失败：${safeHostOf(currentTarget) || currentTarget.slice(0, 60)}（${String(error).slice(0, 80)}）`);
    throw new HttpError(502, '视频源连接失败');
  }
  if (!upstream.ok && upstream.status !== 206) {
    upstream.body?.cancel?.();
    console.error(`[proxy] 上游返回 ${upstream.status}：${safeHostOf(currentTarget) || ''}`);
    throw new HttpError(502, `视频源返回 ${upstream.status}`);
  }

  res.setHeader('Cache-Control', 'no-store');
  if (!upstream.body) return res.end();

  const reader = upstream.body.getReader();
  res.on('close', () => { reader.cancel().catch(() => {}); });
  try {
    const first = await reader.read();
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
        const { done, value } = await reader.read();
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
    res.status(upstream.status);
    for (const name of FORWARD_HEADERS) {
      const value = upstream.headers.get(name);
      if (value) res.setHeader(name, value);
    }
    res.setHeader('Content-Type', contentType || 'application/octet-stream');
    if (req.headers.range && upstream.status === 200 && ['quark', 'uc'].includes(tokenData.provider)) {
      console.warn(`[proxy] ${tokenData.provider} 上游忽略 Range（HTTP 200）：${safeHostOf(currentTarget)} content-length=${upstream.headers.get('content-length') || '-'}`);
    }
    async function* mediaChunks() {
      yield first.value;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        yield value;
      }
    }
    await pipeline(Readable.from(mediaChunks(), { objectMode: false }), res);
  } catch (error) {
    // 客户端中断或上游断开：直接结束响应即可；签名失败等错误在响应前原样抛出。
    if (error instanceof HttpError && !res.headersSent) throw error;
    if (!res.writableEnded && !res.destroyed) res.end();
  } finally {
    await reader.cancel().catch(() => {});
  }
});

export default router;
