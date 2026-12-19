## Context

在 0.13.2 解决全屏界面 `fileViews` `O(N × M)` 与节流重建之后，全库审查又定位出跨凭据、SQLite、下载 I/O、TUI 渲染与启动核对的六项高频热点。

## Goals / Non-Goals

- Goals:
  - 将 Windows 下稳态运行期间的系统凭据调用（`powershell.exe` 进程拉起）降为近零。
  - 为 `copy_references`、`operations`、`copies`、`files`、`scan_files` 补齐 SQLite 索引（schema v9），消除 `x`/`X` 释放预览与 `nextPresave` 的全表扫描。
  - 消除续传时的重复前缀整段读盘，提升顺序/分段读回块大小并降低顺序路径 `fsync` 频率。
  - 将 120 ms 旋转图标重绘限制在单字符叶子节点内，降低已完成文件 `stat` 轮询频率，并允许启动核对在项间消费排队命令。
- Non-Goals:
  - 不引入常驻凭据子进程生命周期管理复杂度，优先通过进程内内存缓存消除重复读取。
  - 不跳过任何必要的数据完整性校验。

## Decisions

### 决策 1：进程内安全缓存未过期访问令牌与不可变 `share.*` 凭据

- `SessionManager` 维护私有内存缓存 `{ accountId, accessKey, token, expiresAt }`，仅在 `recover()` 确认无 `session.pending` 且 `expiresAt > now() + 60_000` 时复用；`force = true`、`save()`、`logout()` 或 `blocked = true` 时立即更新或清空。
- 新增 `cachedShareSecrets(inner)` 包装器（在 `prepareRuntime` 中启用），仅缓存符合 `/^share\.[0-9a-f-]{36}$/` 的不可变分享访问资料（非空值），并在 `set` / `delete` 时同步更新或清除。所有缓存仅存进程内存，不落盘、不进日志。

### 决策 2：SQLite Schema v9 热点索引与单次分享汇总

- `SCHEMA_VERSION` 升级到 9，新增 `migrationFrom8` 仅包含 5 条 `CREATE INDEX IF NOT EXISTS`：
  - `copy_references(file_id)`
  - `operations(file_id, kind, status)`
  - `copies(operation_id)`
  - `files(account_id, share_id, state)`
  - `scan_files(file_id)`
- 升级沿用既有先备份后事务迁移流程；`Store.shareViews` 改为一次按 `share_id, state, cancelled` 分组查询汇总全部分享，避免 N 次独立 `summary()` 查询。

### 决策 3：下载续传去重与 I/O 调优

- `Engine.step` 先读 `free = await workspace.freeBytes()`：当 `free >= file.size + 1048576n` 时剩余空间必然够用，不再提前调用 `remainingBytes()` 读回整段前缀，交由紧随其后的 `download()` 单次核对；仅在磁盘空间紧张时调用 `remainingBytes()` 精确计算可复用前缀。
- `transfer.ts` 的 `prefix()` 与 `segmented.ts` 的 `readInto()` 对直接文件描述符采用 2 MiB 块读取（Windows 文件桥回退路径保持 512 KiB）。
- 顺序路径流中定期 `save()` 阈值由 1 MiB 提升至 4 MiB（与分段路径 `SAVE_EVERY` 一致；中断与每段结束仍立即保存）。

### 决策 4：TUI 叶子旋转器、独立存在性周期与核对项间 drain

- `parts.tsx` 提供共享 120 ms 帧源（无订阅者时自动停止定时器）与 `<SpinnerIcon>` 叶子组件；`MainPanel` 不再持有顶层 `useSpinner` 状态，120 ms 帧切换不再重绘 `Header`、列表行或事件区。
- `Header` 使用 `React.memo`，`delivering()` 改为双层循环避免 `.flat()` 分配。
- `LiveController` 新增 `presenceMs`（默认 60 秒；若显式传入 `localMs` 则沿用 `localMs` 保持测试兼容），完成事件仍立即复查。
- `Engine.reconcile(signal, beforeItem)` 在每个待核对项开始前调用 `beforeItem`，`RuntimeSession.run` 传入 `() => this.drain()`，使排队命令及时生效。

## Risks / Trade-offs

- **schema v9 自动备份**：现有 v8 任务库首次升级时会照例生成一份 `backup-v8` 快照再建索引，仅执行一次且安全可回滚。
- **顺序路径 4 MiB 落盘窗口**：强断电时顺序路径最多回退 4 MiB（正常中断仍立刻保存当前字节），换取 4 倍更少的 `fsync` 与 SQLite `FULL` 写入压力。
