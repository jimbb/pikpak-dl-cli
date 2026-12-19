## Why

当任务库包含数百至数千个文件时，全屏终端界面的按键与滚动响应明显变慢：

1. `Store.fileViews` 在每行文件上执行无索引的 `copy_references` 相关子查询（`O(N × M)`），2000 文件单次查询即阻塞主线程约 340 ms。
2. `LiveController.refresh` 在检查节流定时器之前就同步重建整库快照，并且每次高频 `progress` 进度事件和 500 ms 定时器都会无条件重查 SQLite；大量时间消耗在丢弃的中间快照上，直接抢占终端按键输入事件循环。
3. `TuiApp` 在每次进度刷新时因 `snapshot` 对象变化重算整张列表（每文件重复解析两次路径 JSON），滚动时还经 `useEffect` 触发二次渲染；`MainPanel` 每 120 ms 扫描全量行并重复计算字素截断；Ink `maxFps: 10` 也为每次按键引入最高 100 ms 的帧延迟。

## What Changes

- **消除 `Store` 查询的 `O(N × M)` 瓶颈**：把 `fileViews` 改为 `LEFT JOIN deliveries` 加一次副本引用扫描，并新增一次按账号加载全部分享文件视图的 `allFileViews`，同时追踪写入计数 `changeCount`（配合 SQLite `data_version`）避免无写入时重复查库。
- **修复 `LiveController` 节流与进度快路径**：延迟到真正刷新时才重建快照；`progress` 进度事件与纯内存状态变化复用已缓存的数据库视图引用、不触发 SQLite 查询；无数据库写入的周期性定时器跳过重建。
- **消除界面渲染与按键路径的全表重算**：
  - `TuiApp` 按实际依赖记忆化列表行、键值索引和暂停标记，用 `ref` 同步滚动偏移消除滚动时的二次渲染。
  - `buildRows` 单次解析相对路径，`format.ts` 对 `displayPath` 与 `truncateMiddle` 增加有界缓存。
  - `MainPanel` 只根据当前可见行决定是否运行旋转图标定时器；`run.tsx` 将 Ink `maxFps` 从 10 提高到 30 以降低按键到显示的延迟（`LiveController` 仍保持 100 ms 通知节流）。

## Capabilities

### New Capabilities
- 无

### Modified Capabilities
- `terminal-ui`: 新增大列表下界面与按键响应性、数据库增量刷新与节流约束。

## Impact

- `src/state/store.ts`
- `src/tui/live.ts`、`src/tui/app.tsx`、`src/tui/main-panel.tsx`、`src/tui/view-model.ts`、`src/tui/format.ts`、`src/tui/run.tsx`
- `tests/tui-live.test.ts`、`tests/state.test.ts`

## Out of Scope

- 不修改 SQLite 表结构版本号，不引入结构迁移。
- 不改变界面排版、配色、按键绑定或 100 列提示栏宽度。
