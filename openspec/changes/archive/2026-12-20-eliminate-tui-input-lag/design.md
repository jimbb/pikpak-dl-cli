## Context

在 Windows 上面对数百至数千文件的大列表并开启多文件/多连接下载时，主线程同时承受 Ink 全屏渲染、React 整页协调、SQLite 周期重载、2,000 文件全量 `stat` 与 8 MiB 同步哈希，导致按键输入响应迟缓且连按方向键被吞掉。本变更在不改动持久化安全保证（WAL + `synchronous=FULL`）与现有功能交互的前提下，逐一消除各层阻塞源。

## Goals / Non-Goals

- **Goals**:
  - 消除连按方向键/翻页键在单次读取块内被旧闭包合并吞键的问题。
  - 在 Windows 终端实际启用 Ink 的 `incrementalRendering`，避免每帧全屏清屏与整屏重写。
  - 将单帧 React + Yoga + 列表渲染耗时大幅压低，方向键移动仅重渲染发生选中变化的两行。
  - 消除下载期间 500 ms 一次的无意义整库 `readDb()` + `buildRows()` 重建，以及单文件完成触发的全量 `stat` 巡检。
  - 消除 8 MiB 分块并入与文件读回校验造成的数十至数百毫秒同步事件循环停顿。
  - 在用户连续按键期间短暂让出后台动画与纯进度刷屏，保证交互输入优先。
- **Non-Goals**:
  - 不重写或修补 `node_modules/ink`，不引入 Worker 线程或新依赖。
  - 不降低 SQLite 持久性设置（保留 `synchronous=FULL`）。
  - 不改变现有 60 列最小窗口、100 列三语按键提示及 `NO_COLOR`/选中调色板契约。

## Decisions

### 决策 1：按 512 KiB 分片并在片间让出事件循环进行大块哈希

- `src/download/gcid.ts` 新增 `yieldEventLoop()`（基于 `setImmediate`）与 `updateHashYielding(target, data)`，当输入超过 512 KiB 时切分为 512 KiB 子切片并在片间让出事件循环（单次同步哈希约 2–4 ms）。
- `segmented.ts:saveOnce()` 在 `readInto` 读回每个 2 MiB 块时边读边更新 `chunkSha` 并保存块引用，不再执行 `Buffer.concat` 复制整块 8 MiB；确认分块 SHA-256 一致后，再逐块分片喂入顺序 `hasher` 并在全部喂完后立即 `plan.advance(head)`，确保即使同时中断也不会使 `hasher` 与 `plan.prefix` 失步。
- `reconcileSegments`、`publish.ts:hashFile` 与 `transfer.ts:prefix` 同步采用 `updateHashYielding`，消除恢复校验与顺序校验对主线程的长阻塞。

### 决策 2：区分影响界面视图的写入与内部高频写入

- `Store` 保留 `this.run` 递增 `this.writes`，新增 `this.silentRun` 执行写入但不递增 `this.writes`（外部进程写入仍由 `PRAGMA data_version` 感知）。
- 仅在明确不影响界面实时展示的内部写入上使用 `silentRun`：
  1. `checkpoint()`：仅当 `file.state === "downloading" && bytes > 0n` 时静默（界面正由实时 `progress` 事件驱动；状态迁移、暂停、失败、完成或归零重置均走 `this.run` 并立即刷新持久化断点）。
  2. `updateOperation()`：仅当只修改 `payload`（如转存轮询计数 `polls`），未改 `status`/`taskId`/`resultId` 时静默。
  3. 扫描游标表（`queueDirectory`、`startDirectory`、`observePage`、`finishDirectory`）：列表只关心 `shares`、`files` 与 `scans` 状态。

### 决策 3：输入活跃优先与增量完成巡检

- 新增 `src/tui/input-activity.ts` 记录最近一次用户输入时间戳（默认冷却 180 ms，`TuiApp` 卸载时重置，避免测试间残留）。
- `SpinnerGlyph` 帧间隔从 120 ms 调整为 200 ms（仍满足 300 ms 动画切换验证），并在输入活跃窗口内跳过本帧通知。
- `LiveController` 默认进度节流改为 250 ms（对齐 `Engine` 的 250 ms 进度发送节拍；显式传入 `flushMs` 时严格按传入值执行；存在任务库变更时上限 100 ms；用户命令与停止仍立即刷出）。在默认节流模式下若遇纯进度刷出且输入正活跃，延迟至冷却结束后再刷出。
- 收到带 `id` 的 `completed` 事件时，仅对该文件执行单文件 `refreshFilePresence(id)`，不再对全部已完成文件执行全量 `stat` 巡检；定时 60 秒全量巡检保持不变。

### 决策 4：扁平化 `RowLine`、细粒度记忆化与 O(active) 衍生计算

- `format.ts` 提供 `padEndWidth(text, width)` 按 `displayWidth` 右补空格，兼顾双宽符号（如 `⌛`）与 CJK 文件名。
- `RowLine` 改为 `React.memo`，文件行由 7 层 `<Box>` 扁平化为 1 层 `<Box>` + 1 层 `<Text wrap="truncate-end">`，分享行扁平化为 1 层 `<Box>` + 1 层 `<Text wrap="truncate-end">`，同时保留每段 `theme.paint(tone, selected)` 与 `NO_COLOR` 反色高亮语义。
- `MainPanel` 向 `RowLine` 仅传递单行所需的 `progress`（文件行）或原始值 `shareExtraBytes` / `shareRate`（分享行），不传入整份 `snapshot`，保持向后兼容可选 `snapshot` 参数供单元测试直接挂载 `RowLine`。
- `parts.tsx:delivering()` 使用 `WeakMap<TuiSnapshot["files"], string[]>` 缓存正在交付的文件 ID，每次进度 tick 仅遍历活跃项；`TuiApp` 按排序后的活跃 `progress` 键集合记忆化 `followTargetKey`，避免每次字节变动全表扫描。

### 决策 5：防丢键导航与 Windows 行级增量输出

- `TuiApp` 用 `selectedRef` 同步记录最新选中的行索引，连按 `↑`/`↓`/`PgUp`/`PgDn` 时基于 `selectedRef.current` 连续推进并更新 `selectedRef.current`，单次读取块内的多条方向键合并为一次 React 渲染且一步到位不丢键。
- `main-panel.tsx` 导出 `viewportSize(size, platform)`：在 `win32` 且视口高度大于 `MIN_ROWS` 时将高度减 1，使输出高度严格小于终端行数，避免触发 Ink 在 Windows 下的每帧全屏清屏兜底（`shouldClearTerminalForFrame`），从而真正启用 `incrementalRendering`。测试显式传入 `size` 时不受影响。
- `run.tsx` 将 `maxFps` 从 30 调至 60，缩短快速连续按键时的最大渲染节流等待。

## Risks / Trade-offs

- **Windows 备用屏幕底部多出 1 行空白**：为绕过 Windows ConPTY 写满底行末格导致的卷屏并启用行级增量渲染，这是极小且视觉整洁的代价；当窗口缩到 15 行最小高度时不减行以保留完整内容。
- **下载中未暂停时 `DetailPage` 断点显示**：文件正在下载期间 `checkpoint` 写入不再触发每 500 ms 整库重载，详情页的断点值会在下一次状态变化或暂停时更新（主面板已实时显示进度条与已下载字节）。
- **分片哈希 `setImmediate` 微开销**：每 512 KiB 让出一次增加约 <1% CPU 开销，换取事件循环最大单次阻塞从 60–480 ms 降至 <4 ms。
