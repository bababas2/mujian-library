# 交接文档 · 媒体库（mujian-library）

> 给接手的 AI / 开发者：先读「未解决问题」和「踩坑记录」两节，再动代码。
> 本文只写**已验证的事实**与**明确的假设**，两者分开标注。

---

## 1. 项目概况

- 名称：`private-screening-room`（仓库 `bababas2/mujian-library`）
- 形态：单体 Node + React。React 前端（Vite 构建，产物 `dist/`）+ Express 后端（`server/`），生产由后端直接托管 `dist/`。
- Node 版本要求：`>=24.0.0`（`package.json` engines）
- 用户实际运行环境：**Windows 本地**（`E:\trae\b\mujian-library`），不是容器。AI 沙箱是 Linux，两者行为差异要注意。
- 主要功能：影视作品/片源/字幕管理、成员权限与邀请、观看进度、备份导出，以及**站内解析播放**（B 站 / 微博 / 夸克 & UC 网盘 / 直链）。

### 运行与构建

```bash
npm ci          # 或 npm install
npm run build   # vite 构建到 dist/
npm run check   # 所有后端文件 node --check 语法检查
npm start       # node server/index.js，默认端口 3001
npm run dev     # 后端 watch + vite dev server
```

**注意**：沙箱里 `node_modules` 可能被清空（出现过多次），报 `vite: not found` 时先 `npm ci`。

### 环境变量（`.env`，已 gitignore，不要提交真实值）

完整模板见仓库根目录 [`.env.example`](.env.example)。

| 变量 | 作用 |
|---|---|
| `PORT` | 服务端口，默认 3001 |
| `SESSION_SECRET` | 会话签名密钥，生产要求 ≥32 字符随机串 |
| `ADMIN_PASSWORD` | 管理员密码；留空则生成随机初始密码 |
| `DATA_DIR` | 数据目录，默认 `./data`（SQLite + 字幕） |
| `BILIBILI_COOKIE` | B 站登录 Cookie；可只填 `SESSDATA` 值，会自动补前缀 |
| `BILIBILI_API_BASE` | 默认 `https://api.bilibili.com` |
| `WEIBO_COOKIE` / `WEIBO_API_BASE` | 微博 Cookie 与接口域名 |
| `QUARK_COOKIE` / `QUARK_API_BASE` | 夸克网盘 Cookie（默认 `https://drive-pc.quark.cn`） |
| `UC_COOKIE` / `UC_API_BASE` | UC 网盘 Cookie（默认 `https://pc-api.uc.cn`） |
| `STREAM_PROXY_ALLOW_HOSTS` | 额外放行的流媒体域名（逗号分隔） |
| `COOKIE_SECURE` / `TRUST_PROXY` | 反向代理与 HTTPS 相关 |

> 配置读取集中在 [`server/config.js`](server/config.js)，Cookie 做了容错清洗（支持 `Cookie:` 前缀、引号、换行）。

---

## 2. 目录与关键文件

```
server/
  index.js              # 入口，挂载路由
  config.js             # 环境变量与配置
  stream.js             # 代理签名/域名白名单/上游请求头策略（核心）
  db.js / auth.js / serializers.js / files.js
  routes/
    lookup.js           # B 站 / 微博 / 豆瓣 / 网盘 解析入口
    netdisk.js          # 夸克 & UC 分享解析、转码流、下载直链
    proxy.js            # /api/proxy/stream 流代理 + m3u8 重写
    library.js / titles.js / sources.js / subtitles.js / progress.js / parsers.js / auth.js

src/
  components/DashPlayer.jsx   # B 站 DASH（MSE 合流）播放引擎
  pages/PlayerPage.jsx        # 播放页，含「播放方式」「清晰度」切换
  pages/AdminPage.jsx         # 管理页，显示各 Cookie 状态
  lib/api.js / constants.js / format.js
```

数据库：`data/library.sqlite`。字幕：`data/subtitles/`。两者都不入库（仅保留 `.gitkeep`）。

---

## 3. 媒体播放链路（当前实现）

### 3.1 统一入口

