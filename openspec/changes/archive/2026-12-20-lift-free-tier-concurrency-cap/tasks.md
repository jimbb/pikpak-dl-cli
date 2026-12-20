## 1. 放开客户端等级并发上限

- [x] 1.1 在 `src/pikpak/tier.ts` 将 `tierCap` 统一返回 `MAX_ACTIVE_FILES`（5），并在 `src/runtime/engine.ts` 将未注入 `tier` 时的默认上限改为 `MAX_ACTIVE_FILES`

## 2. 文案、文档与测试更新

- [x] 2.1 更新 `src/i18n/messages/{zh-CN,en,ja}.ts` 与 `README.md`、`README.en.md`、`README.ja.md` 中关于同时下载数的说明
- [x] 2.2 更新 `tests/active-files.test.ts`、`tests/lifecycle.test.ts`、`tests/tui-live.test.ts`、`tests/tui-screens.test.tsx` 覆盖免费与未知等级直接生效
- [x] 2.3 运行 `bun run check` 与 `openspec validate lift-free-tier-concurrency-cap --strict` 确认零失败
