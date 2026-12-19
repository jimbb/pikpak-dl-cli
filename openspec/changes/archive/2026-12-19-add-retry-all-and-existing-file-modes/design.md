## Context

主面板按键提示已有 `p/P` 与 `x/X` 的成对写法，但重试只有选中项（`r`）。`Store.retry` 已支持单个文件/分享的重试、清除重试次数和保留未知外部操作；`Store.retryAll` 在同一事务中复用相同规则，跳过已完成、已取消和已暂停项，并额外重新排队扫描失败的分享。

本地同名文件当前由 `FileWorkspace.prepare` 选择不冲突名称，`publish` 不覆盖已有文件，因此会保留两份。要在下载前比较，`Engine.skipExisting` 在 `ready` 状态且没有未确认操作/既有交付计划时打开工作区并调用 `prepare` 得到自然目标路径，通过句柄只读打开已有文件比较；跳过时 `Store.completeExisting` 记录实际文件身份和验证方式，并把文件标为完成。`skip-size` 只比较大小，验证方式记为 `size`，因此结构版本 8 放宽交付触发器允许 `verification='size'` 时没有本地 SHA-256；`skip-checksum` 计算 GCID 与 SHA-256 并要求与分享版本一致。

## Goals / Non-Goals

**Goals:**
- 一个按键即可重试所有可重试任务，并给出受影响数量；不复活已取消或已暂停任务。
- 已有同名文件可按大小或 GCID 校验值比较后跳过，且绝不覆盖已有文件；不一致时保持当前保留两份行为。
- 模式可在设置页与 CLI 保存，文件行显示已存在跳过状态。

**Non-Goals:**
- 不提供覆盖已有文件的模式。
- 不在跨任务目录丢失后自动扫描任意磁盘目录查找同名文件（只看本分享任务目录的自然目标路径）。
- 不改变已完成版本在任务库内已经直接跳过的行为。

## Decisions

### 1. 全部重试

- `Store.retryAll(accountId)` 单事务执行：扫描失败的分享（未取消、未暂停且请求版本已尝试）递增请求版本并转 `pending`；所有未完成、未取消、未暂停文件的 `failed`、`needs_attention`、`retry_wait`、`waiting_space` 回到 `ready`（有未确认外部操作时为 `reconciling`），清零重试次数、到期时间与错误，并清除顺序下载模式标记；跳过已完成、已取消、已暂停项。返回受影响的任务数。
- `SessionCommand` 新增 `retryAll`，保存后发出 `command` 事件（`reason=retryAll`、`count`）；事件区显示受影响任务数或“没有可重试的任务”。TUI 主面板按 `R` 触发并显示 `r/R 重试/全部`。

### 2. 已有同名文件模式

- 配置键 `existing_files` 取 `rename`（默认）、`skip-size`、`skip-checksum`；`src/download/existing-files.ts` 负责校验与读写，CLI `config --existing` 与设置页（第 6 项）共用。
- `Engine.skipExisting(file, signal)` 在 `ready`、无未确认操作且无既有交付计划时打开工作区并 `prepare` 得到自然目标路径，读取该文件元数据：
  - 模式 `rename` 立即返回，不做检查。
  - 大小不一致：返回，按默认流程保留两份。
  - `skip-size`：大小一致即调用 `completeExisting`（`verification='size'`、`sha256=null`）。
  - `skip-checksum`：用 `hashFile` 计算 GCID 与 SHA-256；GCID 与预期不一致则返回按默认流程保留两份，否则调用 `completeExisting`（`verification='gcid+sha256'`）。
  - 第 1 步在 `presaveOnce`（`prepareSave` 后、来源核对与空间计划前）与 `stepOnce`（转到 `ready` 后）调用，跳过时不会转存或下载。
- `Store.completeExisting` 将交付记录改为指向目标文件、写入身份与验证方式、`completed_at` 并把文件设为 `completed`，`last_error='existing_skipped'`；`fileLook` 显示“已存在，跳过”，事件区发出 `existing_skipped`。
- 结构版本 8 的交付触发器允许 `verification='size'` 时 `sha256` 为空，其余完成路径仍要求本地 SHA-256。

### 3. 界面与按键宽度

- 设置页新增“同名文件”项，循环切换三种模式；事件区显示保存后的模式名称。
- `Keys` 在内容宽度超过可用列宽时把项间间隔从两格改为单格，保证 100 列宽下所有语言完整显示。

## Risks / Trade-offs

- [跳过文件把已有文件记为本任务的交付] → 仅当自然目标路径已有同名文件且在显式选择的模式与比较条件一致时才发生；记录实际文件身份与验证方式，不覆盖也不删除已有文件。
- [`skip-size` 不读取内容可能跳过不同内容的文件] → 这是用户显式选择的快速模式；默认模式与 `skip-checksum` 均不会误跳过不同内容。
- [全部重试会立即重试等待空间或稍后重试文件] → 用户显式请求；真实的空间/网络限制仍会重新进入等待状态。
