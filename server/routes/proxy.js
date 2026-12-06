import express from 'express';
import { HttpError } from '../auth.js';
import { streamUpstreamContext, streamUrlAllowed, verifyStreamToken } from '../stream.js';

const router = express.Router();

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
const FORWARD_HEADERS = ['content-type', 'content-length', 'content-range', 'accept-ranges'];

/**
 * 代理 B 站等平台的真实视频流：浏览器 <video> 无法自定义 Referer / Cookie，
 * 因此由服务端带上必要请求头转发，并透传 Range 以支持拖动进度。
 * 只接受签名令牌 + 白名单域名，不缓存、不落盘。
 */
router.get('/stream', async (req, res) => {
  const target = verifyStreamToken(req.query.token);
  if (!target) throw new HttpError(403, '播放地址已过期，请重新打开播放页');
  if (!streamUrlAllowed(target)) throw new HttpError(403, '不允许代理该地址');

  const upstreamContext = streamUpstreamContext(target);
  const headers = {
    'User-Agent': BROWSER_UA,
    Referer: upstreamContext.referer,
    Accept: '*/*',
  };
  if (req.headers.range) headers.Range = req.headers.range;
  if (req.headers['if-range']) headers['If-Range'] = req.headers['if-range'];
  if (upstreamContext.cookie) headers.Cookie = upstreamContext.cookie;

  let upstream;
  try {
    upstream = await fetch(target, { headers, redirect: 'follow', signal: AbortSignal.timeout(20000) });
  } catch {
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
