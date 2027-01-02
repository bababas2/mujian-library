# 在 Windows 上运行幕间

1. 将 `Mujian-1.0.3-Windows-x64.zip` 完整解压到一个文件夹。
2. 打开解压后的 `Mujian` 文件夹，双击 `Mujian.exe`。请保持 exe 与同目录的文件一起使用。
3. 第一次打开时，点「复制密码」，在登录页以 `admin` 登录。登录后可在个人中心修改密码。
4. 应用菜单「幕间 → 打开数据文件夹」可以找到片库、已上传字幕和本机配置。升级程序前可备份这个文件夹。

本包面向 Windows 10/11 x64，已包含运行时。应用退出时关闭本地服务。Windows 可能提示应用未经签名。首次打开是空片库，网盘和 B 站等账号可在管理页面配置。

## 从源码构建

需要 Node.js 24 或更新版本。在项目根目录运行：

```powershell
npm.cmd ci
npm.cmd run desktop:win
```

便携 ZIP 会生成到 `release` 目录。需要在电脑上直接调试桌面窗口时，运行 `npm.cmd run desktop:start`。
