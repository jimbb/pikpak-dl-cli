## 1. 云盘空间不足处理

- [x] 1.1 `restore.ts`：`RestoreSpaceError`；HTTP `file_space_not_enough` 与任务 `PHASE_TYPE_ERROR` 的 `error_detail`/消息识别为空间不足。
- [x] 1.2 `restore.ts`：空间不足时确认转存操作并写入等待云端空间；其他任务错误仍要求核对。
- [x] 1.3 `engine.ts`：预先转存、串行步骤和启动核对处理 `RestoreSpaceError`，设置等待门槛且不标记待核对。

## 2. 下载列表路径

- [x] 2.1 `main-panel.tsx`：文件行名称列显示分享内相对路径（中间省略保持列对齐）。

## 3. 测试与文档

- [x] 3.1 `tests/restore.test.ts`：HTTP 拒绝与任务失败两条空间不足路径以及非空间错误。
- [x] 3.2 `tests/engine.test.ts`、`tests/fixtures/engine.ts`：转存空间不足时预先转存等待、无未确认操作、空间恢复后可继续。
- [x] 3.3 `tests/tui-screens.test.tsx`：文件行显示嵌套目录路径。
- [x] 3.4 更新 README 与 `docs/cloud-space.md` 三语版本。
- [x] 3.5 运行类型检查、测试与 `openspec validate fix-space-wait-and-list-path --strict`，归档变更。
