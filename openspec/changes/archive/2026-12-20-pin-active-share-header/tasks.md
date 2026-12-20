## 1. 视图模型与视口计算

- [x] 1.1 在 `src/tui/view-model.ts` 新增 `Viewport` 类型与 `listViewport` 纯函数，在选中文件所属分享滚出顶部且 `listHeight >= 2` 时吸顶该分享行并按 `listHeight - 1` 计算滚动偏移

## 2. 主面板集成与文档

- [x] 2.1 在 `src/tui/app.tsx` 使用 `listViewport` 计算 `offset`、`pinned` 与翻页步长 `bodyHeight`，并传入 `MainPanel`
- [x] 2.2 在 `src/tui/main-panel.tsx` 支持 `pinned` 属性并在列表首行渲染吸顶分享行，正文区按 `bodyHeight` 截取可见行
- [x] 2.3 在 `README.md`、`README.en.md`、`README.ja.md` 补充大分享滚动时顶部文件夹与计数行吸顶的说明

## 3. 测试与验证

- [x] 3.1 在 `tests/tui-view-model.test.ts` 补充 `listViewport` 单元测试（进入/退出吸顶边界、无重复、多分享切换、极矮窗口与前瞻行）
- [x] 3.2 在 `tests/tui-screens.test.tsx` 补充大分享自动跟随与关闭 `f` 手动浏览时的吸顶与实时计数更新测试
- [x] 3.3 运行 `bun run check` 与 `openspec validate pin-active-share-header --strict` 确认零失败
