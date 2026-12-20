# 架构说明

> 面向想读源码或二次开发的人。先看 [README](../README.md) 和 [使用说明](USAGE.md) 了解产品行为。

原创作者：**栖叶** · Copyright (c) 2026 栖叶 · MIT License

## 总览

云盘音乐电脑版是标准 Electron 桌面应用：

```mermaid
flowchart LR
  subgraph Renderer["渲染层（sandboxed）"]
    UI["React + TypeScript<br/>App / NowPlaying / PlayerBar / Settings"]
    Audio["HTMLAudioElement"]
    Float["桌面歌词浮窗<br/>electron/lyrics.html"]
  end

  subgraph Main["Electron 主进程"]
    IPC["ipcMain handlers<br/>contextBridge preload"]
    Cloud["CloudClient<br/>天翼云盘接口"]
    Scanner["Scanner / Metadata / NameFixer"]
    Media["MediaServer<br/>127.0.0.1 本机 HTTP"]
    Cache["CacheManager / DownloadManager"]
    Sync["FavoritesSync"]
    Store["Store / Storage / Logger"]
  end

  UI -->|"window.cloudmusic.*"| IPC
  Float -->|"desktopLyrics.* / lyric:*"| IPC
  IPC --> Cloud
  IPC --> Scanner
  IPC --> Cache
  IPC --> Sync
  IPC --> Store
  Media --> Audio
  UI --> Audio
  Cache --> Cloud
  Sync --> Cloud
  Float -. "本地 rAF 写 --p" .-> Float
```

- **主进程**负责一切网络、文件、Cookie、窗口和下载；渲染层通过 `preload.cjs` 暴露的 `window.cloudmusic` 白名单 API 调用。
- `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`；不向渲染层暴露 Node。
- 主窗口与桌面歌词都启用 `backgroundThrottling: false`，保证最小化 / 失焦时播放进度和扫光仍在走。
- Cookie 保存在 Electron `persist:cloudmusic` 分区（userData）；只有主进程的 `CloudClient` 能读。向 CDN 发 Range 请求前经过 `rangeCookieForUrl` 白名单，只有 `cloud.189.cn` 及子域才带 Cookie。
- 本机媒体流服务只监听 `127.0.0.1` 的随机端口，渲染层的 `<audio>` 从本机取流，避免把 Cookie 暴露给渲染层或跨域问题。

## 进程与模块

### `electron/main.js`

- 创建主窗口 / 登录窗口 / 桌面歌词窗口、托盘、系统菜单和窗口几何记忆；
- 注册全部 `ipcMain` handler（`auth:*`、`library:*`、`settings:*`、`downloads:*`、`cache:*`、`lyrics:*`、`playback:*`、`desktopLyrics:*`、`window:*`、`windowControls:*` 等）；
- 把主窗口的 `broadcast('tray:command', ...)` 等事件送到渲染层；桌面歌词的上一首/暂停/下一首也走 `tray:command`；
- 启动 / 退出时恢复播放位置与设置；启动只恢复歌曲和断点，不自动播放；
- 默认数据目录：`D:\CloudMusicData`（D 盘存在且可写时），否则 Electron 默认 `userData`；
- 可通过 `CLOUDMUSIC_USER_DATA` / `CLOUDMUSIC_DATA_DIR` 环境变量隔离测试数据。

### 云盘与曲库

| 模块 | 作用 |
| --- | --- |
| `cloud.js` | 天翼云盘网页接口：文件列表、文件信息、取下载直链、登录状态、用户信息、收藏名单文件操作；手动跟随 302，避免把 Cookie 带去第三方 CDN |
| `scanner.js` | 递归扫描根目录音频（大小 2–150MB、音频后缀过滤、非音乐过滤），6 路并发；输出规范化曲库条目 |
| `metadata.js` | 读取音频标签 / 时长 / 封面，联网补全缺失歌手，匹配 / 搜索 / 解析歌词（LRC / 逐字） |
| `nameFixer.js` | 清理曲目序号、补全未知歌手（本地规则 + 联网，分批限速，不可靠不写入） |
| `favoritesSync.js` | 收藏名单云同步：拉取最新名单、合并、写回、墓碑、账号隔离、旧文件清理 |
| `store.js` | 设置、曲库、收藏、最近播放、播放状态、歌词缓存索引等 JSON 持久化；原子写；旧设置字段兼容归一化 |
| `storage.js` | 缓存 / 下载目录选择、跨盘迁移（只搬登记文件）、账号分目录、目录权限校验 |

