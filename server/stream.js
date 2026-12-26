import crypto from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import { config } from './config.js';

// B 站视频 CDN 除主域外还有 bilivdio.com 拼写变体域与 Akamai 海外镜像节点，缺一个都会让代理 403。
const DEFAULT_STREAM_SUFFIXES = ['.bilivideo.com', '.bilivideo.cn', '.bilivdio.com', 'upos-hz-mirrorakam.akamaized.net'];
// 微博视频 CDN 经常返回 http 地址，且流可能落在 weibocdn / sinaimg（us、mvas 等子域），因此这些后缀同时允许 http 与 https。
const WEIBO_STREAM_SUFFIXES = ['.weibocdn.com', '.miaopai.com', '.sinaimg.cn'];
// 夸克 / UC 的原画与下载直链主要落在 *.pds.quark.cn、*.drive.quark.cn 与 UC 云存储域。
const QUARK_STREAM_SUFFIXES = ['.quark.cn'];
const UC_STREAM_SUFFIXES = ['.uc.cn'];
const TOKEN_TTL_MS = 30 * 60 * 1000;
export const NETDISK_STREAM_TTL_MS = 6 * 60 * 60 * 1000;
const STREAM_TICKET_LIMIT = 500;
const streamTickets = new Map();
const NETDISK_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

/**
 * 网盘 Cookie 属于敏感凭据，不能放进会出现在浏览器 URL 里的 token payload。
 * 用随机票据 id 在服务端短期保存取链时的请求头快照。
 */
function createStreamTicket(credential, ttlMs) {
  const id = crypto.randomBytes(18).toString('base64url');
  if (streamTickets.size >= STREAM_TICKET_LIMIT) {
    const oldest = streamTickets.keys().next().value;
    if (oldest) streamTickets.delete(oldest);
  }
  streamTickets.set(id, { ...credential, exp: Date.now() + ttlMs });
  return id;
}

export function getStreamTicket(id) {
  if (!id) return null;
  const ticket = streamTickets.get(id);
  if (!ticket) return null;
  if (Date.now() > ticket.exp) {
    streamTickets.delete(id);
    return null;
  }
  return ticket;
}

function matchesExtraHost(host) {
  return config.streamProxyAllowHosts.some((entry) => {
    const normalized = entry.toLowerCase();
    return host === normalized || host.endsWith(`.${normalized}`);
  });
}

export function extraStreamHostAllowed(host) {
  return matchesExtraHost(String(host || '').toLowerCase());
}

