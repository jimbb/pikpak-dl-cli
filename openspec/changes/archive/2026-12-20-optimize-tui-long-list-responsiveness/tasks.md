## 1. 任务库线性查询与变更版本

- [x] 1.1 在 `src/state/store.ts` 中记录写计数并暴露 `version()`（结合 `writes` 与 `PRAGMA data_version`）
- [x] 1.2 在 `src/state/store.ts` 中将 `fileViews` 改为 `LEFT JOIN deliveries` 加一次副本引用查询，并新增按账号一次性加载全部文件视图的 `allFileViews`

## 2. LiveController 延迟重建与视图引用稳定

- [x] 2.1 在 `src/tui/live.ts` 中缓存任务库视图 `dbCache` 与稳定 `releasingSet`，修复 `refresh()` 节流前同步重建问题，并在 `progress` 与无写入周期刷新时跳过 SQLite 查询

## 3. TUI 渲染、格式化与输入帧率优化

- [x] 3.1 在 `src/tui/format.ts` 为 `displayPath` 与 `truncateMiddle` 添加有界缓存，在 `src/tui/view-model.ts` 中避免每文件重复解析路径与 `O(S²)` 分组复制
- [x] 3.2 在 `src/tui/app.tsx` 中细化 `rows` 记忆化依赖、记忆化 `keyToIndex` 与 `anyPaused`，并用 `useRef` 消除滚动时的二次渲染
- [x] 3.3 在 `src/tui/main-panel.tsx` 中仅按可见行决定 `useSpinner`，在 `src/tui/run.tsx` 中将 Ink `maxFps` 调整为 30

## 4. 测试与验证

- [x] 4.1 在 `tests/state.test.ts` 与 `tests/tui-live.test.ts` 补充测试验证 `allFileViews` 一致性、`progress` 复用缓存引用与节流不再提前重查
- [x] 4.2 复测 2,000 文件基准并运行 `bun run check` 确认 0 fail
