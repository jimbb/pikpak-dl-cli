## Why

下载并发布文件时，多处明确可判定或可恢复的故障仍会被统一归类为 `needs_attention`（“云端或本地操作结果未知，需要核对”），且一旦落入该状态就无法通过重启自动核对或显式重试恢复：

1. Windows 本地文件桥打开和改名发布临时文件时未带 `FILE_SHARE_DELETE`，且发布改名请求了不必要的写入权限、对 `ERROR_SHARING_VIOLATION` / `ERROR_LOCK_VIOLATION` 零重试；杀毒软件或资源管理器短暂占用刚落盘的文件即导致发布报错，随后被误标为结果未知。
2. exFAT / FAT32 等文件系统在写入或改名时会变更文件索引（`nFileIndex`）；即使不覆盖改名已成功且临时文件已移走，发布核对仍只凭旧索引拒绝并陷入待核对。
3. 启动核对（`Engine.reconcile`）遇到 `needs_attention` 状态的文件时：`completePublication` 与 `planPublication` 拒绝该状态，导致重启核对必然失败；转存核对成功后也未把文件迁回可执行状态；若云端副本已被删除（`404 file_not_found`），核对永远卡在待核对。
4. 转存请求发出后若服务端明确返回 4xx 拒绝（如 429 限流、401/403 认证失败、400 拒绝），`Restore.ensure` 仍将其标为待核对操作，吞掉原本的限流或认证暂停；下载进行中云端副本返回 `404 file_not_found` 时同样误标待核对而非走有界重新转存。
5. `reconciling` 状态遇到临时错误时 `Store.transientFailure` 抛出状态非法；预先转存的同名跳过与串行步骤并发准备同一分享的工作区目录时存在竞争。

## What Changes

- **Windows 文件桥兼容短暂占用**：打开句柄统一带上 `FILE_SHARE_DELETE`，发布与删除只请求最小权限（`DELETE | SYNCHRONIZE | FILE_READ_ATTRIBUTES`），在有界时间窗内重试共享冲突/锁冲突，超时后返回 `EBUSY` 供引擎按临时占用重试（新增 `local_file_busy` 三语文案）。
- **兼容改名后索引变化的文件系统**：在仍持有同一已校验句柄时同步写入后的文件身份；发布核对若目标文件同卷同大小、临时文件已不存在且完整重算的 GCID 与 SHA-256 均匹配，允许更新记录身份并完成发布（临时文件仍在时仍拒绝，不接管同名已有文件）。
- **完善启动核对与转存/下载恢复**：
  - `Engine.reconcile` 核对 `needs_attention` 文件的发布前先迁入 `reconciling`，核对转存确认或恢复副本后迁回 `ready`；转存任务已完成但远端副本已明确缺失（`404 file_not_found`）时确认旧意图并允许有界重新转存。
  - `POST /drive/v1/share/restore` 收到明确 4xx/认证拒绝时确认意图为已拒绝并把 `saving` 恢复为 `ready`，交给既有认证/限流/错误处理；网络丢失或 5xx 仍保留待核对意图，不盲目重发。
  - 下载进行中副本明确缺失（`404 file_not_found`）走有界重新转存；`reconciling` 遇临时错误保留核对状态并退避重试；无待核对操作时允许安全转回 `ready`。
  - 串行化工作区目录准备，消除预先转存同名跳过与串行步骤并发建目录竞争。

## Capabilities

### New Capabilities
- 无

### Modified Capabilities
- `share-downloads`: 明确发布核对对短暂文件占用与改名后索引变化的处理，以及下载中副本明确缺失与明确 4xx 拒绝的恢复边界。
- `transfer-queue`: 明确重启核对从 `needs_attention` 恢复发布与转存状态、云端已删副本恢复，以及 `reconciling` 遇临时错误时的退避重试行为。

## Impact

- `src/platform/windows-files.ps1`、`src/platform/process-bridge.ts`
- `src/download/transfer.ts`、`src/download/publish.ts`
- `src/pikpak/restore.ts`、`src/runtime/engine.ts`
- `src/state/model.ts`、`src/state/store.ts`
- `src/i18n/messages/zh-CN.ts`、`src/i18n/messages/en.ts`、`src/i18n/messages/ja.ts`
- 对应单元与集成测试

## Out of Scope

- 不改变响应丢失或模糊 404 的安全边界（仍进入待核对，不盲目重复转存）。
- 不允许在临时文件仍在时仅凭摘要接管既有同名用户文件。
- 不修改任务库结构版本或外部存储目录名。
