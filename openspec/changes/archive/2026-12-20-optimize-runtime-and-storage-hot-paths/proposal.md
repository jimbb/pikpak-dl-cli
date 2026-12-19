## Why

全库性能审计发现除大列表快照之外，仍有六处直接影响 Windows 实机吞吐与交互流畅度的热点路径：

1. **凭据读取频繁拉起 PowerShell**：`SessionManager.obtain` 每次调用 `access()` 都读取三次受保护凭据，而 `WindowsSecrets` 每次读取都会启动全新的 `powershell.exe` 并编译 C#；加上 `Restore` 反复读取同一不可变 `share.*` 引用，单个文件转存与下载即可拉起数十次 PowerShell 进程。
2. **任务库缺少热点索引与批量汇总**：`copy_references(file_id)`、`operations(file_id, kind, status)`、`copies(operation_id)`、`scan_files(file_id)` 与 `files(account_id, share_id, state)` 缺少索引，导致按 `x`/`X` 计算释放目标、`nextPresave`、`copyForFile`、`candidates` 和 `forgetFile` 在大列表下退化为全表扫描；`shareViews` 还逐个分享执行 `summary()` 查询。
3. **断点续传重复校验前缀与高频落盘**：`Engine.step` 的本地空间预检先整段读回校验一次已下载前缀，紧接着 `download()` 又从 0 重新读回校验一遍；顺序下载每 1 MiB 就做一次 `fsync` + SQLite `FULL` 提交；`prefix()` 与 `readInto()` 仍按 512 KiB 小块读盘。
4. **界面旋转图标触发整屏重绘**：`useSpinner` 位于 `MainPanel` 顶层，每 120 ms 重绘整棵面板并让 `Header` 里的 `delivering()` 扁平化扫描全部文件。
5. **已完成文件存在性每 10 秒全量 `stat`**：`LiveController.refreshPresence` 与 10 秒本地空间检查绑定，上千个已完成文件会持续占用磁盘 I/O。
6. **启动核对期间排队命令长时间等待**：`Engine.reconcile` 连续处理大量待核对发布时，队列中的暂停/取消等交互命令要等到全部核对结束才能被消费。

## What Changes

- **内存会话令牌与不可变分享资料缓存**：`SessionManager` 在令牌未过期且未强制刷新时直接复用内存缓存（登出、保存、阻塞或刷新时失效）；前台运行时以轻量内存读缓存包装不可变的 `share.<uuid>` 凭据引用，大幅消除重复系统凭据调用。
- **SQLite 结构 v9 索引与批量分享汇总**：新增向后兼容的结构版本 9 迁移，为热点外键与查询条件补齐索引，并把 `shareViews` 改为单次 `GROUP BY share_id` 汇总。
- **下载续传去重、2 MiB 直接读回与合理检查点间隔**：空间足够容纳整文件时 `Engine.step` 跳过预检前缀哈希，交由 `download()` 单次核对；`prefix()` 与 `readInto()` 对直接文件描述符采用 2 MiB 块读；顺序路径周期落盘间隔调整为 4 MiB（中断与段尾仍立即保存）。
- **界面叶子旋转图标与低干扰存在性检查**：将 120 ms 旋转帧订阅下沉至叶子组件 `<SpinnerIcon>`，消除 `MainPanel`/`Header` 整屏周期重绘；`delivering()` 去掉 `.flat()` 中间数组；将 `refreshPresence` 周期独立为默认 60 秒（完成事件仍立即刷新）。
- **核对项间消费会话命令**：`Engine.reconcile` 支持在每个核对项前调用会话 `drain()`，使交互命令在多文件核对期间及时生效。

## Capabilities

### New Capabilities
- 无

### Modified Capabilities
- `account-session`: 明确会话内复用未过期访问令牌与不可变分享访问资料的内存缓存策略。
- `transfer-queue`: 补充任务库热点索引、批量分享汇总与启动核对项间命令消费。
- `share-downloads`: 明确续传空间充足时避免重复前缀哈希、2 MiB 直接读回与 4 MiB 顺序检查点间隔。
- `terminal-ui`: 明确旋转图标叶子隔离渲染与已完成文件存在性独立巡检周期。

## Impact

- `src/auth/session.ts`、`src/auth/secrets.ts`、`src/runtime/watch.ts`
- `src/state/schema.ts`、`src/state/store.ts`
- `src/download/transfer.ts`、`src/download/segmented.ts`、`src/runtime/engine.ts`、`src/runtime/session.ts`
- `src/tui/parts.tsx`、`src/tui/main-panel.tsx`、`src/tui/live.ts`
- `tests/session.test.ts`、`tests/state.test.ts`、`tests/tui-live.test.ts`、`tests/engine.test.ts`、`tests/transfer.test.ts`

## Out of Scope

- 不修改凭据持久化格式，也不在进程退出后落盘任何明文秘密。
- 不降低崩溃一致性或校验强度：仍保留单次完整前缀校验、分块读回核对与 SQLite `synchronous=FULL`。
