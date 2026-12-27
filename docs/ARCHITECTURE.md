# 架构说明

> 面向想读源码或二次开发的人。先看 [README](../README.md) 和 [使用说明](USAGE.md) 了解产品行为。

当前版本 **v2.2.0**。原创作者：**栖叶** · Copyright (c) 2026 栖叶 · MIT License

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
- 注册全部 `ipcMain` handler（`auth:*`、`library:*`、`localMusic:*`、`localLyrics:*`、`online:*`、`settings:*`、`downloads:*`、`cache:*`、`lyrics:*`、`playback:*`、`desktopLyrics:*`、`window:*`、`windowControls:*` 等）；
- 管理全局快捷键（`globalShortcut` 注册 / 冲突状态 / 录制时临时停用）、Windows 开机自启登录项和“启动时最小化到托盘”；
- 通过 `update:check` 按需请求 GitHub 最新公开 Release，`update:openRelease` 只允许打开本仓库的 GitHub Releases 页面；
- 把主窗口的 `broadcast('tray:command', ...)` 等事件送到渲染层；桌面歌词的上一首/暂停/下一首也走 `tray:command`；
- 启动 / 退出时恢复播放位置与设置；启动只恢复歌曲和断点，不自动播放；
- 默认数据目录：`D:\CloudMusicData`（D 盘存在且可写时），否则 Electron 默认 `userData`；
- 可通过 `CLOUDMUSIC_USER_DATA` / `CLOUDMUSIC_DATA_DIR` 环境变量隔离测试数据。

### 云盘与曲库

| 模块 | 作用 |
| --- | --- |
| `cloud.js` | 天翼云盘网页接口：文件列表、文件信息、取下载直链、登录状态、用户信息、收藏名单文件操作；手动跟随 302，避免把 Cookie 带去第三方 CDN |
| `scanner.js` | 递归扫描根目录音频（大小 2–150MB、音频后缀过滤、非音乐过滤），6 路并发；输出规范化曲库条目 |
| `localMusic.js` | 设置里独立的“本地音乐”文件夹扫描：递归收音频、生成稳定 `local:<hash>` id、读取同名 `.lrc`；只读列表，不改云盘曲库、不动原文件 |
| `onlineSearch.js` | 在线音乐源协议：flac 兼容搜索 / getUrl / 封面、GD 兼容搜索 / 音质降级 / 封面，GD 限速、Cookie 与超时；默认源为空 |
| `onlineService.js` | 在线试听准备（`local:online:<hash>` 临时歌曲）、上传编排、在线封面、进度事件；不写曲库 / 本地音乐 / 最近播放 |
| `onlineUploader.js` | PC 签名上传：`createUploadFile` → 流式 PUT → `commitUploadFile`；大整数 uploadFileId 保护、/云盘音乐 创建、唯一名、音频头校验 |
| `onlineLx.js` | LX Music 自定义音源脚本运行时：vm 沙箱、`lx.request/on/send/utils`、多平台 search + musicUrl 多源回退、音质降级、URL 可用性探测；默认不加载任何源 |
| `metadata.js` | 读取音频标签 / 时长 / 封面，联网补全缺失歌手，匹配 / 搜索 / 解析歌词（LRC / 逐字） |
| `nameFixer.js` | 清理曲目序号、补全未知歌手（本地规则 + 联网，分批限速，不可靠不写入） |
| `favoritesSync.js` | 收藏名单云同步：拉取最新名单、合并、写回、墓碑、账号隔离、旧文件清理 |
| `store.js` | 设置、账号级云盘曲库（`accounts/<key>/library.json`，全局 `library.json` 作当前账号镜像）、收藏、最近播放、播放状态、账号歌词、**按歌曲账号级歌词偏移（`accounts/<key>/lyric-offsets.json`）**、设备级本地音乐索引（`local-music.json`）与设备歌词（`local-lyrics.json`）持久化；原子写；旧设置字段兼容归一化 |
| `storage.js` | 缓存 / 下载目录选择、跨盘迁移（只搬登记文件）、账号分目录、目录权限校验 |
| `startup.js` | Windows 开机自启：安装版登记当前安装 exe，便携版优先 `PORTABLE_EXECUTABLE_FILE`；开发环境不写系统登录项 |
| `updateChecker.js` | 轻量更新检查：语义版本比较、GitHub Release 解析、超时 / 限流 / 断网错误处理；不自动下载或安装 |

### 播放链路