- 前端 [`PlayerPage.jsx`](src/pages/PlayerPage.jsx) 按 `source.platform` 分流：
  - `bilibili` → `GET /api/lookup/bilibili?url=&qn=`
  - 网盘（`netdisk` 或 URL 命中 `pan.quark.cn`/`drive.uc.cn`）→ `GET /api/lookup/netdisk?url=&fid=&pwd=&quality=`
  - `weibo` → `GET /api/lookup/weibo?url=&quality=`
  - `direct` → 直接用 `source.url`
- 所有真实流都经 `GET /api/proxy/stream?token=...` 转发，因为浏览器无法自定义 `Referer`/`Cookie`。

### 3.2 代理安全模型（[`server/stream.js`](server/stream.js)）

- Token：HMAC-SHA256 签名的 base64url payload（含目标 URL、过期时间、provider、可选 `tid`）。
- 网盘凭据（Cookie/UA/Referer/Origin）**不放 URL**，存服务端 `streamTickets`，URL 只带随机 `tid`。
- 域名白名单：
  - `bilibili`：https + 公网 DNS 校验即放行（B 站大量第三方边缘 CDN，后缀无法穷举）；http 仅限已知后缀。
  - `quark` / `uc`：https + 公网 DNS 校验即放行（转码分片常落在非 `*.quark.cn` 的 CDN）。
  - `weibo`：`*.weibocdn.com` / `*.sinaimg.cn` / `*.miaopai.com`，允许 http。
- 重定向：手动逐跳跟随（最多 4~5 跳），每跳重新校验域名；**Cookie 只发给签发平台自有域**，第三方 CDN 只带 Referer。

### 3.3 B 站

- 解析流程（[`server/routes/lookup.js`](server/routes/lookup.js)）：
  1. `x/web-interface/view` 取 `cid`/标题/时长，失败回退 `x/player/pagelist`。
  2. `buildBilibiliDash()`：`playurl?fnval=16&qn=120&platform=pc` 取 DASH；按 qn 分组，同档优先 `avc1`（H.264），再 `hev1/hvc1`。
  3. `buildBilibiliStream()`：`playurl?fnval=1` 取 MP4 直链（`durl`），先 `platform=pc`，失败回退 `platform=html5`（≤720P）。
  4. 自动档（`qn=auto`）**以 MP4 直链打底**，并把 DASH 档位合并进清晰度列表；只有显式 `qn=d` / `qn=d<数字>` 才走 DASH 引擎。
- 清晰度 key 约定：`m<qn>` = MP4 档位，`d<qn>` = DASH 档位（如 `d120`）。
- Cookie 登录态检测：`GET /api/lookup/status` 返回 `bilibiliLogin`（`true/false/null`），用固定视频 `playurl` 是否给出 `>64`（高于 720P）的档位判断，结果缓存 5 分钟。
- 前端 [`DashPlayer.jsx`](src/components/DashPlayer.jsx)：MSE 双 `SourceBuffer` 合流，解析 `sidx` 索引，按分片 Range 拉取；带 15 秒看门狗，无数据则触发回退链 `DASH → MP4 → 内嵌播放器`。
- 播放页「播放方式」：`auto`（自动，MP4 打底）/ `dash`（强制分片）/ `mp4`（直链）/ `embed`（官方 iframe），记忆在 `localStorage['screening.bilibiliMode']`。

### 3.4 夸克 / UC（[`server/routes/netdisk.js`](server/routes/netdisk.js)）

1. `POST /share/sharepage/token`（`pwd_id` + `passcode`）→ `stoken`。
2. `GET /share/sharepage/detail` 逐层列目录，6 并发、最多 3 层/60 目录/800 文件，结果缓存 30 分钟。
3. 取流优先 `POST /file/v2/play`（`fid`、`pwd_id`、`stoken`、`share_fid_token`、`resolutions`、`supports: fmp4,m3u8`），可返回多路 `video_list`。
4. 取流失败 → `POST /file/download`（`fids` + `share_fid_tokens`）取临时直链，`task_id` 存在则轮询 `/task`（约 30 次、累计 ~30 秒）。
5. **播放类型探测**：拿首块 4KB，按 `Content-Type` / `#EXTM3U` 判定 HLS 还是渐进式/fMP4，立即 `cancel()`，不会把大文件读进内存。
6. 前端：`hls=true` 走 `hls.js`，否则原生 `<video src>`；播放页「播放方式」= `transcode`（转码流）/ `download`（直链，`quality=download`）。