### 播放链路

| 模块 | 作用 |
| --- | --- |
| `mediaServer.js` | 本机 HTTP 媒体服务：`/stream/:songId` 支持 Range、按需从云盘 CDN 拉取；分片、并发、CDN 403 重试、缓存命中直读本地文件；结束 / 取消时释放连接 |
| `range-source.js` | Range 下载 / 泵数据：分片大小、并发、重试、`cloud.189.cn` Cookie 白名单、`.part` 断点文件写入 |
| `cacheManager.js` | 自动缓存下一首 / 当前播放（默认 120MB，可调 10–4096MB），LRU 淘汰；手动下载文件不参与淘汰 |
| `downloadManager.js` | 手动下载任务状态机：暂停 / 继续 / 取消 / 重试 / 断点续传；完成后原子移动到下载目录 |
| `lyric-preload.cjs` / `lyrics.html` | 独立的桌面歌词窗口：纯 HTML/CSS/JS，通过 `window.desktopLyrics` 收发选项 / 歌词 / 控制 / 拖动 / 缩放 / 点击穿透 |

### 渲染层 `src/`

- `App.tsx`：应用状态编排中心——启动加载、曲库筛选与整理、播放控制、歌词解析与偏移、桌面歌词 payload 同步、收藏同步、下载 / 缓存事件、设置、窗口控制、键盘快捷键。
- `components/NowPlayingView.tsx`：正在播放页（封面、播放控制、歌词卡片、色卡 / 换歌词 / 时间偏移 / 桌面歌词入口）。
- `components/LyricsPanel.tsx`：歌词滚动居中、当前句逐像素扫光、点击歌词跳转；`--lyric-progress` 为 0–100% 的 CSS 变量。
- `components/PlayerBar.tsx`：底部播放条、当前 / 下一句歌词（过长自动滚动）、播放控制、下载 / 缓存指示。
- `components/SettingsView.tsx`：设置分区（桌面歌词、缓存、账号、曲库、外观、关于、打赏）。
- `shared/naming.js`：主进程与渲染层共用的歌名清理 / 同名匹配 / 歌词解析 / 时长估算。
- `shared/lyricColors.js`：6 色色卡、颜色与字号归一化；浅色主题的显示色映射 `effectiveLyricColor`。
- `src/styles.css`：主题变量（`:root[data-theme='light']`）、布局、扫光渐变、`@property --lyric-progress` / `--pb-lyric-progress` 过渡。

## 歌词与扫光

### 歌词数据流

1. `metadata.js` 在云盘 / 本地缓存中查已有歌词；没有则从多来源检索候选（按时长接近排序）。
2. 主进程通过 IPC 把解析后的 `ParsedLyric` 送到渲染层；用户换歌词 / 修改 / 偏移会写入本机缓存（按账号隔离）。
3. `App.tsx` 用 `activeLyric(parsed, positionMs + offset, durationMs)` 计算当前句、下一句、0–1 的行内进度。
4. 正在播放页与底部播放条把进度写成 CSS 变量；桌面歌词把进度、当前句、下一句和 `spanMs` 发给浮窗。

### 正在播放页 / 底部播放条

- 主窗口的 `positionMs` 以约 100ms 节奏推进（`requestAnimationFrame` + `timeupdate`）。
- `.lyric-line.active` 的渐变使用 `--lyric-progress`；`styles.css` 用 `@property --lyric-progress` 注册百分比并加 `transition: --lyric-progress 0.12s linear`，把 10Hz 的进度更新平滑成逐帧动画。
- 底部播放条同理（`--pb-lyric-progress`）。
- 浅色主题下 `effectiveLyricColor` 把白色映射为深墨色、黄色映射为深琥珀色，避免白底隐身；原始设置值不变。

### 桌面歌词

