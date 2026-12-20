# Change: 将同时下载文件数上限提升至 8（含免费账号）

## Why

此前 0.17.0 已解除免费/未知账号的同时下载限制，但全局配置上限 `MAX_ACTIVE_FILES` 仍停留在 5；官方 PikPak CLI（v0.7.0）默认与最高支持 `--parallel 8`，用户希望免费账号与会员账号均可将同时下载文件数调整至最高 8。

## What Changes

- 将 `src/runtime/active-files.ts` 的 `MAX_ACTIVE_FILES` 与 `parseActiveFiles` 范围从 `1–5` 提升为 `1–8`。
- `src/pikpak/tier.ts`（`PAID_ACTIVE_FILES`、`tierCap`）继续复用 `MAX_ACTIVE_FILES`，使免费、会员与未知等级账号均支持最高 8 个文件并发下载。
- 更新三语 CLI 帮助文本（`src/i18n/messages/{zh-CN,en,ja}.ts`）中的 `config --files <1-8>`，设置页说明自动引用 `MAX_ACTIVE_FILES` 显示 `1–8`。
- 补充并更新并发文件数上限与免费账号 8 并发相关的单元测试。

## Out of Scope

- 不修改单文件连接数上限（仍为 1–8）或 429/403 限流自适应退避逻辑。
- 不修改账号页的只读会员状态展示。

## Impact

- Affected specs: `transfer-queue`, `terminal-ui`
- Affected code: `src/runtime/active-files.ts`, `src/pikpak/tier.ts`, `src/runtime/engine.ts`, `src/tui/main-panel.tsx`, `src/i18n/messages/zh-CN.ts`, `src/i18n/messages/en.ts`, `src/i18n/messages/ja.ts`