---

## 4. 已完成的修复（按提交倒序）

| 提交 | 内容 |
|---|---|
| `461d8b4` | 网盘 CDN 重定向保留平台 Referer 但不泄露 Cookie；按内容而非 URL 识别 m3u8 |
| `860e61e` | DASH 初始化段截止到 `moov`（不把 `sidx` 当媒体段）；允许 `qn=d` / `qn=m` 参数 |
| `8ca7e97` | **修复 DASH 下载队列死锁**；修复 m3u8 `EXT-X-MAP` 重写产生 `[object Promise]` |
| `e6e47b6` | B 站自动档改回 MP4 打底，DASH 仅手动；网盘 HLS 报错带详情 + 15s 看门狗 |
| `2cd3354` | 播放页「播放方式」手动切换（B 站 4 种 / 网盘 2 种）；DASH 优先 H.264、标注 HEVC |
| `afc672b` | DASH 失败自动回退 MP4；修复 `bilibiliLoginValid` 函数体缺失；夸克补日志 |
| `e64204b` | B 站优先 DASH；服务器 probe 失败不再丢弃高画质；夸克直链轮询 5.6s → 30s |
| `14c6207` | 新增 B 站登录态检测 `bilibiliLogin`；恢复超大文件下载直链兜底 |

### 两个已定位的高价值根因（不要回退）

1. **DASH 死锁**：旧版 `pump()` 把网络下载排在 SourceBuffer 追加队列之后，又等待该队列，形成自等待 → 分片永远不下载，只加载出时长。现版本下载循环与 append 串行队列已解耦。
2. **HLS `EXT-X-MAP` 被写成 `[object Promise]`**：旧版把 async 函数直接传给 `String.replace()`，m3u8 中 `URI="[object Promise]"`，fMP4 初始化段必然 404 → 黑屏。现版本逐个 `await` 后替换，并有回归脚本验证。

---

## 5. 未解决问题（交接重点）

> 状态说明：以下两个问题是用户持续反馈的，修复已提交但**尚未获得用户验证回执**。
> 请先让用户拉取 `461d8b4` 之后重新 `npm run build` + 重启后端 + `Ctrl+Shift+R` 强刷，再收集证据。

### 5.1 B 站「画质到不了 1080P+」/ DASH 播不出来

**用户原话**：「dash 都播放不了 MP4 可以」「b站有了选项 但所有视频都播放不出来」。
**截图证据**：播放器已加载出时长（`0:05 / 1:09`），画面全黑、点播放无反应；清晰度下拉显示「超清 4K」。

**已确认**：
- 用户的 B 站 Cookie 有效（能拿到 DASH 4K 档位的清晰度列表）。
- MP4 直链链路可正常播放。
- DASH 分片链路曾因上述死锁 100% 失败（已修，待验证）。

**明确的技术约束（不是 bug，别浪费时间"修"）**：
- B 站 4K（qn=120）通常**只有 HEVC（`hev1`/`hvc1`）**。若用户系统/浏览器没有 HEVC 解码能力（Chrome on Windows 默认没有，除非装 HEVC 扩展或使用 Edge 且系统有 HEVC 组件），`MediaSource.isTypeSupported()` 会返回 false，**任何前端实现都无法播放**。
- 现版本已会明确报错「浏览器不支持视频编码 hev1.…」而不是黑屏。
- MP4 直链（`fnval=1`）的上限是 1080P，且部分视频只有 720P；`platform=html5` 仅 720P。

**下一步排查建议（按顺序）**：
1. 让用户在播放页把「播放方式」切到 `mp4`，确认清晰度下拉里最高档位是多少（预期 1080P）。若只有 720P，说明 Cookie 未真正登录或该视频本身最高 720P。
2. 切到 `dash`，记录**页面错误文案**。若是「浏览器不支持视频编码 hev1/hvc1」，则属于客户端解码能力限制，可考虑：
   - 在清晰度列表把 HEVC 档位标注清楚（已做）并**默认跳过**；
   - 或在服务端用 ffmpeg 转码（成本高，需评估）；
   - 或引导用户用 Edge/Safari（支持 HEVC）观看 4K。
