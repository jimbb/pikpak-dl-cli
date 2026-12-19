## 1. 凭据与会话内存缓存

- [x] 1.1 在 `src/auth/session.ts` 中缓存已验证且未过期的访问令牌，并在 `save`、`logout`、`force` 与阻塞时更新或清空
- [x] 1.2 在 `src/auth/secrets.ts` 新增 `cachedShareSecrets` 包装不可变 `share.<uuid>` 凭据引用，并在 `src/runtime/watch.ts` 的 `prepareRuntime` 中接入

## 2. SQLite v9 热点索引与批量分享汇总

- [x] 2.1 在 `src/state/schema.ts` 将 `SCHEMA_VERSION` 升至 9，新增 `migrationFrom8` 并在建表脚本中加入 5 条热点索引
- [x] 2.2 在 `src/state/store.ts` 接入 `version <= 8n` 迁移，并将 `shareViews` 改为单次 `GROUP BY share_id` 汇总全部分享

## 3. 下载续传去重、读回块大小与落盘间隔

- [x] 3.1 在 `src/runtime/engine.ts` 的 `stepOnce` 中当磁盘剩余空间足够容纳整文件加 1 MiB 余量时跳过预检 `remainingBytes()` 前缀哈希
- [x] 3.2 在 `src/download/transfer.ts` 与 `src/download/segmented.ts` 中对直接文件描述符使用 2 MiB 块读回，并将顺序路径流中定期保存间隔设为 4 MiB（首个 1 MiB 或满 3 秒仍立即保存）

## 4. TUI 叶子旋转器、存在性周期与核对项间 drain

- [x] 4.1 在 `src/tui/parts.tsx` 实现共享帧源与 `<SpinnerIcon>` 叶子组件、记忆化 `Header` 并消除 `delivering()` 的 `.flat()` 分配；在 `src/tui/main-panel.tsx` 移除顶层 `useSpinner` 状态
- [x] 4.2 在 `src/tui/live.ts` 中将 `refreshPresence` 定时器与 `localMs` 解耦（默认 `presenceMs: 60_000`）
- [x] 4.3 在 `src/runtime/engine.ts` 的 `reconcile` 与 `src/runtime/session.ts` 中支持核对项间执行 `drain()`

## 5. 测试与验收

- [x] 5.1 更新并补充 `tests/session.test.ts`、`tests/state.test.ts`、`tests/transfer.test.ts`、`tests/engine.test.ts`、`tests/tui-live.test.ts`
- [x] 5.2 运行 `bun run check` 确认类型检查与全部测试通过（0 fail）
