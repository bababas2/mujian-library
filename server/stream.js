import crypto from 'node:crypto';
import { config } from './config.js';

const DEFAULT_STREAM_SUFFIXES = ['.bilivideo.com', '.bilivideo.cn'];
const TOKEN_TTL_MS = 30 * 60 * 1000;

function matchesExtraHost(host) {
  return config.streamProxyAllowHosts.some((entry) => {
    const normalized = entry.toLowerCase();
    return host === normalized || host.endsWith(`.${normalized}`);
  });
}

/** 只允许代理白名单域名的流地址，避免被当作任意请求跳板。 */
export function streamUrlAllowed(target) {
  try {
    const parsed = new URL(target);
    const host = parsed.hostname.toLowerCase();
    if (!host) return false;
    if (parsed.protocol === 'https:') {
      return DEFAULT_STREAM_SUFFIXES.some((suffix) => host.endsWith(suffix)) || matchesExtraHost(host);
    }
    if (parsed.protocol === 'http:') return matchesExtraHost(host);
    return false;
  } catch {
    return false;
  }
}

/** 为流地址签发短时效令牌：令牌绑定地址本身，过期或被篡改都会失效。 */
export function signStreamUrl(target, ttlMs = TOKEN_TTL_MS) {
  const payload = Buffer.from(JSON.stringify({ url: target, exp: Date.now() + ttlMs })).toString('base64url');
  const signature = crypto.createHmac('sha256', config.sessionSecret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

export function verifyStreamToken(token) {
  const [payload, signature] = String(token || '').split('.');
  if (!payload || !signature) return null;
  const expected = crypto.createHmac('sha256', config.sessionSecret).update(payload).digest('base64url');
  const given = Buffer.from(signature);
  const wanted = Buffer.from(expected);
  if (given.length !== wanted.length || !crypto.timingSafeEqual(given, wanted)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (typeof data?.url !== 'string' || typeof data?.exp !== 'number') return null;
    if (Date.now() > data.exp) return null;
    return data.url;
  } catch {
    return null;
  }
}
