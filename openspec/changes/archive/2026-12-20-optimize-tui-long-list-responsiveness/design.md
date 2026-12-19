## Context

基准测试显示在 2,000 个文件及对应副本的 SQLite 任务库中，单次 `Store.fileViews` 耗时约 340 ms；而 `LiveController` 每次进度更新与周期刷新都会同步重建快照，导致主线程被 SQLite 与全量行构建占满，方向键和快捷键输入明显滞后。

## Goals / Non-Goals

- Goals:
  - 将大列表（数千文件）下的文件视图查询从 `O(N × M)` 降为 `O(N + M)`，且无需升级数据库结构版本。
  - 进度更新与无写入的周期刷新不访问 SQLite、不重建列表行。
  - 方向键/翻页滚动做到 `O(1)` 选中定位、单次渲染与低帧延迟（30 fps 上限）。
- Non-Goals:
  - 不改变现有 `LiveController` 对外 100 ms 合并通知节奏（保证既有节流测试语义不变）。
  - 不改变 `fileViews` 与 `buildRows` 的输出数据与排序。

## Decisions

### 决策 1：以线性查询替代 `fileViews` 相关子查询

- `Store.fileViews` 与新增的 `Store.allFileViews` 改用 `LEFT JOIN deliveries` 读取断点与区间，并通过一次按 `o.created_at DESC, c.id DESC` 排序的 `copy_references JOIN copies JOIN operations` 查询构建 `Map<fileId, copyState>`，在保持语义完全一致的前提下将 2,000 文件耗时从 ~340 ms 降至 ~15 ms，无需改动表结构。
- `Store` 在 `run()` 中自增 `writes` 并暴露 `version()`（结合 `writes` 与 `PRAGMA data_version`），使 `LiveController` 能在数据库无变化时零查询跳过重建。

### 决策 2：`LiveController` 延迟构建与数据库视图复用

- `LiveController` 缓存最近一次从 SQLite 读取的 `dbCache`（含 `shares`、`files`、`userPaused`、`systemPause`、配置项）及稳定引用的 `releasingSet`。
- `schedule(dbChanged)` 仅记录脏标记；若 `flushTimer` 已存在则立即返回，不再在节流窗口内反复调用 `build()`。
- `progress`、`quota`、`localFree`、`account`、`note` 等纯内存更新复用 `dbCache` 引用，不查询 SQLite，也不破坏下游 `useMemo` 依赖。

### 决策 3：消除 `TuiApp` 与 `MainPanel` 的每键全表扫描

- `TuiApp` 仅在 `shares`、`files`、`expanded`、`userPaused`、`localMissing`、`releasing` 变化时重建 `rows`，并记忆化 `keyToIndex` 与 `anyPaused`；滚动偏移改由 `useRef` 保持，消除每次越界滚动触发的 `useEffect` 二次渲染。
- `format.ts` 对 `displayPath` 与 `truncateMiddle` 添加有界缓存（上限 4096 条）；`buildRows` 单次调用 `displayPath` 并直接取末段作为 `name`。
- `MainPanel` 仅对当前可见切片 `rows.slice(offset, offset + listHeight)` 判断 `useSpinner` 是否需要启动。
- `run.tsx` 将 Ink `maxFps` 从 10 调至 30，按键响应延迟从最高 100 ms 降至约 33 ms，而后台进度刷新仍由 `LiveController` 限制在 ≤10 次/秒。

## Risks / Trade-offs

- **缓存边界**：`displayPath` 与 `truncateMiddle` 的内存缓存均为纯函数映射且设置 4096 条上限，超限时清空，无内存泄漏风险。
- **外部写库检测**：`Store.version()` 同时组合实例写计数与 SQLite `PRAGMA data_version`，兼顾同实例写入与其他连接写入场景。
