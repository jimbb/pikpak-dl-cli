## 1. 全部重试

- [x] 1.1 `store.ts`：`retryAll` 复位可重试文件与扫描失败的分享，跳过已完成、取消与暂停项。
- [x] 1.2 `session.ts`、`view-model.ts`、`app.tsx`、i18n：`retryAll` 命令、事件与 `R` 按键提示。
- [x] 1.3 `parts.tsx`：按键提示超宽时改用单格间隔，100 列宽下三语完整显示。

## 2. 已有同名文件处理模式

- [x] 2.1 `existing-files.ts` 与配置键 `existing_files`：`rename`、`skip-size`、`skip-checksum`。
- [x] 2.2 `schema.ts`（结构版本 8）、`store.ts`：`completeExisting` 与 `size` 验证的交付触发器。
- [x] 2.3 `engine.ts`：`skipExisting` 在预先转存与串行步骤中比较并跳过，不一致时保留两份。
- [x] 2.4 设置页、CLI `config --existing`、事件与文件行状态文字。

## 3. 测试与文档

- [x] 3.1 状态、引擎、恢复、界面、配置与 i18n 测试。
- [x] 3.2 更新 README、`docs/downloads.md` 等三语版本与截图说明。
- [x] 3.3 运行类型检查、全部测试与 `openspec validate add-retry-all-and-existing-file-modes --strict`，归档变更。
