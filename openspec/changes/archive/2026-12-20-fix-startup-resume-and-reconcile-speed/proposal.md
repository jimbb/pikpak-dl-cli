## Why

从 Windows 实机诊断日志观察到两个直接阻塞启动自动恢复与吞吐的问题：

1. 启动时 `prepareRuntime` 核对已有登录（`manager.existingLogin()`）一旦遇到临时网络波动（如 `ProviderError providerStage=identity providerReason=network-error`），会无条件写入 `authentication` 暂停，导致后续启动核对与下载队列完全停摆，即使登录本身并未过期。
2. 启动核对（`Engine.reconcile`）处理未决 `publish` 操作时：
   - 若临时文件仍待改名，`publishVerified` 在改名前完整校验了一遍 `.pikpak-part`，改名后又因 `trustContent: false` 对同一个目标文件再完整读回校验了一遍（双倍整文件 I/O）；
   - 核对过程不发送 `progress` 与 `completed` 事件，也不记录文件大小、耗时与 Windows 直接文件描述符是否生效（`direct` / `attachFallback`），多文件大体积核对时界面长期无反馈，形同卡死。

## What Changes

- **区分启动认证失败与临时网络错误**：`prepareRuntime` 仅在明确的认证/凭据/账号错误时写入 `authentication` 暂停；临时网络错误、5xx 或限流只记录警告，不阻断启动核对与本地恢复。
- **消除发布核对重复读盘并提升读取吞吐**：`publishVerified` 改名后已校验同卷内容时直接传 `trustContent: true`（文件系统改名后变更索引时仍自动触发完整校验）；直接文件描述符读取改用 `Buffer.allocUnsafe` 与 2 MiB 块大小（文件桥回退路径保持 512 KiB）。
- **核对进度可见与完整诊断字段**：`hashFile` / `reconcilePublication` / `publishVerified` 支持进度回调；`Engine.reconcile` 在核对发布时节流发出 `progress` 并在完成时发出 `completed` 事件，日志补充 `size`、`elapsedMs`、`direct` 与 Windows `attachFallback`；TUI 对正在核对且有进度的文件显示进度条与读取速率。

## Capabilities

### New Capabilities
- 无

### Modified Capabilities
- `account-session`: 启动核对已有会话遇到临时网络故障时不误写认证暂停。
- `transfer-queue`: 发布核对避免重复整文件读回，并向会话报告核对进度与完成事件。

## Impact

- `src/runtime/watch.ts`
- `src/download/publish.ts`、`src/platform/windows-files.ts`、`src/platform/linux-files.ts`、`src/platform/mac-files.ts`
- `src/runtime/engine.ts`、`src/tui/main-panel.tsx`
- `tests/logger.test.ts`、`tests/transfer.test.ts`、`tests/engine.test.ts`

## Out of Scope

- 不改变 `SessionManager.obtain` 刷新令牌失败时的保守停机策略，避免轮换令牌边界风险。
- 不改变未核对完成前的排队顺序，也不跳过崩溃恢复所需的必要完整性校验。
