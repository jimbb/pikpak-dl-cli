## Why

云盘接近满时，PikPak 的转存请求可能先返回已受理，随后任务以 `PHASE_TYPE_ERROR` 结束并在 `params.error_detail` 中给出 `file_space_not_enough`（消息为“Storage space is not enough”）。当前代码把所有转存任务错误都当作结果未知，文件进入“需要处理”并显示“云端或本地操作结果未知，需要核对”，但实际没有产生副本，应为等待云端空间。

另外，主面板的文件行只显示文件名；同一分享内不同目录有同名文件时无法从列表区分，用户希望在下载列表中同时看到分享内的目录路径。

## What Changes

- 转存请求或转存任务明确报告空间不足时，确认该次转存意图（不产生副本），把文件记为等待云端空间（`cloud_space`），后续空间计划刷新容量并按规则回收合法候选；不再进入待核对。
- 预先转存在空间不足后遵守 60 秒等待门槛；启动核对遇到该情况不清除文件为待核对。
- 主面板文件行显示分享内的相对路径（目录 + 文件名），过长时中间省略并保持原有列对齐。
- 更新中文、英文、日文文档与 OpenSpec 规格。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `cloud-space-reclamation`：补全服务端明确报告存储不足的处理规则与场景。
- `terminal-ui`：新增下载列表文件行显示分享内目录路径的要求。

## Impact

- `src/pikpak/restore.ts`（`RestoreSpaceError`、HTTP 错误与任务状态的空间不足识别）
- `src/runtime/engine.ts`（预先转存、步骤与启动核对处理空间不足）
- `src/tui/main-panel.tsx`（文件行显示 `row.path`）
- 测试：`tests/restore.test.ts`、`tests/engine.test.ts`、`tests/fixtures/engine.ts`、`tests/tui-screens.test.tsx`
- 文档：`README.md`、`docs/cloud-space.md` 及英文、日文译本