3. 若报「DASH 初始化失败 / 分片拉取失败」，检查 `[bilibili]` 与 `[proxy]` 日志中的 HTTP 状态码，确认是签名过期、节点 403 还是 Range 不被支持。
4. 若字幕/音画不同步，检查 `sidx` 的 `earliestPresentationTime` 与音视频时长是否接近（见 `DashPlayer.jsx` 中 `durationOf`）。

### 5.2 夸克超大文件（约 44GB / 4K）解析不出来、一直黑屏

**用户原话**：「夸克问题还是一样 大文件不行 没反应一直黑屏」。
**关键日志（用户提供，已核实）**：

```
[netdisk] quark file/v2/play fid=77cb43c846b44ceab0258b04e8d552f1 size=47494129050 返回 4 路流，可用 4 路：1066P, 600P, 400P, 200P
```

**已确认**：
- 文件大小 47,494,129,050 字节（≈44.2 GiB）。
- 夸克**确实返回了 4 路转码流**，说明 Cookie 有效、`file/v2/play` 调用成功、不是"没解析出来"。
- 最高档只有 **1066P**（不是 4K）→ 说明夸克对超大文件**没有生成 4K 转码**（可能超过转码分辨率上限/未完成/需要会员）。
- 因此「黑屏」发生在**播放阶段**，而不是解析阶段。

**已修复的两个可疑点（待验证）**：
- `EXT-X-MAP` 被重写成 `[object Promise]`（fMP4 初始化段必挂 → 黑屏）。
- 判定 HLS 仅靠 URL 后缀 → 无后缀的 fMP4 直链被误交给 hls.js（黑屏）；现改为按响应内容探测。

**仍未排除的可能原因**：
1. **转码流本身对大文件不可用**：夸克可能返回了 URL 但分片实际 403/空。需看 `[proxy]` 日志的 HTTP 状态。
2. **`share_fid_token` / `stoken` 过期**：目录缓存 30 分钟、播放缓存 30 分钟，但夸克签名直链有效期可能更短（约 1 小时）。用户若停留过久再播放会 403。
3. **`Range` 不被支持**：hls.js 拉分片与 `<video>` 拖动都依赖 206。若上游忽略 Range 返回 200 全量，40GB 会直接拖死。`proxy.js` 已透传 `content-range`，但需确认上游是否真的返回 206。
4. **会员/直链权限**：原画（4K）走 `file/download` 直链，非会员报 `download file size limit`。用户若是会员仍失败，需看 `/task` 返回的 `status` 与错误码。
5. **HLS 分片落在需二次鉴权的新域名**（如带 `auth_key` 过期的 CDN），代理会用 `quark` provider 生成子 token，但若上游要求不同的 `Referer` 组合仍可能 403。

**下一步排查建议（按顺序）**：
1. 让用户在播放页把「播放方式」切到 **下载直链**，记录是否可播；同时抓后端 `[netdisk]` 日志（应出现「播放探测 ... => 渐进式/fMP4」或「手动下载直链模式成功/失败」）。
2. 复现黑屏时抓 `[proxy]` 日志：重点看 `上游返回 xxx`、`视频源返回 xxx`、`拒绝代理`。
3. 用 `curl -I` 直接请求 `file/v2/play` 返回的 `video_info.url`（带 Cookie/Referer/Range），确认：
   - 状态码是 200 还是 206；
   - `content-type` 是 `application/vnd.apple.mpegurl` 还是 `video/mp4`；
   - `content-length` 是否巨大（说明是整文件而非分片）。
4. 若确认为「夸克不为 44GB 文件提供可用转码」，则**产品层降级**：明确提示用户「该文件超出夸克在线转码能力，请用夸克客户端下载后本地播放」，并提供原画直链下载入口（而非站内播放）。
5. 可考虑：对 `size > 20GB` 且请求档位为 4K 的文件，直接优先走 `file/download` 直链，避免在注定失败的转码流上等待。

### 5.3 其他已知未完善项

