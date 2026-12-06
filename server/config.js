import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

try {
  process.loadEnvFile(path.join(root, '.env'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

const dataDir = path.resolve(root, process.env.DATA_DIR || 'data');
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
  sessionSecret,
  isProduction,
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  sessionDays: 30,
  maxSubtitleSize: 20 * 1024 * 1024,
};
