## Context

大文件夹场景同时考验三个层面：SQLite/HTTP 往返放大、Windows 下分段下载刷盘与连接慢启动、以及数百条任务下的 TUI 信息密度与筛选定位效率。同时用户希望可选择在文件校验交付后立刻自动清理云端中转副本，而不必等云盘写满触发等待。

## Goals / Non-Goals

**Goals:**
- 扫描大目录时每页只提交一次 SQLite 事务，不改变幂等重扫与异常回滚语义。
- 同分享连续转存复用有效 `pass_code_token` 与刚通过 `checkSource` 的来源核对，减少每文件 3 次 API 请求。
- 自动空间回收不再重复 `metadata` 核对，并在首份删除确认容量更新正常后批量删除剩余所需候选。
- 分段下载减少高速链路上的高频 `fsync`，并在健康账号上以 300 ms 间隔快速拉起连接。
- TUI 提供分享级剩余大小与 ETA、`v` 三态筛选、`e` 失败项直跳，以及持久化 `auto_release` 开关（交付后只删云端副本、保留列表完成记录）。

**Non-Goals:**
- 不批量合并 `POST /drive/v1/share/restore` 的 `file_ids`（保持 1:1 来源归属证明安全）。
- 不修改 SQLite schema 版本（`auto_release` 沿用已有 `config` 键值表）。
- 不改动既有设置项 0–6 的顺序，避免破坏既有按键习惯与测试。

## Decisions

### 决策 1：扫描分页单事务与转存授权缓存
- `scanShare` 将单页 `data.files` 的 `queueDirectory`/`mergeFile`/`scanIssue` 放进一次同步 `store.transaction()`，网络请求仍在事务外执行。
- `Restore` 维护内存 `grants: Map<string, { token, serverTime, expiresAt }>`（键含 `account + share.remoteId + share.secretRef`，TTL 5 分钟）。`checkSource` 返回已验证的 `{ grant, remoteTime }`，`ensure` 接收可选 `verified` 参数跳过二次 `share` + `file_info`；若使用缓存授权时收到访问/提取码/401/403 拒绝且尚未建立任务，立即清除缓存并重取一次。

### 决策 2：自动空间回收单遍核对 + 探针后批量删除
- `SpaceManager.ensure` 在第一遍遍历候选时记录已核对通过的最小前缀 `planned`，直接复用，不再做第二遍 `verify`。
- 为保留「容量同步延迟时不继续盲删」的安全语义：若 `planned.length > 1`，先删除 `planned[0]` 并经 `reconcile` 确认容量已反映；随后若仍不足 `needed`，对剩余 `planned.slice(1)` 按每批最多 `BATCH = 100` 发起一次 `batchDelete`，并用既有 `confirmReleased` + 单次容量核对等待释放生效。

### 决策 3：分段下载自适应刷盘与健康爬坡
- `ConnectionGate` 新增可选 `rampMs = 1000` 参数；`downloadSegmented` 在 `startConnections >= connections`（未曾限流降并发）时传入 `300`，否则传入 `1000`。
- `downloadSegmented` 的中间保存条件改为 `unsaved >= 16 MiB || (unsaved >= 4 MiB && now() - lastSaveAt >= 2500)`；分块完成与中断停止仍照常触发保存。

### 决策 4：交付后自动释放云端副本 (`auto_release`)
- 新增 `src/runtime/auto-release.ts`（配置键 `auto_release`，默认 `"0"`），支持 CLI `config --auto-release <on|off>`、会话命令 `setAutoRelease` 与设置页第 8 项（索引 7，`←→` 或 `Space`/`Enter` 切换）。
- 开启后，文件完成本地交付或开关刚切为开启时，引擎在后台经 `this.exclusive()` 收集 `store.candidates(account)`（与自动回收同一严格归属条件）中未在途、未释放的副本，调用 `space.releaseMany` 批量静默释放。**仅删除云端副本（`copyState = "deleted"`），保留已完成任务记录**，使列表完成进度与历史保持完整，位置图标从 `⧉` 自动变为 `▣`。

### 决策 5：TUI 分享剩余体积/ETA 与 `v` 筛选 / `e` 跳转失败
- `ShareCounts` 增加 `remainingBytes: bigint`（在 `buildRows` 记忆化周期内统计）。`MainPanel` 通过只遍历 `snapshot.progress`（O(并发数)）计算每个活跃分享的实时已下增量与聚合速度，在分享行尾部显示剩余体积与估算耗时。
- 主面板增加会话内筛选状态 `filter: "all" | "open" | "failed"`（默认 `"all"`），`v` 键循环切换；`buildRows` 按筛选过滤文件并隐藏无匹配项的分享，但保留可见分享的真实总计 `ShareCounts`。状态提示放在事件区上方分隔线（`v 筛选:全部  f 跟随:开  l 展开日志`），三语最宽组合在 60 列最小宽度下完整显示，底部 100 列按键行保持不变。
- `e` 键调用 `nextAttentionKey` 顺序定位下一条 `failed` / `needs_attention` 文件或扫描失败分享（支持回绕），自动暂停跟随、若所属分享被折叠则展开它；无失败项时在事件区给出提示。

## Risks / Trade-offs

- [缓存的 `pass_code_token` 提前过期] → 仅在内存保留 5 分钟且在 401/403/提取码错误时立即驱逐并自动重取一次。
- [60 列最小宽度下分隔线并排 3 项提示超宽] → 精简三语文案，保证在 60 列下 `room >= 8`，并用 `tui-i18n.test.tsx` 锁定全部 3 语 × 3 筛选状态。
- [设置页增至 8 项在 24 行高窗口挤出「关于」] → 7 行固定框架 + 8×2=16 行设置项 = 23 行 ≤ 24 行，并将 `gap` 阈值调至 `size.rows >= 31`。
