## Why

用户界面只有重试选中项（`r`），当大量任务同时处于失败、需要处理或等待状态时只能逐个重试；同时用户在下载目录中已有的同名文件目前会被保留并另存新副本，不能按大小或校验值比较后跳过，也不能在设置页或配置里选择处理方式。

## What Changes

- 主面板新增 `R` 全部重试：重新扫描扫描失败的分享，把所有未完成、未取消、未暂停的失败/需要处理/等待空间/稍后重试文件复位为可执行状态并清空重试次数与等待时间；已完成、已取消与已暂停任务不变。
- 新增已有同名文件处理模式配置（`existing_files`）：
  - `rename`（默认）：保留两份，新文件加后缀，不覆盖已有文件。
  - `skip-size`：目标路径已有同名文件且大小一致时直接标记完成并跳过转存与下载。
  - `skip-checksum`：大小与 GCID 校验值都一致时才跳过。
  - 不一致时仍保留已有文件并按 `rename` 保存新副本。
- 设置页与 `config --existing` 可选择并保存该模式；跳过的文件在界面显示“已存在，跳过”。
- 更新文档与 OpenSpec 规格。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `transfer-queue`：补充全部重试的行为。
- `share-downloads`：补充已有同名文件的比较、跳过与配置模式。
- `terminal-ui`：新增全部重试按键提示与设置页同名文件处理模式。
- `cli-runtime`：新增 `config --existing` 配置入口。

## Impact

- `src/state/store.ts`（`retryAll`、`completeExisting`、配置键）、`src/state/schema.ts`（结构版本 8 的交付触发器）
- `src/download/existing-files.ts`（新模式常量与配置读写）
- `src/runtime/engine.ts`（转存/下载前检查已有同名文件）、`src/runtime/session.ts`（新命令）
- `src/tui/main-panel.tsx`、`app.tsx`、`pages.tsx`、`live.ts`、`view-model.ts`、`parts.tsx`
- `src/cli.ts`、`src/i18n/messages/`
- 测试与文档
