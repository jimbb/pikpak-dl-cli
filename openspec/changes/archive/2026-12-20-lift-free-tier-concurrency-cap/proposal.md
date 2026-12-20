## Why

实测核查 PikPak 官方 CLI（`gitlab.pikcloud.net/server/pikpak-cli` v0.7.0）的命令帮助与二进制符号后确认：官方 CLI 的 `download` 命令并未在客户端按免费/会员账号限制并发下载（默认 `--parallel 8`，仅在账号信息与存储/流量配额提示中读取 VIP 状态），实际约束由服务端云盘容量与限流控制。

本工具原先在 `src/pikpak/tier.ts` 中将免费与未知等级账号的同时下载数硬编码限制为 `1`，导致免费账号即使在 6 GB 云盘容量与网络允许的范围内也无法并行下载多个中小文件。

## What Changes

- 放开 `tierCap` 的免费/未知等级客户端硬限制：所有账号等级（`paid`、`free`、`unknown`）均允许按用户配置的同时下载文件数（1–5）生效，不再强行压低为 1；云盘空间不足或遇服务端 429/403/402 时由既有空间计划与自适应退避兜底。
- 保留 `AccountTier` 对 `/drive/v1/privilege/vip` 的只读查询，继续在账号页与 `status` 中准确展示会员类型与到期时间。
- 同步更新三语文案（CLI `--help`、保存提示、设置页说明）、README 及相关单元测试与界面测试。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `transfer-queue`: 取消按免费/未知等级把同时下载文件数限制为 1 的客户端上限，所有账号按配置值 1–5 生效。
- `terminal-ui`: 设置页「同时下载文件数」说明更新为所有账号按配置值生效，不再标注免费账号只能 1 个。

## Impact

- `src/pikpak/tier.ts`, `src/runtime/engine.ts`
- `src/i18n/messages/{zh-CN,en,ja}.ts`
- `README.md`, `README.en.md`, `README.ja.md`
- `tests/active-files.test.ts`, `tests/lifecycle.test.ts`, `tests/tui-live.test.ts`, `tests/tui-screens.test.tsx`