- 收起态：`.stage` 背景透明，只有 `.lines`；`-webkit-text-stroke: 0.9px rgba(0,0,0,.72)` + `paint-order: stroke fill` 保证白底可读；不使用 `filter` / `text-shadow`。
- 展开态：`.stage.panel-open` 半透明深色玻璃 + backdrop-filter；`.control-layer` 只在面板展开时允许点击（其余区域仍可点歌词 / 拖动）。
- **本地 rAF 恒速扫光**：`App.tsx` 下发 `spanMs`（当前句总时长）和 `advancing`（`isPlaying && !buffering`）；`lyrics.html` 的 `sweepTick` 每帧计算
  `live = anchorProgress + (now - anchorTime) / spanMs` 并写 `--p`。
  - 同句内不因约 100ms 一次的回传进度而重置锚点（只有换句、暂停、缓冲恢复、`spanMs` 变化或偏差 >80ms 的拖动才重新对齐）；
  - 暂停 / 缓冲时停止 rAF 并停在真实进度；
  - 换句换行时按新句真实进度瞬间对齐，不会从上句 100% 回退。
- 窗口拖拽 / 八向缩放由主进程执行并持久化 `lyricBoundsMemory`（横排 / 竖排分别记忆）；方向切换以窗口中心为锚点并避开工作区。
- 点击穿透：主进程 `setIgnoreMouseEvents(true, { forward: true })`；渲染层根据指针是否在 `#current/#next` 上切换穿透，并在移出 / 失焦后延迟 1.2s 收起。

## 收藏云同步

- 云端根目录只保留最新一份 `云盘音乐收藏名单-<时间>.json`，旧文件校验成功后删除。
- 同一文件包含 `favorites`、`favoriteRemoved`（取消收藏墓碑）、`deleted`（删除墓碑）、歌词 / 偏移兼容字段（PC 只读取保存，不做双向歌词合并）、`revision` 等。
- 同步流程：拉最新 → 合并 → 计算差异 → 上传新文件 → 校验 → 清理旧文件；上传前先落本机并标 dirty；本机修改用 revision 防止同步中途覆盖。
- 账号隔离：`ownerKey` 取 `encryptAccount` 的哈希前 16 位；换账号时旧账号收藏不会被上传到新账号。
- 这是“最新名单为准”的整份文件同步，不是实时逐条合并；两端同时修改可能后写覆盖先写。

## 数据与安全边界

```text
D:\CloudMusicData\                 Chromium profile / 登录态
D:\CloudMusicData\data\
  library.json                     曲库
  favorites.json / favorites-sync.json / favorites-backup-logout-*.json
  playback.json                    上次歌曲、断点、音量、模式
  settings.json                    设置
  accounts\<ownerKey>\
    cover\  meta\                 账号隔离的封面 / 歌词缓存
    chosen_lyrics.json            用户选择 / 修改过的歌词
  downloads-index.json             手动下载登记
  cache\ / downloads\              自动缓存与下载文件
  logs\diag.log                    主日志
```

- Cookie、账号数据、缓存、日志都在本地，不上传任何遥测。
- 安装包 `files` 只含 `dist/**`、`electron/**`、`shared/**`、`package.json`；不包含 `.test-data`、测试曲库、登录态或用户文件。
- 需要隔离运行 / 测试时可用 `CLOUDMUSIC_USER_DATA`、`CLOUDMUSIC_DATA_DIR`；`CLOUDMUSIC_DISABLE_FAVORITES_SYNC=1` 可关闭云同步。

## 测试

- 核心逻辑用 `node:test` 跑纯 Node 单元测试：`npm run test:unit`（10 个文件，73 项）；其中 `author-mark.test.mjs` 校验作者署名与“无提示词/无运行时依赖”约束。
- 发布前在隔离数据目录上跑过 Electron UI 探针（桌面歌词布局 / 点击穿透 / 扫光性能与匀速性 / 浅色歌词 / 启动不自动播放），这些探针依赖本机测试曲库与登录 Cookie，未随仓库发布。
- 类型检查：`npm run typecheck`；渲染资源构建：`npm run build`；打包：`npm run dist`。

## 发布流程（维护者）

1. 更新 `package.json` 版本号和 `docs/CHANGELOG.md`。
2. `npm ci && npm run typecheck && npm run test:unit && npm run dist`。
3. 在 GitHub Releases 新建 tag `vX.Y.Z`，标题写“云盘音乐 · Windows 电脑版 vX.Y.Z”，上传 Setup / Portable 与 `SHA256SUMS.txt`。
4. Android 版发布在自己的仓库 `favorite-s/cloudmusic-android`，与 PC 版本相互独立；不要在同一个 Release 里混放 APK 与 EXE。

---

云盘音乐 · 电脑版 · 原创作者：栖叶 · 请保留作者署名，转载请注明原作者。