/** 从 URL 字符串安全取主机名，失败返回空串。 */
export function safeHostOf(value) {
  try {
    return new URL(value).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function matchesSuffix(host, suffixes) {
  return suffixes.some((suffix) => host.endsWith(suffix));
}

export function streamProvider(target) {
  let host = '';
  try {
    host = new URL(target).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (matchesSuffix(host, QUARK_STREAM_SUFFIXES)) return 'quark';
  if (matchesSuffix(host, UC_STREAM_SUFFIXES)) return 'uc';
  if (matchesSuffix(host, WEIBO_STREAM_SUFFIXES)) return 'weibo';
  if (matchesSuffix(host, DEFAULT_STREAM_SUFFIXES)) return 'bilibili';
  return 'extra';
}

/** 只允许代理白名单域名的流地址，避免被当作任意请求跳板。
 * B 站从 2026 年起大量使用第三方边缘 CDN 域名（如 *.edge.*.cn:4483），后缀无法穷举，
 * 因此 provider 为 bilibili 时改为放行“公网地址 + 常规解析”的任意域名，
 * 靠 HMAC 签名保证 URL 只能来自服务端从 B 站 API 取到的直链。
 */
export async function streamUrlAllowed(target, { provider } = {}) {
  let parsed;
  try {
    parsed = new URL(target);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (!host || parsed.username || parsed.password) return false;
  const isHttp = parsed.protocol === 'http:' || parsed.protocol === 'https:';
  if (!isHttp) return false;
  if (provider === 'bilibili') {
    if (parsed.protocol === 'http:' && !matchesSuffix(host, DEFAULT_STREAM_SUFFIXES)) return false;
    return isPublicHost(host);
  }
  // 网盘转码流的 m3u8 分片可能落在任意 CDN 子域（不限于 *.quark.cn / *.uc.cn），
  // 与 B 站同样对待：https + 公网地址放行，靠 HMAC 签名保证地址只来自网盘 API 返回的链路。
  if ((provider === 'quark' || provider === 'uc') && parsed.protocol === 'https:') {
    return isPublicHost(host);
  }
  if (parsed.protocol === 'https:') {
    return matchesSuffix(host, DEFAULT_STREAM_SUFFIXES)
      || matchesSuffix(host, WEIBO_STREAM_SUFFIXES)
      || matchesSuffix(host, QUARK_STREAM_SUFFIXES)
      || matchesSuffix(host, UC_STREAM_SUFFIXES)
      || matchesExtraHost(host);
  }
  // http: 只放行微博（CDN 常返回 http）与 B 站后缀，以及额外配置的域名。
  return matchesSuffix(host, WEIBO_STREAM_SUFFIXES)
    || matchesSuffix(host, DEFAULT_STREAM_SUFFIXES)
    || matchesExtraHost(host);
}

const PRIVATE_IP_PATTERN = /^(0\.|10\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|:[fF]{4}:|f[cd][0-9a-f]{2}:|fe[89ab][0-9a-f]:)/i;

/** 域名必须解析出至少一个地址，且全部为公网地址，防止签名后的代理被用作内网跳板。 */
async function isPublicHost(host) {
  try {
    const results = await dnsLookup(host, { all: true, verbatim: true });
    if (results.length === 0) return false;
    return results.every((item) => !PRIVATE_IP_PATTERN.test(item.address));
  } catch {
    return false;
  }
}

/** 按目标域名决定上游需要的 UA、Referer、Origin 与 Cookie。
 * B 站第三方边缘节点没有 Referer 会被 403，因此带 fallbackProvider 兜底补上 B 站 Referer；
 * Cookie 不发给第三方域名，避免 SESSDATA 外泄，仅在命中 B 站自有后缀时携带。
 */
export function streamUpstreamContext(target, { fallbackProvider } = {}) {
  const provider = streamProvider(target);
  if (provider === 'quark') {
    return { userAgent: NETDISK_UA, referer: 'https://pan.quark.cn/', origin: 'https://pan.quark.cn', cookie: config.quarkCookie };
  }
  if (provider === 'uc') {
    return { userAgent: NETDISK_UA, referer: 'https://drive.uc.cn/', origin: 'https://drive.uc.cn', cookie: config.ucCookie };
  }
  if (provider === 'weibo') {
    return { provider, referer: 'https://weibo.com/', cookie: config.weiboCookie };
  }
  if (provider === 'bilibili') {
    return { provider, referer: 'https://www.bilibili.com/', cookie: config.bilibiliCookie };
  }
  if (fallbackProvider === 'bilibili') {
    return { provider: 'bilibili', referer: 'https://www.bilibili.com/', cookie: '' };
  }
  if (fallbackProvider === 'quark') {
    return { provider: 'quark', userAgent: NETDISK_UA, referer: 'https://pan.quark.cn/', origin: 'https://pan.quark.cn', cookie: '' };
  }
  if (fallbackProvider === 'uc') {
    return { provider: 'uc', userAgent: NETDISK_UA, referer: 'https://drive.uc.cn/', origin: 'https://drive.uc.cn', cookie: '' };
  }
  return { provider, referer: '', origin: '', cookie: '' };
}

/**
 * 为流地址签发短时效令牌。
 * 网盘直链按取链时的 Cookie / UA 签名，因此把凭据快照保存在服务端票据中，
 * 令牌只携带随机票据 id，避免 Cookie 出现在浏览器地址里。
 * m3u8 重写分片地址时可通过 options.ticketId 复用已有票据，避免每个分片都新建凭据。
 */
export function signStreamUrl(target, options = {}) {
  const ttlMs = options.ttlMs || TOKEN_TTL_MS;
  const ticketId = options.ticketId
    || (options.credential ? createStreamTicket(options.credential, ttlMs) : null);
  const payload = Buffer.from(JSON.stringify({
    url: target,
    exp: Date.now() + ttlMs,
    ...(options.provider ? { provider: options.provider } : {}),
    ...(ticketId ? { tid: ticketId } : {}),
  })).toString('base64url');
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
    return data;
  } catch {
    return null;
  }
}