| 模块 | 作用 |
| --- | --- |
| `mediaServer.js` | 本机 HTTP 媒体服务：`/stream/:songId` 支持 Range、按需从云盘 CDN 拉取；分片、并发、CDN 403 重试、缓存命中直读本地文件；结束 / 取消时释放连接 |
| `range-source.js` | Range 下载 / 泵数据：分片大小、并发、重试、`cloud.189.cn` Cookie 白名单、`.part` 断点文件写入 |
| `cacheManager.js` | 自动缓存下一首（默认 120MB，可调 10–4096MB），LRU 淘汰；渲染层在非缓冲时发起下一首缓存；当前在线流不再阻止下一首缓存 |
| `downloadManager.js` | 手动下载任务状态机：暂停 / 继续 / 取消 / 重试 / 断点续传；完成后原子移动到下载目录；维护设备级下载元数据（`localSongs` / `getDownloadedSong`），换号 / 退出后列表与播放仍可用；完成后触发设备歌词抓取 |
| `preload.cjs` / `lyric-preload.cjs` / `lyrics.html` | 主窗口白名单桥接与独立的桌面歌词窗口；浮窗通过 `window.desktopLyrics` 收发选项 / 歌词 / 控制 / 拖动 / 缩放 / 点击穿透 |

### 渲染层 `src/`

- `App.tsx`：应用状态编排中心——启动加载、曲库筛选与整理、显式播放队列、播放控制、歌词解析与偏移、桌面歌词 payload 同步、收藏同步、下载 / 缓存事件、设置、窗口控制、键盘快捷键。
- `components/NowPlayingView.tsx`：正在播放页（封面、播放控制、歌词卡片、色卡 / 换歌词 / 时间偏移 / 桌面歌词入口）。
- `components/QueuePanel.tsx`：显式播放队列抽屉（当前/已播/接下来、拖动或按钮排序、移除、清空后续、用当前列表更新）。
- `components/StartupShortcutSettings.tsx`：开机自启、启动最小化、全局快捷键录制 / 清除 / 恢复默认 / 重复与注册失败提示。
- `components/UpdateChecker.tsx`：设置 → 关于里的手动检查更新、更新说明弹窗和打赏之外的发布页入口。
- `components/LyricsPanel.tsx`：歌词滚动居中、当前句逐像素扫光、点击歌词跳转；`--lyric-progress` 为 0–100% 的 CSS 变量。
- `components/PlayerBar.tsx`：底部播放条、当前 / 下一句歌词（过长自动滚动）、播放控制、下载 / 缓存指示。
- `components/SettingsView.tsx`：设置分区（桌面歌词、缓存、账号、曲库、外观、启动与快捷键、关于与更新、打赏）。
- `components/LocalMusicSettings.tsx`：设置 → 本地音乐的独立扫描卡片（选择文件夹 / 重新扫描 / 清除扫描结果）。
- `components/Sidebar.tsx`：固定顺序 云盘音乐 → 我喜欢的 → 最近播放 → 本地音乐 → 已下载 → 已删除；云盘音乐为账号级曲库，本地音乐/已下载为设备级列表。
- `shared/naming.js`：主进程与渲染层共用的歌名清理 / 同名匹配 / 歌词解析 / 时长估算。
- `shared/lyricColors.js`：6 色色卡、颜色与字号归一化；浅色主题的显示色映射 `effectiveLyricColor`。
- `shared/playQueue.js`：队列 id 规范化、插到下一首、移除、拖动排序、清空后续等纯函数。
- `shared/shortcuts.js`：全局快捷键动作表、默认组合键、accelerator 规范化、键盘事件录制与重复检测（主进程与设置页共用）。
- `src/styles.css`：主题变量（`:root[data-theme='light']`）、布局、扫光渐变、`@property --lyric-progress` / `--pb-lyric-progress` 过渡。

## 播放队列与全局快捷键（v1.1）

