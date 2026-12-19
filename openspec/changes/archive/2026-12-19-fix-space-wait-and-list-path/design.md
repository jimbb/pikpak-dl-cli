## Context

`Restore.ensure` 轮询 `/drive/v1/tasks/{id}`；任务 `phase === "PHASE_TYPE_ERROR"` 时原先一律抛 `AppError("needs_reconciliation")`。真实接口在云盘剩余空间不足时返回 `RESTORE_START`，随后任务失败，字段为 `message: "Storage space is not enough"`、`params.error_detail: "file_space_not_enough"`；也有转存请求直接返回 HTTP 400 `{"error":"file_space_not_enough"}`。这两种情况都没有创建副本，结果并非未知。

主面板文件行原先把 `row.name`（`fileName(relativePath)`）放进名称列；`Row.path` 已保存 `displayPath(relativePath)`（例如 `第一季/子目录/episode01.mkv`），只是未用于列表。

## Goals / Non-Goals

**Goals:**
- 明确的空间不足失败转为 `waiting_space` / `last_error=cloud_space`，清除未确认的转存意图，让后续空间计划回收合法候选后自动重试。
- 其他转存任务错误继续按结果未知等待核对。
- 文件行显示分享内相对路径；列宽、对齐与截断规则保持稳定。

**Non-Goals:**
- 不改变转存响应损失、网络中断等真正未知结果的核对规则。
- 不改变文件详情页、确认框与事件区使用的文件名。
- 不尝试自动删除非本工具创建的云端文件。

## Decisions

### 1. 识别服务端明确的空间不足

- HTTP 转存请求抛出 `ProviderError` 且 `reason === "file_space_not_enough"`：把转存操作记为已确认（`outcome: "file_space_not_enough"`）。
- 任务 `PHASE_TYPE_ERROR` 且 `params.error_detail === "file_space_not_enough"`（或英文消息包含 `space is not enough`）：同样确认转存操作。
- 两条路径都把文件状态改为 `waiting_space`（`retry_at = 60 秒后`、`last_error = "cloud_space"`），再抛 `RestoreSpaceError`。其他任务错误仍抛 `AppError("needs_reconciliation")` 并保留操作以便核对。
- 下一次空间计划由 `SpaceManager.ensure` 刷新容量、验证并回收合法候选；没有可用空间时文件继续等待，不会再次进入待核对。

### 2. 引擎处理

- `Engine.failed` 将 `RestoreSpaceError` 视为已处理的等待：设置 `presaveWaitUntil` 60 秒节流，状态与原因沿用 `Store.waitForSpace` 写入的值；连续预先转存调用不会立即重试。
- `Engine.reconcile` 捕获 `RestoreSpaceError` 时跳过，不覆盖文件状态。
- 串行步骤的等待空间状态已由 `nextFile` 的 `retry_at` 控制。

### 3. 下载列表显示分享内路径

- `RowLine` 的名称列渲染 `row.path` 而非 `row.name`；`displayPath` 已把路径组件 JSON 转为 `目录/文件名`，并用 `truncateMiddle` 保持名称列宽度与大小列对齐。
- `row.name`、详情页的“文件”与“路径”、确认文字和事件区仍使用文件名或完整路径，不改变现有交互。

## Risks / Trade-offs

- [把 `space is not enough` 文本作为兜底判断] → 仅在没有 `error_detail` 或值不匹配时触发，真实接口使用 `file_space_not_enough`；避免旧接口仅返回文本时再落入待核对。
- [等待空间的文件由 60 秒门槛调度] → 与现有预先转存/空间等待一致，有文件交付或副本释放时立即重新评估。
- [路径列在窄窗口中被中间省略] → 仍能区分头部目录与末尾文件名，并保持原有大小与状态列对齐。
