import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { config } from './config.js';

function readCookie(filename) {
  try {
    return readFileSync(filename, 'utf8').trim();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return '';
  }
}

const cookies = new Map(['bilibili', 'quark', 'weibo'].map((provider) => {
  const filename = path.join(config.dataDir, `.${provider}-session`);
  return [provider, { filename, saved: readCookie(filename), version: 0 }];
}));

export function platformCookie(provider) {
  return cookies.get(provider).saved || config[`${provider}Cookie`];
}

export function hasSavedPlatformCookie(provider) {
  return Boolean(cookies.get(provider).saved);
}

export function platformCookieVersion(provider) {
  return cookies.get(provider).version;
}

export function setPlatformCookie(provider, cookie) {
  const state = cookies.get(provider);
  const { filename } = state;
  if (!cookie) {
    rmSync(filename, { force: true });
  } else {
    mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
    const temporary = `${filename}.${randomUUID()}`;
    try {
      writeFileSync(temporary, cookie, { mode: 0o600, flag: 'wx' });
      renameSync(temporary, filename);
    } finally {
      rmSync(temporary, { force: true });
    }
  }
  state.saved = cookie;
  state.version += 1;
}