- **队列模型**：`App.tsx` 维护显式 `queueIds`（最多 5000 首，去重），通过曲库映射成 `Song[]`；`playback.save({ queueIds })` 单独持久化，普通进度保存不会覆盖。`queueRef` 只服务播放和预加载，不再直接跟随当前可见列表。
- **模式与预加载**：`pickForwardQueueId` 统一计算顺序 / 随机 / 单曲循环（手动下一首）的下一首；随机模式先写入 `plannedNextRef` 预选，预加载 / 自动缓存 / 自动或手动下一首复用同一目标。当前歌曲不缓冲时后台缓存下一首（本地歌曲 3s、在线流 6s 后）；单曲循环不预加载；已在本机的下一首跳过。
- **何时改变**：从列表 / 搜索结果 / 右键“播放”点歌，以当前列表建立新队列；右键“下一首播放”把歌曲插到当前歌后面；队列面板可拖动（HTML5 Pointer Events，自定义命中）或上下移动、移除、清空后续、按当前列表重建。搜索、切换分类、排序不会改队列。
- **播放入口**：上一首 / 下一首 / 自动下一首 / 随机模式 / 预加载都读这条队列；当前歌曲不能拖走或移除；歌曲被删除或远端同步删除时自动清理失效 id。重启后恢复队列表（当前歌缺失则补回队首）。
- **全局快捷键**：`shared/shortcuts.js` 定义 5 个动作与默认值；主进程用 `globalShortcut.register` 注册，`settings:set` / 录制结束 / 重试时重注册。注册失败或应用内重复写入 `failures`，通过 `shortcuts:changed` 和 `shortcuts:status` 给设置页展示。
- **录制隔离**：设置页开始录制时调用 `shortcuts:setSuspended(true)` 临时注销全部全局快捷键（20 秒兜底恢复），结束 / 取消 / 失焦 / 卸载时恢复；按键事件在 window capture 阶段被录制控件独占，不会触发旧快捷键或本地播放快捷键。
- **开机自启 / 启动最小化**：`settings.autoLaunch` 通过 `startup.js` 写入 Windows 登录项（仅打包 Windows 版本，便携版优先 `PORTABLE_EXECUTABLE_FILE`）；`startMinimized` 在 `ready-to-show` 时若有托盘则不显示主窗口，托盘 / 第二次启动 / “显示主窗口”快捷键可重新打开。
- **更新检查**：`updateChecker.js` 只在手动点击时 `GET /repos/favorite-s/cloudmusic-pc/releases/latest`（支持 `CLOUDMUSIC_UPDATE_URL` 仅用于隔离测试），比较语义版本，返回更新说明与受信任的 GitHub Release 链接；`update:openRelease` 仅允许 `github.com/favorite-s/cloudmusic-pc/releases`。不静默下载或安装。

## 歌词与扫光

### 歌词数据流

1. `metadata.js` 在云盘 / 本地缓存中查已有歌词；没有则从多来源检索候选（按时长接近排序）。
2. 主进程通过 IPC 把解析后的 `ParsedLyric` 送到渲染层；**偏移与换词都按歌曲 id**：云盘歌曲写账号层（chosen + `lyric-offsets.json`，并复用收藏名单同步）；设备歌曲（下载 / 本机扫描 / 在线试听）写设备级 `local-lyrics.json`，设备层 canonical；仅当前账号云盘库仍含该 id 时镜像账号 chosen / 偏移并参与共享同步。旧全局 `settings.lyricOffsetMs` 只一次性迁移给启动时当前播放歌曲后清零。下载完成自动抓取并写设备歌词；扫描本地音乐时导入同名 `.lrc`。
3. `App.tsx` 用 `activeLyric(parsed, positionMs + offset, durationMs)` 计算当前句、下一句、0–1 的行内进度；`offset` 是当前歌曲自己的值（切歌读取 / 调整仅写当前歌，±0.5s 步进、±30000ms clamp）。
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
- 同一文件包含 `favorites`、`favoriteRemoved`（取消收藏墓碑）、`deleted`（删除墓碑）、`lyrics[] {id,text,updatedAt}` / `lyricOffsets[] {id,offset,updatedAt}`、`revision` 等；歌词 / 偏移无删除墓碑（无记录=无 / 0）。
- 同步流程：拉最新 → 合并 → 计算差异 → 上传新文件 → 校验 → 清理旧文件；上传前先落本机并标 dirty；本机修改用 revision 防止同步中途覆盖。
- 账号隔离：`ownerKey` 取 `encryptAccount` 的哈希前 16 位；换账号时旧账号收藏不会被上传到新账号。
- 云盘曲库也跟账号：`accounts/<ownerKey>/library.json` 保存各账号快照；旧全局 `library.json` 首次读取时复制给当前账号；退出清空当前内存曲库但保留账号快照。设备级下载、本地音乐与设备歌词不在此目录，切换账号不清除。
- 同步是 **v2 merge-first**：先下载最新名单再按事件时间逐项合并（收藏 `addedAt` 对 `favoriteRemoved.removedAt`，较新者胜、相同时间删除优先；`deleted` 按 `deletedAt` / `restoredAt`）；歌词 / 偏移逐 id 按 `updatedAt` 较新者胜、时间相同本机优先，内容不同则补传。上传前重新核对云端是否出现更新名单并重新读最新共享文件、再次合并歌词/偏移；回写云端较新歌词/偏移到账号层后广播重读当前播放。两端同时修改同一首歌词仍可能出现并发窗口，建议错开。

