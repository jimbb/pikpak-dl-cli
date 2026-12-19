## 1. Windows 文件桥与占用处理

- [x] 1.1 更新 `src/platform/windows-files.ps1`：`Root` 与 `Open` 带上 `FILE_SHARE_DELETE`（7），`Open` 常规读写去掉多余 `DELETE` 权限；`Publish` 与 `Remove` 使用最小权限 `0x00110080` 且在 3.5 秒有界时间窗内重试共享/锁冲突，映射 Win32 错误 32/33 为 `EBUSY`
- [x] 1.2 更新 `src/platform/process-bridge.ts` 透传 `EBUSY` 错误码

## 2. 发布与非 NTFS 文件身份核对

- [x] 2.1 在 `src/state/store.ts` 增加 `rebindDeliveryIdentity`，在 `src/download/transfer.ts` 校验后关闭同一句柄前同步写入后变化的文件身份
- [x] 2.2 更新 `src/download/publish.ts` 的 `reconcilePublication`：同卷同大小但索引变化时，确认临时文件已不存在并完整重算 GCID 与 SHA-256 均匹配后再更新身份并完成发布；临时文件仍在时仍拒绝

## 3. 启动核对、转存与状态恢复

- [x] 3.1 更新 `src/state/model.ts` 与 `src/state/store.ts`：允许 `saving -> ready` 与 `reconciling -> ready`，新增 `recoverAttention` / `recoverSaving`，让 `transientFailure` 支持 `reconciling` 与 `publishing`（`EBUSY`）
- [x] 3.2 更新 `src/pikpak/restore.ts`：明确 4xx/认证拒绝时确认意图为 `rejected` 并退出 `saving`；已完成转存任务的远端副本返回 `404 file_not_found` 时确认 `copy_missing` 并抛出 `RestoreCopyMissingError`
- [x] 3.3 更新 `src/runtime/engine.ts`：`reconcile` 正确恢复 `needs_attention` 的发布与转存并处理 `RestoreCopyMissingError`；`failed` 处理 `EBUSY`（`local_file_busy`）和下载中副本 `404 file_not_found`；`stepOnce` 清理无待决操作的 `reconciling`；串行化工作区打开与目录准备避免 `presave` 同名跳过与 `step` 并发建目录竞争
- [x] 3.4 在 `src/i18n/messages/{zh-CN,en,ja}.ts` 添加 `local_file_busy` 文案

## 4. 测试与验证

- [x] 4.1 补充 `tests/transfer.test.ts`、`tests/restore.test.ts`、`tests/engine.test.ts`、`tests/state.test.ts` 测试覆盖上述全部场景
- [x] 4.2 运行 `bun run check` 确认类型检查与全部测试通过（0 fail），并归档变更、升级版本与构建 Windows 产物
