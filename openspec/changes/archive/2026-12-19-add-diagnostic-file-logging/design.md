## Context

`Engine.reconcile`、`Engine.failed` 与 `windows-files.ps1` 此前把多处不同原因的异常统一折叠为 `needs_reconciliation`、`operation_needs_reconciliation` 或 `native-failure`，既不落盘也不保留抛出位置与系统错误号，导致跨平台（尤其 Windows）偶发问题难以复现和定位。

## Goals / Non-Goals

- Goals:
  - 在状态目录 `logs/runtime.log` 持久记录结构化诊断事件与错误细节，同时对 `watch` 和全屏界面生效。
  - 每次失败都能明确区分：发生阶段（启动核对、扫描、预先转存、串行步骤、交付）、任务与操作状态、错误类型、静态抛出点标签、HTTP 状态码 / PikPak 整数错误码、或 Windows 文件桥操作与 Win32 错误号。
  - 提供不占锁的只读 `logs [--path | --lines <1-1000>]` 命令，便于用户在运行中直接复制日志。
  - 通过结构化白名单从机制上防止秘密与隐私泄露。
- Non-Goals:
  - 不记录每秒多次的下载进度刷新（`progress`）。
  - 不改变 `publicError()`、`status` JSON 输出字段和文件状态机语义。

## Decisions

### 决策 1：日志文件位置、格式与轮转策略

- 路径固定为 `<stateRoot>/logs/runtime.log`（遵循 `PIKPAK_DOWNLOADER_STATE_DIR` 覆盖，沿用既有 `PikpakDownloader` 目录名）。
- 单行 UTF-8 格式：`ISO8601 [LEVEL] <event> key=value ...`，便于终端直接阅读与文本搜索。
- 单文件上限 2 MiB；写入前检查大小，超限时原子覆盖重命名为 `logs/runtime.1.log` 再继续写入，总占用控制在 4 MiB 左右。
- 写入前用 `lstat` 确认目标不是符号链接，目录权限 `0o700`、文件权限 `0o600`。采用同步短追加并在内部吞掉所有 I/O 异常，保证强制退出前已记录关键失败且日志故障绝不中断下载。

### 决策 2：严格白名单脱敏与 `describeErrorForLog`

- 日志字段键名仅允许 `/^[a-zA-Z][a-zA-Z0-9_]{0,31}$/`，字符串值仅允许 `/^[A-Za-z0-9_.:+-]{1,96}$/`（禁止空格、斜杠、`://`、`?`、`&`、`=` 等可能携带 URL、路径、查询串、提取码或凭据的字符）；不合规的字符串统一记为 `[redacted]`。
- `describeErrorForLog(error)` 仅提取受控字段：
  - `AppError`：`errorType=AppError`、`errorCode`、`errorDetail`（由构造器按 `/^[a-z0-9_.:-]{1,64}$/` 校验）。
  - `ProviderError`：`errorType=ProviderError`、`providerStage`、`providerReason`、`httpStatus`、`providerErrorCode`（仅非负安全整数）。
  - `DownloadError`：`errorType=DownloadError`、`errorCode`。
  - `ShareScanError`：`errorType=ShareScanError`、`errorCode`、`providerReason=error.reason`。
  - 底层/文件桥错误：仅提取已知静态错误码（如 `ENOSPC`/`EBUSY`/`EACCES`/`ENOENT`/`SQLITE_*`/`unsafe-path`/`native-failure`/`native-session-closed` 等白名单）与通过校验的 `detail` 属性，绝不直接写入任意 `Error.message` 或堆栈。

### 决策 3：Windows 文件桥静态诊断细节

- `windows-files.ps1` 在内部异常字符串中以 `code|detail` 传递受控诊断标记（如 `EBUSY|publish.rename.win32_32`、`unsafe-path|open.reparse`、`native-failure|root.non_volume_path`），外层 `catch` 拆分并拼上已校验的 `action` 名称，再按正则过滤后以 JSON 字段 `detail` 返回。
- `ProcessBridge.exchange` 校验 `detail` 并挂到抛出的 `Error` 对象上，保持原有 `error.message` 与 `error.code` 不变；桥接超时、EOF 或初始化失败时也附带静态 `bridge.*` 细节。

### 决策 4：挂载点与只读 `logs` 命令

- 在 `watch.ts` 的 `prepareRuntime()` 中默认创建文件日志器并传入 `Engine`，同时订阅 `RuntimeSession` 事件；由于 `watch` 和全屏界面（`tui/run.tsx`）都经 `prepareRuntime()` 启动，两种入口自动一致。
- `cli.ts` 新增 `logs` 分支，位于取锁之前（与 `status` 一致为只读命令）。支持：
  - `logs`：输出日志路径与最近 100 行（若当前文件不足且存在 `runtime.1.log`，自动补齐前一份尾部）。
  - `logs --path`：仅输出 `runtime.log` 绝对路径。
  - `logs --lines <1-1000>`：输出日志路径与最近 N 行，非法参数报 `invalid_input`。

## Risks / Trade-offs

- **同步写磁盘开销**：由于跳过高频 `progress` 事件，仅在生命周期转换与错误路径写入，单次写入约几十到两百字节，对吞吐无明显影响，换取崩溃/强退不丢最后一条故障记录。
- **不包含文件名与路径**：排查时需通过日志里的 `file=f_...` / `share=s_...` 与 `status` 或界面对应，但这彻底避免了在用户分享日志时意外泄露隐私文件名或目录结构。