## 数据与安全边界

```text
D:\CloudMusicData\                 Chromium profile / 登录态
D:\CloudMusicData\data\
  library.json                     当前账号云盘曲库的镜像（旧版迁移 / 兼容）
  favorites.json / favorites-sync.json / favorites-backup-logout-*.json
  playback.json                    上次歌曲、断点、音量、模式、播放队列 queueIds
  settings.json                    设置
  accounts\<ownerKey>\
    library.json                  账号级云盘曲库快照
    cover\  meta\                 账号隔离的封面 / 歌词缓存
    chosen_lyrics.json            用户选择 / 修改过的歌词
    lyric-offsets.json            账号级按歌曲歌词偏移（±30000ms，无记录=0）
  downloads-index.json             手动下载登记（设备级）
  download\                        手动下载文件（设备级）
  cache\ / audio\                  自动缓存（不跟账号）
  local-music.json                 设置里扫描的本机音乐索引（设备级）
  local-lyrics.json                下载 / 本机音乐歌词与偏移（设备级）
  online-sources.json              在线音乐源配置（用户自填，含可选 Token；默认空）
  online-preview\                  在线试听临时音频 / 封面（可清理）
  account-context.json             当前账号指针
  logs\diag.log                    主日志
```

- Cookie、账号数据、缓存、日志都在本地，不上传任何遥测。
- 只有用户主动点“检查更新”时才会访问 GitHub 公开 Release 接口；不包含账号、曲库或收听数据。更新包不会自动下载 / 安装。
- LX 音源脚本及其网络请求走 Electron 默认会话（遵循 Windows 系统代理）；只加载用户自行添加的 LX 脚本，默认无任何 LX 源。脚本在受限 vm 上下文执行，但不是强安全沙箱，文档提示只添加可信来源。
- 安装包 `files` 只含 `dist/**`、`electron/**`、`shared/**`、`package.json`；不包含 `.test-data`、测试曲库、登录态或用户文件。
- 需要隔离运行 / 测试时可用 `CLOUDMUSIC_USER_DATA`、`CLOUDMUSIC_DATA_DIR`；`CLOUDMUSIC_DISABLE_FAVORITES_SYNC=1` 可关闭云同步。

## 测试

- 核心逻辑用 `node:test` 跑纯 Node 单元测试：`npm run test:unit`（14 个文件，121 项）；其中 `author-mark.test.mjs` 校验作者署名完整性，`v1.1-features.test.mjs` 覆盖播放队列、快捷键、启动、更新检查、已下载展示、名字整理失败重试、我喜欢的跨端排序、账号级曲库、本地音乐扫描与设备歌词；`online-search.test.mjs` / `online-upload.test.mjs` 覆盖在线源协议、上传链路与配置；`lyric-sync.test.mjs` 覆盖按歌曲偏移 A/B、共享歌词/偏移合并与稳定同步。
- 发布前在隔离数据目录上跑过 Electron UI 探针（桌面歌词布局 / 点击穿透 / 扫光性能与匀速性 / 浅色歌词 / 启动不自动播放 / v1.1 播放队列、快捷键、启动最小化、更新提示），这些探针依赖本机测试曲库与登录 Cookie，未随仓库发布。
- 类型检查：`npm run typecheck`；渲染资源构建：`npm run build`；打包：`npm run dist`。

## 发布流程（维护者）

1. 更新 `package.json` 版本号和 `docs/CHANGELOG.md`。
2. `npm ci && npm run typecheck && npm run test:unit && npm run dist`。
3. 在 GitHub Releases 新建 tag `vX.Y.Z`，标题写“云盘音乐 · Windows 电脑版 vX.Y.Z”，上传 Setup / Portable 与 `SHA256SUMS.txt`。
4. Android 版发布在自己的仓库 `favorite-s/cloudmusic-android`，与 PC 版本相互独立；不要在同一个 Release 里混放 APK 与 EXE。

---

云盘音乐 · 电脑版 · 原创作者：栖叶 · 请保留作者署名，转载请注明原作者。
