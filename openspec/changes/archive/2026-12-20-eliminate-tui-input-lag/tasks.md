## 1. 下载与校验路径事件循环让出

- [x] 1.1 在 `src/download/gcid.ts` 新增 `yieldEventLoop` 与 `updateHashYielding`（按 512 KiB 分片让出）
- [x] 1.2 更新 `src/download/segmented.ts`（`saveOnce` 流式核对分块并去除 `Buffer.concat`，`reconcileSegments` 分片让出）、`src/download/publish.ts`（`hashFile`）与 `src/download/transfer.ts`（`prefix`）

## 2. 任务库与界面控制器防风暴

- [x] 2.1 在 `src/state/store.ts` 新增 `silentRun`，使下载中检查点写入、仅更新 `payload` 的操作更新与扫描游标写入不递增 `version()`
- [x] 2.2 新增 `src/tui/input-activity.ts` 输入活跃窗口协调器
- [x] 2.3 更新 `src/tui/live.ts`：纯进度默认 250 ms 节流与输入活跃让出、单文件 `completed` 仅增量巡检该目标文件

## 3. 界面扁平化、记忆化与输入响应优化

- [x] 3.1 在 `src/tui/format.ts` 新增 `padEndWidth`；在 `src/tui/parts.tsx` 将 `SpinnerGlyph` 调为 200 ms 并在输入活跃期跳过刷新，用 `WeakMap` 将 `delivering` 降至 O(active)
- [x] 3.2 在 `src/tui/main-panel.tsx` 扁平化 `RowLine` 为单 `<Box>` + 单 `<Text>` 并使用 `React.memo` 按行传参，导出 `viewportSize` 在 Windows 留出 1 行启用增量刷新
- [x] 3.3 更新 `src/tui/app.tsx`、`src/tui/startup.tsx` 与 `src/tui/run.tsx`：记录用户输入活跃时间、`selectedRef` 防止连按丢键、`followTargetKey` 按活跃键集合记忆化、使用 `viewportSize` 并将 `maxFps` 提升至 60

## 4. 测试、基准验证与归档发布

- [x] 4.1 补充单元测试覆盖静默版本写入、单文件完成巡检、连按不丢键、Windows `viewportSize`、输入活跃让出与流式分片校验
- [x] 4.2 运行优化前后微基准并确认 `bun run check` 全部通过（0 fail）
- [x] 4.3 执行 `openspec validate --strict` 与 `openspec archive --yes`，提交改动并升级版本至 0.17.1、构建分发