- `DashPlayer` 不支持 `#EXT-X-BYTERANGE` 式清单（B 站用 sidx，暂不需要）。
- DASH 只有视频/音频各一条，未做码率自适应（ABR）。
- 播放缓存 `playCache`（30 分钟）与夸克直链实际有效期可能不一致，过期后需重新打开页面。
- 微博链路仅做了 URL 解析与多源合并，未在本轮验证。

---

## 6. 踩坑记录（避免重复犯错）

1. **不要靠 URL 后缀猜媒体类型**：夸克转码地址经常没有 `.m3u8`；必须按 `Content-Type` / 首字节 `#EXTM3U` 判断。
2. **不要把 async 函数传给 `String.replace()`**：会得到 `[object Promise]`。必须 `await` 后替换。
3. **`sidx` 不是媒体数据**：只能用于计算分片偏移，绝不能 `appendBuffer` 给 SourceBuffer；初始化段应截止到 `moov`。
4. **不要把下载循环塞进 SourceBuffer 的串行队列**：会自等待死锁。
5. **探测大文件时禁止 `arrayBuffer()`**：必须流式读首块后 `cancel()`。
6. **Cookie 只发给签发平台自有域**：重定向到第三方 CDN 时必须剥离，防止泄露。
7. **不要为了"提速"按体积跳过大文件的兜底逻辑**：曾因此把会员可取到的 40GB 直链也拦掉。
8. **`git push` 可能需要凭据**：沙箱里先执行 `gh auth setup-git`，否则报 `could not read Username`。
9. **沙箱 `node_modules` 可能被清空**：报 `vite: not found` 时先 `npm ci`。
10. **不要在没有日志证据时大范围重写播放器**：历史上因此反复返工。改一处、验一处。

---

## 7. 交接检查清单（Codex 起手用）

- [ ] `git pull` 到 `461d8b4` 或更新；确认 `git log --oneline -3`。
- [ ] `npm ci` → `npm run build` → `npm run check` 全部通过。
- [ ] 确认 `.env` 至少有 `SESSION_SECRET`、`BILIBILI_COOKIE`、`QUARK_COOKIE`（本地自行配置，不要提交）。
- [ ] 请求 `GET /api/lookup/status`，确认 `bilibiliLogin` 与 `quarkCookie` 状态。
- [ ] 让用户按「5.1 / 5.2」复现一次，收集：页面错误原文、浏览器 Console（`[dash-player]`/`[hls]`）、后端日志（`[bilibili]`/`[netdisk]`/`[proxy]`）。
- [ ] 依据日志定位到**具体一跳**（解析 / 签名 / 代理请求 / 容器类型 / 浏览器解码），再改代码。

---

## 8. 汇报给用户的模板

定位问题时请按这三段输出，不要笼统说"已修复"：

1. **现象**：哪一类失败（解析失败 / 代理 403 / 容器类型不匹配 / 浏览器不支持编码）。
2. **证据**：对应的日志行或接口返回字段。
3. **结论**：是代码缺陷（已改）还是平台/客户端限制（给出降级方案）。

## 9. 杀死比尔分享实测：播放接口响应 Cookie（2026-07-11）

- 用户授权诊断分享 `ffd9939adde5`。该文件为 82,128,677,617 字节的 HEVC/DV/HDR MKV，接口返回 2160P、810P、540P、270P 四路成功转码，并非缺少 4K 转码。
- **已验证根因**：`/file/v2/play` 的响应会更新 `Video-Auth` 和 `__puus`。对同一个 4K 播放地址，使用调用前的 Cookie 返回 HTTP 412；使用响应更新后的 Cookie 返回 HTTP 206、`video/mp4`，文件头含 `ftyp`。
- `resolveNetdiskStream` 已改为在播放接口完成后生成凭据快照，同时供探测与代理票据使用。不要恢复旧的“接口响应之前快照”逻辑。每张票据仍保存独立字符串，换集不会改变之前的凭据。
- 回归：`node tests/netdisk-video-auth.mjs` 覆盖首次授权、重新取链更新授权及旧票据保持独立。真实分享已验证解析到 4K；不代表完整电影或浏览器解码全程已验证。

### 后续实测：起播后的分段失败与 MP4 元数据

