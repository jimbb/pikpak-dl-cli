## 1. 视图模型与滚动算法

- [x] 1.1 在 `src/tui/view-model.ts` 为 `scrollOffset` 增加可选底部前瞻参数 `lookahead`（默认 `0`），并收敛在可见高度一半以内
- [x] 1.2 在 `src/tui/view-model.ts` 实现 `followTargetKey` 与 `nextIncompleteKey`，覆盖下载/核对优先、预转存防抢焦点、折叠分享退回与手动开启兜底

## 2. 主面板交互与三语文案

- [x] 2.1 在 `src/i18n/messages/{zh-CN,en,ja}.ts` 的 `keys` 中新增 `follow(on: boolean)` 三语文案
- [x] 2.2 在 `src/tui/app.tsx` 接入 `autoScroll` 状态（默认开启）、活动目标追踪、选中项完成推进、手动导航暂停与 `f` 切换跳转
- [x] 2.3 在 `src/tui/main-panel.tsx` 的事件区上方分隔线右侧显示 `f` 跟随状态（开启高亮、关闭弱化）与 `l` 日志提示
- [x] 2.4 在 `README.md`、`README.en.md`、`README.ja.md` 按键表中补充 `f` 快捷键说明

## 3. 测试与验证

- [x] 3.1 在 `tests/tui-view-model.test.ts` 补充 `scrollOffset` 前瞻与 `followTargetKey` / `nextIncompleteKey` 单元测试
- [x] 3.2 在 `tests/tui-screens.test.tsx` 补充长列表自动滚动推进、手动按键暂停跟随、`f` 重新开启立即跳转及三语分隔线显示测试
- [x] 3.3 运行 `bun run check` 与 `openspec validate add-tui-auto-scroll --strict` 确认零失败
