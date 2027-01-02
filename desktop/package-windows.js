import { spawnSync } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import archiver from 'archiver';
import { packager } from '@electron/packager';
import { build } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const out = path.join(root, 'release');
const stage = await mkdtemp(path.join(os.tmpdir(), 'mujian-desktop-'));
const packageJson = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const electronVersion = packageJson.devDependencies.electron;

try {
  // Copy only app files. The cloud/library data, .env, screenshots and Git
  // history are outside this allowlist and never enter a portable build.
  for (const folder of ['server', 'shared', 'desktop']) {
    await cp(path.join(root, folder), path.join(stage, folder), { recursive: true });
  }
  await rm(path.join(stage, 'desktop', 'package-windows.js'));
  await writeFile(path.join(stage, 'package.json'), JSON.stringify({
    name: packageJson.name,
    productName: 'Mujian',
    version: packageJson.version,
    description: '幕间私人片库',
    type: 'module',
    main: 'desktop/main.js',
    dependencies: packageJson.dependencies,
  }, null, 2));
  await cp(path.join(root, 'package-lock.json'), path.join(stage, 'package-lock.json'));
  await build({ root, envDir: false, build: { outDir: path.join(stage, 'dist') } });

  const npm = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', [
    'ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund',
  ], { cwd: stage, stdio: 'inherit', shell: process.platform === 'win32' });
  if (npm.error || npm.status !== 0) throw npm.error || new Error('安装打包依赖失败');

  await mkdir(out, { recursive: true });
  const [directory] = await packager({
    dir: stage,
    out,
    name: 'Mujian',
    platform: 'win32',
    arch: 'x64',
    electronVersion,
    prune: false,
    overwrite: true,
    appVersion: packageJson.version,
    win32metadata: { CompanyName: 'Mujian', FileDescription: '幕间私人片库' },
  });
  await cp(path.join(root, 'desktop/WINDOWS.md'), path.join(directory, '使用说明.md'));
  const destination = path.join(out, `Mujian-${packageJson.version}-Windows-x64.zip`);
  await new Promise((resolve, reject) => {
    const zip = archiver('zip', { zlib: { level: 5 } });
    const file = createWriteStream(destination);
    zip.on('warning', reject);
    zip.on('error', reject);
    file.on('error', reject);
    file.on('close', resolve);
    zip.pipe(file);
    zip.directory(directory, 'Mujian');
    zip.finalize().catch(reject);
  });
  console.log(destination);
} finally {
  await rm(stage, { recursive: true, force: true });
}
