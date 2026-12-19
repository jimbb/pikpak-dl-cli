## Why

当前运行期只有全屏界面的内存事件区和 `watch` 的精简文本输出，既没有持久化日志文件，也没有记录导致任务落入 `needs_attention`（“云端或本地操作结果未知，需要核对”）的具体错误来源与底层状态码。当用户在实际环境中遇到单个文件持续报“结果未知”时，退出终端或仅看 `status` 无法定位具体是发布核对、工作区身份核对、Windows 文件桥 Win32 错误还是远端转存/任务接口抛出的异常。

## What Changes

- **本地轮转诊断日志**：在前台会话启动（全屏界面与 `watch` 共用的 `prepareRuntime`）时启用只追加的文本诊断日志，写入状态目录下的 `logs/runtime.log`（超过 2 MiB 轮转为 `logs/runtime.1.log`，最多保留两份），目录与文件权限受限且写入失败不影响下载执行。
- **严格的零凭据披露边界**：日志模块只接受受控键名与白名单安全字段（ID、状态、数字与受限静态诊断标签），严禁写入分享链接、提取码、OAuth 令牌、签名下载地址、原始剪贴板文本、原始服务端响应正文或任意底层错误消息。
- **静态诊断细节标签**：
  - `AppError` 增加可选静态 `detail` 字段（仅用于诊断日志，不影响面向用户的 `publicError` 输出），覆盖发布核对、工作区、转存、驱动接口、空间管理与任务库中的 `needs_reconciliation` 及关键状态异常抛出点。
  - `windows-files.ps1` 与 `ProcessBridge` 在错误响应中附带受限静态 `detail`（如操作名与 Win32 错误号或安全校验项，不含路径与文件名）。
  - `Engine` 在启动核对（`reconcile`）、文件失败分类（`failed`）、扫描失败与主要生命周期事件处写入结构化诊断记录（不记录高频 `progress` 进度心跳）。
- **只读 `logs` 子命令**：新增 `pikpak-dl-cli logs [--path | --lines <1-1000>]`，不占用执行锁即可查看日志路径或最近日志内容，方便运行中直接提取排查信息。

## Capabilities

### New Capabilities
- 无

### Modified Capabilities
- `cli-runtime`: 新增本地轮转诊断日志记录、凭据披露边界约束与只读 `logs` 查看子命令。

## Impact

- `src/errors.ts`、`src/pikpak/protocol.ts`
- `src/platform/windows-files.ps1`、`src/platform/process-bridge.ts`
- `src/download/publish.ts`、`src/download/workspace.ts`
- `src/pikpak/restore.ts`、`src/pikpak/drive.ts`、`src/pikpak/space.ts`
- `src/state/store.ts`
- `src/runtime/logger.ts`（新增）、`src/runtime/engine.ts`、`src/runtime/watch.ts`
- `src/cli.ts`、`src/i18n/messages/{zh-CN,en,ja}.ts`
- `docs/state-and-recovery.md`、`docs/{en,ja}/state-and-recovery.md`、`README*.md`
- 新增 `tests/logger.test.ts` 与现有测试回归

## Out of Scope

- 不在日志中输出明文文件名、本地目录绝对路径或远端接口完整 URL。
- 不改动全屏界面（TUI）页面布局与按键栏，避免影响既有界面截图与 100 列宽度约束。
- 不上传日志或引入远程遥测。
