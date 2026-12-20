## 1. 提升并发文件数上限

- [x] 1.1 更新 `src/runtime/active-files.ts` 将 `MAX_ACTIVE_FILES` 与 `parseActiveFiles` 范围调整为 `1–8`
- [x] 1.2 更新 `src/pikpak/tier.ts`、`src/runtime/engine.ts`、`src/tui/main-panel.tsx` 注释及三语帮助文案（`src/i18n/messages/{zh-CN,en,ja}.ts`）中的 `config --files <1-8>`

## 2. 测试、验证与归档发布

- [x] 2.1 更新 `tests/active-files.test.ts`、`tests/lifecycle.test.ts`、`tests/tui-screens.test.tsx` 与 `tests/concurrent-files.test.ts` 覆盖 1–8 边界及免费账号 8 并发
- [x] 2.2 运行 `bun run check` 确认 `0 fail`，归档 OpenSpec 变更并升级版本至 0.18.0、构建分发
