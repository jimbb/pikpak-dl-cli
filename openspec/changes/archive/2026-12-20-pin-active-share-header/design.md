## Context

主面板列表由 `buildRows` 按「目录分组行 → 分享行 → 文件行」扁平排列。分享行包含任务名、位置图标与各类状态汇总计数（`CountsText`）。此前 `MainPanel` 直接渲染 `rows.slice(offset, offset + listHeight)`，当一个分享包含超过一屏的文件且列表向下滚动（自动跟随或手动浏览）后，该分享行会滚出顶部。

## Goals / Non-Goals

**Goals:**
- 当用户在大型分享的文件列表中向下滚动时，始终把该分享的标题与队列/下载汇总行固定在列表首行，实时反映完成数、下载中、已转存、排队等计数。
- 无论自动跟随（`f`）开启还是关闭，吸顶都持续生效。
- 滚过分享首行进入吸顶状态时平滑衔接（无跳行、无重复渲染、无底行裁切），多分享场景下自动跟随当前所处分享切换吸顶目标。

**Non-Goals:**
- 不吸顶本地下载目录分组行（保持单行吸顶，最大化文件列表可视行数）。
- 不把吸顶分享行设为可选中项；向上滚回顶部时自动解除吸顶并选中真实的分享行。

## Decisions

### 决策 1：按选中文件所属分享判定吸顶 (`listViewport`)

在 `src/tui/view-model.ts` 新增纯函数 `listViewport(rows, previousOffset, selected, listHeight, lookahead, keyToIndex)`：
1. 先按完整 `listHeight` 计算基准偏移 `baseOffset`（保留首行分组露出的既有逻辑）。
2. 若 `listHeight >= 2` 且 `rows[selected]` 为文件行，经 `keyToIndex` 在 O(1) 内找到其所属分享行索引 `shareIndex`。
3. 当 `shareIndex < baseOffset`（所属分享行已滚出顶部）时：
   - 将该分享行作为 `pinned`；
   - 正文可视高度收敛为 `bodyHeight = listHeight - 1`；
   - 以 `bodyHeight` 重新调用 `scrollOffset(previousOffset, selected, bodyHeight, rows.length, lookahead)` 得到最终 `offset`。由于 `scrollOffset` 对窗口高度单调不增，数学上恒有 `offset >= baseOffset > shareIndex`，保证吸顶分享行绝不会在正文区重复出现，且选中项与前瞻行绝不会被挤出可视区。
4. 选中分享行本身、所属分享行仍在可视区内（`shareIndex >= baseOffset`），或列表高度不足 2 行（如展开日志加粘贴框覆盖层）时，`pinned` 为 `null`，保持原有 `listHeight` 渲染。

### 决策 2：独立于自动跟随开关，复用于手动与翻页浏览

- `listViewport` 不依赖 `autoScroll` 布尔值，因此在自动跟随开启、按 `f` 关闭或手动按 `↑`/`↓`/`PgUp`/`PgDn` 浏览同一大分享时，分享标题与计数始终吸顶。
- `PgUp` / `PgDn` 改用 `viewport.bodyHeight` 作为步长，避免翻页跳过被吸顶行占用的那一行。
- 吸顶行直接复用 `RowLine`（`selected={false}`，`animate={moving(pinned)}`），滚过分享首行进入吸顶时视觉无缝冻结在首行。

## Risks / Trade-offs

- [多分享短列表中选中后面其他分享] → 因为只在选中项是文件且其所属分享滚出顶部时吸顶，选中后续其他分享行时不会误把上方无关分享吸顶在顶部，也不会破坏既有小窗口滚动测试。
- [窗口极矮时吸顶占去唯一列表行] → `listHeight >= 2` 保护条件保证列表仅剩 1 行时优先显示选中文件本身。
