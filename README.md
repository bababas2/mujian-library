# 幕间 · 私人片库

整理影片、片源和字幕，并记录观看进度。

## Windows 便携版

在 [GitHub Releases](https://github.com/bababas2/mujian-library/releases) 找到 Windows ZIP，完整解压后双击 `Mujian.exe`。首次打开时用 `admin` 和应用提供的随机密码登录。应用包含运行时，片库和观看进度保存在电脑的用户目录。

查看 [Windows 运行和打包说明](desktop/WINDOWS.md)。

## 本地网页

使用 Node.js 24 或更新版本。把 `.env.example` 复制为 `.env`，设置管理员密码和随机会话密钥，然后执行：

```sh
npm ci
npm run build
npm start
```

在浏览器打开 [http://localhost:3001](http://localhost:3001)。网盘及其他平台的 Cookie 可在登录后从管理页配置。
