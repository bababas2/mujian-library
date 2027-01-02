import { app, BrowserWindow, clipboard, dialog, Menu, session, shell } from 'electron';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const PORT = 32782;
const ORIGIN = `http://127.0.0.1:${PORT}`;
let window;
let server;

function readOrCreate(filename, create) {
  try {
    return readFileSync(filename, 'utf8').trim();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const value = create();
    writeFileSync(filename, value + '\n', { mode: 0o600, flag: 'wx' });
    return value;
  }
}

function openExternal(url) {
  try {
    const target = new URL(url);
    if (['http:', 'https:'].includes(target.protocol) && !target.username && !target.password) {
      shell.openExternal(target.href).catch(() => {});
    }
  } catch { /* Ignore invalid external URLs. */ }
}

function configureWindow() {
  window = new BrowserWindow({
    title: '幕间',
    width: 1440,
    height: 960,
    minWidth: 760,
    minHeight: 520,
    backgroundColor: '#101010',
    show: false,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, webviewTag: false },
  });
  window.once('ready-to-show', () => window.show());
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (URL.canParse(url) && new URL(url).origin === ORIGIN) return { action: 'deny' };
    openExternal(url);
    return { action: 'deny' };
  });
  for (const name of ['will-navigate', 'will-redirect']) {
    window.webContents.on(name, (event, url) => {
      if (!URL.canParse(url) || new URL(url).origin !== ORIGIN) event.preventDefault();
    });
  }
}

async function launch() {
  const dataDir = path.join(app.getPath('userData'), 'library');
  mkdirSync(dataDir, { recursive: true });
  const initialFile = path.join(dataDir, '.initial-admin');
  const database = path.join(dataDir, 'library.sqlite');
  const firstPassword = !existsSync(database) || existsSync(initialFile)
    ? readOrCreate(initialFile, () => randomBytes(18).toString('base64url'))
    : null;
  Object.assign(process.env, {
    MUJIAN_DESKTOP: '1',
    NODE_ENV: 'production',
    DATA_DIR: dataDir,
    PORT: String(PORT),
    SESSION_SECRET: readOrCreate(path.join(dataDir, '.desktop-secret'), () => randomBytes(32).toString('hex')),
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: firstPassword || '',
    COOKIE_SECURE: 'false',
    TRUST_PROXY: 'false',
    BILIBILI_API_BASE: 'https://api.bilibili.com',
    WEIBO_API_BASE: 'https://m.weibo.cn',
    QUARK_API_BASE: 'https://drive-pc.quark.cn',
    UC_API_BASE: 'https://pc-api.uc.cn',
    STREAM_PROXY_ALLOW_HOSTS: '',
    PUBLIC_APP_URL: ORIGIN,
  });

  ({ httpServer: server } = await import('../server/index.js'));
  if (!server.listening) await once(server, 'listening');

  const profile = session.defaultSession;
  function allowsFullscreen(contents, permission, requestingUrl) {
    return permission === 'fullscreen' && contents === window?.webContents
      && URL.canParse(requestingUrl) && new URL(requestingUrl).origin === ORIGIN;
  }
  profile.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(allowsFullscreen(contents, permission, details.requestingUrl));
  });
  profile.setPermissionCheckHandler((contents, permission, requestingOrigin) => {
    return allowsFullscreen(contents, permission, requestingOrigin);
  });
  if (firstPassword) {
    profile.webRequest.onCompleted({ urls: [`${ORIGIN}/api/auth/login`] }, ({ statusCode, method }) => {
      if (method === 'POST' && statusCode === 200) rmSync(initialFile, { force: true });
    });
  }

  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: '幕间', submenu: [
      { label: '打开数据文件夹', click: () => { shell.openPath(dataDir).catch(() => {}); } },
      { type: 'separator' },
      { label: '退出', role: 'quit' },
    ] },
    { label: '编辑', submenu: [
      { label: '复制', role: 'copy' },
      { label: '粘贴', role: 'paste' },
      { label: '全选', role: 'selectAll' },
    ] },
    { label: '视图', submenu: [
      { label: '切换窗口全屏', role: 'togglefullscreen', accelerator: 'F11' },
    ] },
  ]));

  configureWindow();
  await window.loadURL(ORIGIN);
  if (firstPassword) {
    const result = await dialog.showMessageBox(window, {
      title: '首次登录',
      type: 'info',
      message: '管理员账号：admin',
      detail: '点击下方按钮复制随机初始密码，然后在登录页粘贴。登录后可以在个人中心改密。',
      buttons: ['复制密码', '关闭应用'],
      defaultId: 0,
      cancelId: 1,
    });
    if (result.response === 0) clipboard.writeText(firstPassword);
    else app.quit();
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!window || window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => { server?.close(); });
  app.whenReady().then(launch).catch((error) => {
    dialog.showErrorBox('幕间无法启动', error.code === 'EADDRINUSE'
      ? `本地端口 ${PORT} 正被使用。关闭占用该端口的应用后重试。`
      : error.message);
    app.quit();
  });
}
