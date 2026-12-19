## 1. 启动登录检查与自动恢复

- [x] 1.1 在 `src/runtime/watch.ts` 新增 `isAuthPauseError`，启动登录核对遇到临时网络/5xx/限流时仅记录 `runtime.login_check_transient` 而不暂停 `authentication`

## 2. 消除发布核对重复读回与读取提速

- [x] 2.1 在 `src/download/publish.ts` 中，`publishVerified` 改名后向 `reconcilePublication` 传 `trustContent: true`，避免同一已校验文件被重复整文件读回两遍
- [x] 2.2 在 `src/download/publish.ts` 为 `hashFile`、`reconcilePublication`、`publishVerified` 支持进度与文件句柄诊断回调，并对直接文件描述符读取使用 2 MiB 块大小
- [x] 2.3 在 `src/platform/windows-files.ts` 记录静态安全的 `attachFailure` 诊断标记；在 `windows-files.ts`、`linux-files.ts`、`mac-files.ts` 的 `read` 中使用 `Buffer.allocUnsafe`

## 3. 核对进度、完成事件与诊断日志

- [x] 3.1 在 `src/runtime/engine.ts` 的 `reconcile` 中节流发送 `progress` 事件、在发布完成时发送 `completed` 事件，并在日志中补充 `size`、`elapsedMs`、`direct` 与 `attachFallback`
- [x] 3.2 在 `src/tui/main-panel.tsx` 中为存在活动进度的 `reconciling` 文件显示进度条、百分比与读取速率

## 4. 测试与验收

- [x] 4.1 在 `tests/logger.test.ts`、`tests/transfer.test.ts`、`tests/engine.test.ts` 补充单元测试覆盖上述行为
- [x] 4.2 运行 `bun run check` 确认类型检查与全部测试通过（0 fail）
