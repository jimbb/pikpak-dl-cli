## 1. 错误诊断细节与文件桥支持

- [x] 1.1 在 `src/errors.ts` 为 `AppError` 增加受正则约束的可选静态 `detail` 字段，保持 `message` 与 `publicError()` 行为不变
- [x] 1.2 在 `src/pikpak/protocol.ts` 为 `ProviderError` 增加可选整数 `errorCode` 字段（仅透传服务端非负整数 `error_code`）
- [x] 1.3 为 `src/download/publish.ts`、`src/download/workspace.ts`、`src/pikpak/restore.ts`、`src/pikpak/drive.ts`、`src/pikpak/space.ts`、`src/state/store.ts` 的 `needs_reconciliation` 及关键状态异常补充静态 `detail` 标签
- [x] 1.4 更新 `src/platform/windows-files.ps1` 与 `src/platform/process-bridge.ts`，在失败响应中附带受限静态 `detail`（不含路径、文件名或用户数据）

## 2. 轮转诊断日志模块与运行时接入

- [x] 2.1 新增 `src/runtime/logger.ts`，实现 `logFilePath`、轮转文件日志器 `FileLogger`、严格白名单脱敏、`describeErrorForLog` 与日志尾部读取辅助函数
- [x] 2.2 在 `src/runtime/engine.ts` 接入可选 `logger`，记录 `reconcile`、`failed`、`scanOnce` 与非 `progress` 生命周期事件的结构化诊断信息
- [x] 2.3 在 `src/runtime/watch.ts` 的 `prepareRuntime` 中默认启用 `FileLogger`，记录启动环境信息、引擎诊断与会话事件（同时覆盖 `watch` 与全屏界面）

## 3. 只读 CLI 命令、多语言与文档

- [x] 3.1 在 `src/cli.ts` 新增不占锁的只读 `logs [--path | --lines <1-1000>]` 命令
- [x] 3.2 同步更新 `src/i18n/messages/{zh-CN,en,ja}.ts` 的 CLI 帮助与 `logs` 提示文案
- [x] 3.3 更新 `docs/state-and-recovery.md`、`docs/{en,ja}/state-and-recovery.md` 与 `README.md` / `README.en.md` / `README.ja.md` 说明诊断日志位置与 `logs` 命令

## 4. 测试与验收

- [x] 4.1 新增 `tests/logger.test.ts`，覆盖日志文件创建、轮转、零凭据/零敏感消息脱敏、`Engine.reconcile` / `Engine.failed` 诊断细节记录及 `logs` / `logs --path` / `logs --lines` 在占锁下的只读行为
- [x] 4.2 运行 `bun run check` 确认类型检查与全部测试通过（0 fail）
