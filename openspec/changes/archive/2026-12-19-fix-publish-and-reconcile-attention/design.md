## Context

当前多类真实下载场景会误落入 `needs_attention`（原因码 `needs_reconciliation` / `operation_needs_reconciliation`），且落入后即使重启或按 `r`/`R` 也无法脱困：

- **Windows 文件占用**：下载完成后刚关闭临时文件，Windows Defender / 资源管理器缩略图器常在毫秒级打开扫描。`windows-files.ps1` 原先用 `ShareAccess=3`（缺 `FILE_SHARE_DELETE`）且 `Publish` 用 `0x0013019F`（含写权限）打开，冲突后直接返回 `native-failure`，在 `publishing` 状态下被 `Engine.failed` 记为 `needs_reconciliation`。
- **非 NTFS 改名变更文件索引**：exFAT/FAT32 下 `GetFileInformationByHandle` 的 `nFileIndex` 在写入或改名后可能变化。`reconcilePublication` 在索引不等时直接抛 `needs_reconciliation`，不检查临时文件是否已移走与内容摘要是否一致。
- **启动核对状态死锁**：`Engine.reconcile` 直接对 `needs_attention` 文件调用 `reconcilePublication` / `publishVerified`，但 `Store.completePublication` 与 `Store.planPublication` 均只接受 `publishing`/`reconciling`（或 `verifying`）；`restore` 核对成功后也未清掉 `needs_attention`；已删云端副本在核对时返回 `404 file_not_found` 会永久停留。
- **转存明确拒绝与下载中副本缺失**：`POST /drive/v1/share/restore` 在 `beforeSend` 之后若收到 429/401/403/400，服务端明确拒绝且未建任务，但 `Restore.ensure` 仍置操作为 `attention` 并抛 `needs_reconciliation`；下载期间 `UrlLease` 刷新元数据若遇到 `404 file_not_found`，`Engine.failed` 也直接记 `needs_reconciliation`。

## Goals / Non-Goals

**Goals:**
- Windows 文件打开和发布改名兼容杀毒/资源管理器短暂占用，超出有界等待时以 `EBUSY` 走临时重试而非永久待核对。
- 同卷不覆盖改名后文件索引变化时，仅在临时文件已不存在且完整重算 GCID 与 SHA-256 全部一致的前提下更新身份并完成交付。
- 重启核对能够真正恢复此前标为 `needs_attention` 的发布和转存任务，并处理已确认完成的转存副本后来被删除的情况。
- 区分转存明确 4xx/认证拒绝与真正的响应丢失；下载中副本明确缺失走有界重存；消除 `reconciling` 遇临时错误和并发建目录引起的状态错误。

**Non-Goals:**
- 不放宽响应丢失、5xx 超时或模糊 404 的防重复提交原则。
- 不改变既有同名用户文件在临时文件仍在时不能被误认为发布完成的安全约束。

## Decisions

### 1. Windows 文件桥最小权限、共享删除与有界重试

- `windows-files.ps1` 的 `Open` 与 `Root` 统一使用 `ShareAccess = 7`（`FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE`）；常规读写打开去掉冗余 `DELETE` 权限（`0x0012019F`）。
- 新增 `OpenHandle` 供 `Publish` 与 `Remove` 使用最小权限 `0x00110080`（`DELETE | SYNCHRONIZE | FILE_READ_ATTRIBUTES`），不构造 `FileStream`、不请求读写权限，避免与只读扫描进程冲突。
- 对非创建打开与改名调用，在统一截止时间（总计最多 3.5 秒，远低于桥接 15 秒超时）内对 `ERROR_SHARING_VIOLATION`（32）、`ERROR_LOCK_VIOLATION`（33）及改名时的短暂 `ERROR_ACCESS_DENIED`（5）做指数退避重试。
- `Failure` 将 32/33 映射为 `EBUSY`，经 `ProcessBridge` 透传给 `Engine.failed` 走 `local_file_busy` 临时重试。

### 2. 同卷文件身份更新与发布核对安全边界

- `download()` 在校验通过、关闭同一已打开句柄之前，若该句柄的 `info()` 显示同卷且大小一致但文件索引变化（如 exFAT 首次分配簇），通过 `Store.rebindDeliveryIdentity` 更新该未完成交付记录的 `file_identity`。外部替换无法改变已打开句柄背后的文件，安全边界不变。
- `reconcilePublication` 在同卷同大小但索引不同时，先检查临时文件（`plan.tempName`）是否已不存在（`ENOENT`）：
  - 若临时文件仍在，仍立即抛出 `AppError("needs_reconciliation")`，保持“同摘要的既有用户文件不能证明发布完成”。
  - 若临时文件已不存在，强制整文件读回并校验 `hash.sha256 === delivery.sha256 && hash.gcid === file.gcid`，全通过后更新交付身份并完成发布。

### 3. 启动核对、转存拒绝与状态机收敛

- `model.ts` 允许 `saving -> ready`（仅在转存意图已确认被明确拒绝或副本缺失重置时）与 `reconciling -> ready`（核对确认无待决操作或转存恢复后）。
- `Engine.reconcile`：
  - 发布操作且文件为 `needs_attention` 时，先迁至 `reconciling` 再核对/发布。
  - 转存操作确认 `not_submitted`、成功返回副本或确认远端副本已缺失时，若文件仍为 `needs_attention` 且未取消，通过 `Store.recoverAttention` 迁回 `ready` 并清空 `last_error`。
- `Restore.ensure`：
  - `POST /drive/v1/share/restore` 抛出认证类 `AppError` 或明确 4xx `ProviderError`（排除 408 请求超时）时，确认操作为 `rejected` 并把 `saving` 迁回 `ready`，再原样抛出给引擎处理（429 限流、401/403 暂停认证等）。网络错误、408 与 5xx 仍保留 `attention` 意图并抛 `needs_reconciliation`。
  - 轮询到 `PHASE_TYPE_COMPLETE` 后查询目标元数据若遇到 `definitelyMissing`（`404 file_not_found`），确认该操作为 `copy_missing` 并抛 `RestoreCopyMissingError`，由引擎按有界重试重置为 `ready`。
- `Engine.failed`：
  - `code === "EBUSY"` 时按 `local_file_busy` 走 `transientFailure`（即使当前处于 `publishing`）。
  - `definitelyMissing(error)` 且当前不在 `publishing` 时，若该文件有保留副本，标记副本 `deleted` 并调用 `resaveMissing`。
- `Store.transientFailure`：接受 `reconciling` 状态（保留为 `reconciling` 并写 `retry_at` 与 `last_error`，耗尽后转 `failed`），不再抛 `invalid_transition`。
- `Engine` 用串行队列保护 `FileWorkspace.open` + `prepare` 的目录创建阶段，消除 `presave` 同名跳过与 `step` 并发建目录的数据库主键冲突。

## Risks / Trade-offs

- [改名时对 `ERROR_ACCESS_DENIED` 重试最多 3.5 秒] → 真实权限不足时只多等 3.5 秒再按原路径报 `EACCES`，不影响正常路径且远低于 15 秒桥接超时。
- [exFAT 改名后索引变化需整文件读回校验] → 仅在索引确实变化且临时文件已移走时触发；NTFS/APFS/ext4 走原快速路径零额外读取。
- [明确 4xx 拒绝不再标为待核对] → 408 超时、网络断线、5xx 及非 JSON 响应仍保留 `attention` 意图，不引入重复转存风险。
