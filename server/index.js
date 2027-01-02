import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import './db.js';
import { HttpError, requireAuth } from './auth.js';
import authRoutes from './routes/auth.js';
import titleRoutes from './routes/titles.js';
import sourceRoutes from './routes/sources.js';
import subtitleRoutes from './routes/subtitles.js';
import progressRoutes from './routes/progress.js';
import libraryRoutes from './routes/library.js';
import parserRoutes from './routes/parsers.js';
import lookupRoutes from './routes/lookup.js';
import proxyRoutes from './routes/proxy.js';

const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY === 'true') app.set('trust proxy', 1);

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: false, limit: '2mb' }));

const loginAttempts = new Map();
app.use('/api/auth/login', (req, res, next) => {
  const key = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const current = loginAttempts.get(key);
  if (current && current.resetAt <= now) loginAttempts.delete(key);
  const attempt = loginAttempts.get(key);
  if (attempt && attempt.count >= 20) {
    return res.status(429).json({ error: { message: '登录尝试过多，请 15 分钟后再试' } });
  }
  res.on('finish', () => {
    if (res.statusCode === 401) {
      const item = loginAttempts.get(key);
      loginAttempts.set(key, { count: (item?.count || 0) + 1, resetAt: now + 15 * 60000 });
    } else if (res.statusCode === 200) {
      loginAttempts.delete(key);
    }
  });
  next();
});

app.get('/api/health', (_req, res) => res.json({ ok: true }));
app.use('/api/auth', authRoutes);
app.use('/api', requireAuth);
app.use('/api/titles', titleRoutes);
app.use('/api/sources', sourceRoutes);
app.use('/api/subtitles', subtitleRoutes);
app.use('/api/progress', progressRoutes);
app.use('/api/library', libraryRoutes);
app.use('/api/parsers', parserRoutes);
app.use('/api/lookup', lookupRoutes);
app.use('/api/proxy', proxyRoutes);

app.use('/api', (_req, _res, next) => next(new HttpError(404, '接口不存在')));

if (fs.existsSync(config.distDir)) {
  app.use(express.static(config.distDir, { index: false, maxAge: config.isProduction ? '1h' : 0 }));
  app.get('/{*splat}', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(config.distDir, 'index.html'));
  });
}

app.use((error, _req, res, _next) => {
  let status = error.status || 500;
  let message = error.message || '服务器内部错误';
  if (error.type === 'entity.too.large') {
    status = 413;
    message = '提交内容过大';
  } else if (error.code === 'LIMIT_FILE_SIZE') {
    status = 413;
    message = '字幕文件超过上传上限（SUP 64 MB，其他格式 20 MB）';
  } else if (error instanceof SyntaxError && 'body' in error) {
    status = 400;
    message = '请求数据格式不正确';
  }
  if (status >= 500) console.error(error);
  res.status(status).json({
    error: {
      message: status >= 500 && !error.status ? '服务器内部错误，请查看运行日志' : message,
      ...(error.details ? { details: error.details } : {}),
    },
  });
});

export const httpServer = app.listen(config.port, config.host, () => {
  console.log(`幕间 API 已启动: http://localhost:${config.port}`);
  console.log(`数据目录: ${config.dataDir}`);
});
