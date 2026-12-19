## Context

实机日志显示：连续三次启动均因 `identity` 阶段 `network-error` 触发 `authentication` 暂停而未能自动恢复；第四次启动通过后发现 28 个待核对 `publish` 操作，单个文件耗时 3.5 至 12 分钟以上且界面没有任何进度反馈。

## Goals / Non-Goals

- Goals:
  - 启动 `existingLogin()` 遇临时网络错误不误标登录过期，保证打开即可自动恢复本地发布核对与队列。
  - `publishVerified` 不在改名前后对同一份已校验文件重复读盘两遍。
  - 提升直接文件描述符读回校验的块大小与内存分配效率，并记录 Windows `direct` 与 `attachFallback` 诊断信息。
  - 启动核对发布期间向界面报告实时进度和完成事件。
- Non-Goals:
  - 不跳过 exFAT/FAT32 改名后索引变化时的整文件校验。
  - 不修改现有 TUI 布局高度与按键栏。

## Decisions

### 决策 1：`isAuthPauseError` 分类启动登录检查错误

- `prepareRuntime` 中 `manager.existingLogin()` 抛出异常时，仅当错误为认证/凭据/账号类 `AppError`（`authorization_failed`、`login_required`、`credentials_unavailable`、`account_mismatch`）或 `ProviderError` 含 401/403 或明确 OAuth 拒绝原因（`invalid_grant`、`unauthorized_client`、`access_denied`、`login_required`、`invalid_client`、`permission_denied`）时才调用 `store.pause(accountId, "authentication")`。
- 其余临时网络/服务端故障记录 `runtime.login_check_transient` 后继续启动；若令牌确实失效，后续真实接口请求收到 401 仍会正常触发认证暂停。

### 决策 2：消除 `publishVerified` 改名后二次整文件读回

- `publishVerified` 在调用 `source.publish(...)` 之前已确保内容校验通过（要么调用方传 `verified: true`，要么循环内刚执行完 `hashFile(local)`）。改名后调用 `reconcilePublication` 统一传 `trustContent: true`。
- 当目标文件身份与原临时文件一致时不再二次读盘；若文件系统在同卷改名后变更了文件索引（`!identityMatched`），`reconcilePublication` 依然强制整文件重算 GCID 与 SHA-256。

### 决策 3：读回校验提速与 Windows `attach` 诊断

- `WindowsFile` 保留静态安全的 `attachFailure` 标记（如 `open.EACCES`、`mismatch.ino`、`mismatch.dev`、`mismatch.birthtime`），供核对日志记录 `direct` 与 `attachFallback`。
- 直接文件描述符读回校验使用 `2 MiB` 块大小与 `Buffer.allocUnsafe`；Windows 文件桥回退路径（`direct === false`）保持 `512 KiB` 以遵守 JSON 行上限。

### 决策 4：核对发布进度与完成事件

- `hashFile`、`reconcilePublication` 与 `publishVerified` 支持可选 `onProgress` 与 `onFile` 回调。
- `Engine.reconcile` 在核对发布时以与下载相同的 250 ms 节流发送 `progress` 事件，完成时清理进度并发送 `completed` 事件；`MainPanel` 在文件处于 `reconciling` 且存在活动进度时渲染进度条、百分比与读取速率。

## Risks / Trade-offs

- **启动短暂离线时直接进入队列**：本地 `publish` 核对可立即推进，网络操作遇到离线则走既有的有限重试退避；不会错误锁死认证暂停。
