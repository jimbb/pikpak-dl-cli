# Change: 消除全屏界面按键输入卡顿

## Why

在 Windows 上处理大分享列表并同时下载多个文件时，用户反馈键盘输入响应依然明显滞后。经实测与源码剖析，卡顿来自六处叠加的根因：

1. **缓冲方向键丢帧**：`TuiApp` 的导航处理直接读取渲染闭包中的 `selected`，单次 `stdin` 可读事件内到达的多条连按方向键被 React 19 合并成同一目标索引，10 次连续 `↓` 只移动 1 行。
2. **Windows 每帧全屏清屏风暴**：主面板与启动页高度等于 `size.rows` 时，`ink` 在 `win32` 上将每帧判定为全屏并强制走 `homeAndEraseDown` 全屏重绘，彻底绕过 `incrementalRendering`，把每次移动或刷新放大为整屏 ~10–12 KB 写入。
3. **主面板行组件过度嵌套与整页重渲染**：每条文件行包含 7 层 `<Box>` 且未做 `React.memo` 隔离，又传入整份 `snapshot`，40 行可视列表单次 React 协调耗时约 22 ms（占整帧一半以上）；标题栏 `delivering` 与 `followTargetKey` 在每次进度 tick 时全表扫描数千行。
4. **后台刷新与输入争抢**：120 ms 旋转帧与 100 ms 进度刷屏叠加 `maxFps: 30` 节流，在按键瞬间抢占渲染槽；文件完成时 `refreshPresence` 对全部已完成文件全量 `stat`。
5. **检查点与轮询写入触发整库重载**：`Store.checkpoint`（下载中）与 `Store.updateOperation`（仅改 `payload.polls`）及扫描游标表写入均递增 `store.version()`，导致 `LiveController` 每 500 ms 重查全库（~20 ms）并重建行模型（~17 ms）。
6. **主线程同步大块哈希阻塞**：分段下载 `saveOnce()` 每次并入 8 MiB 分块（多块连续完成时可达 64 MiB）都同步执行 `Buffer.concat` + SHA-256 + GCID 哈希，单块阻塞主线程约 60 ms（多块可达数百毫秒）；启动恢复与整文件校验同样缺少事件循环让出。

## What Changes

- **下载与校验路径让出事件循环**：在 `src/download/gcid.ts` 提供按 512 KiB 分片并在片间经 `setImmediate` 让出事件循环的异步哈希辅助；`segmented.ts`（`saveOnce` 与 `reconcileSegments`）、`publish.ts`（`hashFile`）与 `transfer.ts`（`prefix`）改用流式增量核对与分片让出，移除 `saveOnce` 的 8 MiB `Buffer.concat`，将单次事件循环停顿压至数毫秒内。
- **任务库版本与界面无关写入解耦**：`Store` 区分影响界面视图的写入与内部高频写入，下载中推进检查点（`state='downloading' && bytes > 0`）、仅改 `payload` 的操作更新与扫描游标表写入不递增 `version()`，保持 SQLite `WAL` 与 `synchronous=FULL` 语义不变。
- **界面控制器防风暴与输入优先**：`LiveController` 纯进度默认节流对齐引擎 250 ms（状态变更与命令仍快速/立即刷出），文件完成时仅增量 `stat` 刚完成的目标文件而非全量巡检；新增轻量的输入活跃窗口（`src/tui/input-activity.ts`），用户连续按键期间短暂让出后台旋转帧（200 ms）与纯进度刷屏。
- **扁平化行渲染、细粒度记忆化与 Windows 增量输出**：
  - `RowLine` 扁平化为单 `<Box>` + 单 `<Text wrap="truncate-end">`（通过终端显示宽度对齐列），并用 `React.memo` 隔离，主面板仅向每行传入该行自身的进度或原始值汇总，方向键移动仅重渲染 2 行。
  - `delivering` 经 `WeakMap` 缓存活跃文件索引，`followTargetKey` 仅在活跃进度文件集合变化时重算。
  - `TuiApp` 用同步 `selectedRef` 追踪连按导航并避免丢键；`run.tsx` 提升 `maxFps` 至 60；`StartupApp` 与 `TuiApp` 在 Windows 实际终端视口高度大于最小高度时留出 1 行底边距（`viewportSize`），启用 Ink 的行级增量输出。

## Out of Scope

- 不修改 SQLite `PRAGMA journal_mode=WAL`、`PRAGMA synchronous=FULL` 或外键约束。
- 不修改 `node_modules/ink` 源码，不引入新的第三方依赖。
- 不改变任何面向用户的按键映射、文案、颜色调色板或对外 CLI 行为。

## Impact

- Affected specs: `terminal-ui`, `share-downloads`
- Affected code: `src/download/gcid.ts`, `src/download/segmented.ts`, `src/download/publish.ts`, `src/download/transfer.ts`, `src/state/store.ts`, `src/tui/input-activity.ts`, `src/tui/format.ts`, `src/tui/parts.tsx`, `src/tui/main-panel.tsx`, `src/tui/app.tsx`, `src/tui/startup.tsx`, `src/tui/live.ts`, `src/tui/run.tsx`
