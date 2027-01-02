import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const isDesktop = process.env.MUJIAN_DESKTOP === '1';
if (!isDesktop) {
  try {
    process.loadEnvFile(path.join(root, '.env'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

const dataDir = path.resolve(root, process.env.DATA_DIR || 'data');
const listEnv = (value) => String(value || '').split(',').map((item) => item.trim()).filter(Boolean);
// 兼容三种常见粘贴方式：整段 Cookie、带 “Cookie:” 前缀、被引号包裹或换行拼接。
const cleanCookie = (value) => {
  let text = String(value || '').trim();
  if (!text) return '';
  text = text.replace(/^cookie\s*:\s*/i, '').trim();
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
    text = text.slice(1, -1);
  }
  return text.replace(/\r?\n/g, '; ').replace(/\s*;\s*/g, '; ').trim();
};
const bilibiliCookie = cleanCookie(process.env.BILIBILI_COOKIE);
const weiboCookie = cleanCookie(process.env.WEIBO_COOKIE);
const quarkCookie = cleanCookie(process.env.QUARK_COOKIE);
const ucCookie = cleanCookie(process.env.UC_COOKIE);
const developmentSecret = 'local-development-session-secret-change-me';
const sessionSecret = process.env.SESSION_SECRET || developmentSecret;
const isProduction = process.env.NODE_ENV === 'production';

if (isProduction && (
  !process.env.SESSION_SECRET
  || sessionSecret === developmentSecret
  || sessionSecret === 'replace-with-a-long-random-string'
  || sessionSecret.length < 32
)) {
  throw new Error('生产环境必须在 .env 中设置至少 32 字符的随机 SESSION_SECRET，且不能使用示例值。');
}

if (isProduction && ['change-this-password', 'admin123'].includes(process.env.ADMIN_PASSWORD)) {
  throw new Error('生产环境不能使用示例管理员密码；请设置强密码，或留空以生成随机初始密码。');
}

export const config = {
  root,
  dataDir,
  dbPath: path.join(dataDir, 'library.sqlite'),
  subtitleDir: path.join(dataDir, 'subtitles'),
  distDir: path.join(root, 'dist'),
  port: Number(process.env.PORT || 3001),
  host: isDesktop ? '127.0.0.1' : '0.0.0.0',
  sessionSecret,
  isProduction,
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  sessionDays: 30,
  maxSubtitleSize: 20 * 1024 * 1024,
  maxSupSubtitleSize: 64 * 1024 * 1024,
  // B 站登录 Cookie（SESSDATA 值或整段 Cookie）。配置后 B 站来源改用真实流播放并可切换清晰度。
  bilibiliCookie: bilibiliCookie && !bilibiliCookie.includes('=') ? `SESSDATA=${bilibiliCookie}` : bilibiliCookie,
  bilibiliApiBase: (process.env.BILIBILI_API_BASE || 'https://api.bilibili.com').trim(),
  // 额外允许代理的流媒体域名（逗号分隔），默认只允许 B 站与微博的视频 CDN。
  streamProxyAllowHosts: listEnv(process.env.STREAM_PROXY_ALLOW_HOSTS),
  // 微博登录 Cookie（整段 Cookie，可选）。配置后微博视频解析在公开接口失败时会带上 Cookie 重试。
  weiboCookie,
  weiboApiBase: (process.env.WEIBO_API_BASE || 'https://m.weibo.cn').trim(),
  // 夸克 / UC 网盘登录 Cookie（整段 Cookie）。分享列表可匿名读取，取下载直链必须登录态。
  quarkCookie,
  ucCookie,
  quarkApiBase: (process.env.QUARK_API_BASE || 'https://drive-pc.quark.cn').trim(),
  ucApiBase: (process.env.UC_API_BASE || 'https://pc-api.uc.cn').trim(),
};
