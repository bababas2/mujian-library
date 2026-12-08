import express from 'express';
import { HttpError } from '../auth.js';
import { getStreamTicket, streamUpstreamContext, streamUrlAllowed, verifyStreamToken } from '../stream.js';

const router = express.Router();

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
const FORWARD_HEADERS = ['content-type', 'content-length', 'content-range', 'accept-ranges'];

/**
 * 代理 B 站等平台的真实视频流：浏览器 <video> 无法自定义 Referer / Cookie，
 * 因此由服务端带上必要请求头转发，并透传 Range 以支持拖动进度。
 * 只接受签名令牌 + 白名单域名，不缓存、不落盘。
 */
router.get('/stream', async (req, res) => {
  const tokenData = verifyStreamToken(req.query.token);
  if (!tokenData) throw new HttpError(403, '播放地址已过期，请重新打开播放页');
  const target = tokenData.url;
  if (!streamUrlAllowed(target)) throw new HttpError(403, '不允许代理该地址');

  const upstreamContext = streamUpstreamContext(target);
  const ticket = getStreamTicket(tokenData.tid);
  if (tokenData.tid && !ticket) throw new HttpError(403, '播放凭据已过期，请重新打开播放页');
  // 凭据只允许发回给签发它的平台；重定向到其他平台时剥离 Cookie/Origin。
  const credentialProvider = tokenData.provider || upstreamContext.provider;
  const buildHeaders = (currentTarget) => {
    const context = streamUpstreamContext(currentTarget);
    const sameProvider = context.provider === 'extra' || !credentialProvider || context.provider === credentialProvider;
    const headers = {
      'User-Agent': (sameProvider && ticket?.userAgent) || context.userAgent || BROWSER_UA,
      Accept: '*/*',
    };
    const referer = sameProvider ? ticket?.referer || context.referer : context.referer;
    const origin = sameProvider ? ticket?.origin || context.origin : context.origin;
    if (referer) headers.Referer = referer;
    if (origin) headers.Origin = origin;
    const cookie = sameProvider ? ticket?.cookie || context.cookie : context.cookie;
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
        if (!streamUrlAllowed(currentTarget)) throw new HttpError(403, '视频源跳转到了不允许的域名');
        continue;
      }
      break;
    }
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, '视频源连接失败');
  }
  if (!upstream.ok && upstream.status !== 206) {
    upstream.body?.cancel?.();
    throw new HttpError(502, `视频源返回 ${upstream.status}`);
  }

  res.status(upstream.status);
  for (const name of FORWARD_HEADERS) {
    const value = upstream.headers.get(name);
    if (value) res.setHeader(name, value);
  }
  res.setHeader('Cache-Control', 'no-store');
  if (!upstream.body) return res.end();

  const reader = upstream.body.getReader();
  res.on('close', () => { reader.cancel().catch(() => {}); });
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done || res.writableEnded) break;
      res.write(Buffer.from(value));
    }
  } catch {
    // 客户端中断或上游断开：直接结束响应即可。
  }
  res.end();
});

export default router;