- 4K（转码文件约6GB）首段可返回206，但偏移1MB的Range实测曾返回503；810P同一偏移返回206。源站偶发故障与Cookie授权失败需分开诊断。
- 4K MP4的`moov`长度实测为17,693,019字节。不能凭收到4KB `ftyp`断言浏览器能起播；浏览器需要加载完整元数据。
- 网盘代理对502/503/504在未传输响应体时最多重试一次，保留同一Range；传输一部分后的断流不能直接重放，否则会破坏视频字节序列。回归：`node tests/netdisk-proxy-retry.mjs`。
- MP4新增起播监测：用户按播放后，15秒没有progress事件才触发恢复；元数据仍在到达时允许继续等待，总上限90秒。暂停时不会自动换画质。
- 隔离Chromium真实分享测试：810P经真实代理返回206，加载元数据后`readyState=4`，1440×810画面，进度超过5秒；这不代表整部长片稳定性已验证。

### 手动画质锁定

- 网盘清晰度菜单区分“自动”和固定画质。手动选择2160P后，前端卡顿恢复只重取同档，不自动降到810P。连续失败保留画质并显示提示，用户仍可手动切换。
- 后端显式`quality`请求同样只探测该档位，不回退其他档位或下载原文件；档位不可用时返回明确错误和可选画质，避免菜单消失。无指定画质时保留自动选择逻辑。
- `node tests/netdisk-quality-lock.mjs`覆盖固定4K故障、暂时503、档位消失及自动回退。隔离浏览器验证两次重试与最终失败均保持4K，切回自动后可回退并实际播放。

### 起播超时不再触发逐级降画质

- 用户反馈《可能的爱》提示“长时间未开始缓冲，正在尝试810P”后继续降级。原MP4起播监测仍使用15秒无progress作为断流依据，但元数据加载阶段progress事件可能稀疏，不能据此判定当前画质不可用。
- MP4起播阶段在readyState=0时允许90秒无progress、解析元数据后允许30秒无progress，整体等待上限120秒。等待5秒显示正在加载视频头部及当前画质。
- 起播超时（含HLS）或起播前媒体错误只重取同档，最多两次，不因该条件连续降到810P/540P；最终提示保留画质供手动选择。实际播放后的自动模式降级和手动画质锁定逻辑保留。
- 隔离浏览器回归：模拟20秒没有progress仍保持4K，补齐数据后实际起播；连续模拟超时仅发出两次quality=4k请求，未请求低画质。

### iOS B站高清列表与网盘error=4诊断

- 用户报告iOS Safari/Chrome仅720P。已定位代码缺陷：显式MP4/分片失败回退`m80`时跳过DASH查询，丢失所有高清切换项；DASH失败返回`{error}`时还可能错误访问`byQn`导致500。现在MP4仍合并真实DASH档位，失败时显示高清接口提示。
- 实测库内B站视频`BV1QnyhzNER5`：view接口412，但pagelist回退200；MP4接口实际quality=64，DASH实际提供125/120/112/80等档位。不能把MP4的720P上限误判为账号无高清权限。
- DASH播放器及能力检测兼容`ManagedMediaSource`，设置`disableRemotePlayback`，遵守`streaming`状态与`startstreaming`事件。管理型分片接口未允许下载时不启动假超时降级。没有MSE/MMS的旧系统仍无法在此分片引擎播放高清。
- 网盘原提示“浏览器无法打开”对应media.error=4，不足以判断编码或Cookie。现在发生error=3/4时通过本站代理限量读取头部，区分HTTP失败和媒体数据；已返回媒体但仍无法打开时停止重复取链，不声称已解决设备解码问题。
- 《可能的爱》官方直链实测Safari常用0-1字节及后续Range均返回正确206。4K轨道元数据含AVC配置01640034（H.264 High Level5.2）和mp4a音频；这些事实尚不能证明具体iPhone支持或不支持该视频。
- 回归：`node tests/media-diagnostics.mjs`、`node tests/bilibili-quality-options.mjs`；隔离浏览器验证MMS-only能力下AVC高清可选择、回退720P仍保留高清、网盘HTTP503触发有限重取而媒体不兼容停止重取。模拟环境不等同于真机Safari。
