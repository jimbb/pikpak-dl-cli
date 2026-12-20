## 1. 底层性能优化

- [x] 1.1 在 `src/pikpak/shares.ts` 将单页远端条目合并入库包裹在 `store.transaction()` 中
- [x] 1.2 在 `src/pikpak/restore.ts` 与 `src/runtime/engine.ts` 实现 `pass_code_token` 短期缓存（失效自动重取）并复用 `checkSource` 校验结果
- [x] 1.3 在 `src/pikpak/space.ts` 将 `SpaceManager.ensure` 改为单遍核对候选，并在首份删除确认容量反映后批量删除剩余所需候选
- [x] 1.4 在 `src/download/chunks.ts` 与 `src/download/segmented.ts` 实现健康状态 300 ms 快速爬坡与字节+时间自适应中间检查点刷盘

## 2. 交付后自动释放云端副本

- [x] 2.1 新增 `src/runtime/auto-release.ts`，支持持久化配置 `auto_release`（默认关闭）
- [x] 2.2 在 `src/runtime/engine.ts`、`src/runtime/session.ts`、`src/cli.ts` 接入 `setAutoRelease`、`config --auto-release <on|off>` 与完成交付后的后台安全批量释放（保留已完成记录）

## 3. 大文件夹界面增强与三语文案

- [x] 3.1 在 `src/i18n/messages/{zh-CN,en,ja}.ts` 新增剩余体积/ETA、列表筛选、失败跳转与自动释放设置的三语文案
- [x] 3.2 在 `src/tui/view-model.ts`、`src/tui/controller.ts`、`src/tui/live.ts`、`src/tui/main-panel.tsx`、`src/tui/app.tsx`、`src/tui/pages.tsx` 实现分享剩余体积/ETA、`v` 筛选、`e` 跳失败项与设置页第 8 项开关
- [x] 3.3 更新 `README.md`、`README.en.md`、`README.ja.md` 的按键表、设置说明与 CLI 选项说明

## 4. 测试与验证

- [x] 4.1 补充扫描事务、转存缓存复用、批量自动回收、快速爬坡、自动释放云端副本的单元测试
- [x] 4.2 补充分享行剩余体积/ETA、`v` 筛选、`e` 跳失败项、设置页开关与 60 列三语分隔线测试
- [x] 4.3 运行 `bun run check` 与 `openspec validate optimize-large-folder-throughput-and-ux --strict` 确认零失败
