## Why

在处理包含数百至数千个文件的大分享文件夹时，当前实现仍有两类明显短板：
1. **底层吞吐与 API 往返开销**：扫描时每文件单独提交 SQLite 事务（千文件即千次 fsync）；转存前 `checkSource` 与 `ensure` 对同一文件重复请求 `/drive/v1/share` 和 `/drive/v1/share/file_info`；空间自动回收对候选副本做两遍远端元数据核对且逐个删除；分段下载高速连接下每 4 MiB 就调用一次 `fsync` 且每个文件固定每秒慢启动 1 个连接。
2. **大列表交互效率**：分享行仅显示文件个数、看不到剩余总大小与预计时间；数百条已完成记录夹杂少量失败项时难以快速筛查或跳到失败任务；且默认只在云盘满时懒回收，缺少交付校验完成后自动清理云端副本的可选开关。

## What Changes

### 一、底层性能优化
- **扫描分页事务合并**（`src/pikpak/shares.ts`）：每页最多 100 条远端条目在单次 `store.transaction()` 中入库，大幅减少大目录扫描时的 SQLite fsync 次数。
- **转存授权缓存与来源复用**（`src/pikpak/restore.ts`、`src/runtime/engine.ts`）：在 `Restore` 内按 `(account, share, secretRef)` 缓存短期 `pass_code_token`（5 分钟 TTL，遇访问拒绝自动失效重取），并把 `checkSource` 校验后的授权与时间传给 `ensure` 复用，消除每文件 3 次重复 HTTP 请求。
- **自动回收单遍核对与批量删除**（`src/pikpak/space.ts`）：`SpaceManager.ensure` 保留首遍核对通过的候选前缀不再二次 `metadata` 查询；需回收多份副本时先以最旧一份验证云盘容量同步正常，再对其余候选按每批最多 100 份执行一次 `batchDelete`。
- **分段下载自适应刷盘与健康快速爬坡**（`src/download/segmented.ts`、`src/download/chunks.ts`）：分段下载中间检查点改为时间+字节自适应（满 16 MiB 或满 4 MiB 且距上次保存 ≥2.5 秒，分块完成仍立即保存并入前缀）；账号未受限流降速时将连接慢启动间隔缩短至 300 ms，受限时回退 1000 ms。

### 二、大文件夹界面与清理体验增强
- **分享行剩余体积与预计耗时**（`src/tui/view-model.ts`、`src/tui/main-panel.tsx`、`src/tui/app.tsx`）：在分享行（含吸顶行）展示未完成文件的实时剩余体积，并在该分享存在下载速度且未暂停时显示预计剩余时间；实时进度扣减仅遍历活跃下载项（O(并发数)）。
- **列表筛选 `v` 与失败跳转 `e`**（`src/tui/view-model.ts`、`src/tui/app.tsx`、`src/tui/main-panel.tsx`）：主面板支持 `v` 循环切换「全部 / 未完成 / 失败与等待」筛选（保留分享汇总计数，隐藏无关文件），并在事件区上方分隔线与 `f`、`l` 并排显示；支持 `e` 直接跳转到下一条失败、需核对或扫描失败任务（自动暂停跟随并展开折叠分享）。
- **交付后自动释放云端副本开关**（`src/runtime/auto-release.ts`、`src/runtime/engine.ts`、`src/runtime/session.ts`、`src/cli.ts`、`src/tui/pages.tsx`）：新增持久化配置 `auto_release`（默认关闭，支持 `config --auto-release <on|off>` 与设置页第 8 项开关）。开启后文件完成本地交付时在后台以云端锁批量安全释放已校验的云端副本（保留已完成任务记录与列表汇总，图标从 `⧉` 变为 `▣`）。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `share-downloads`: 扫描分页单事务入库、转存授权缓存与来源复用、分段下载自适应刷盘与健康快速爬坡。
- `cloud-space-reclamation`: 自动回收单遍核对与探针后批量删除；新增交付完成后可选自动释放云端副本模式。
- `terminal-ui`: 分享行剩余大小与 ETA、`v` 筛选与 `e` 跳转失败任务、设置页自动释放云端副本开关。

## Impact

- `src/pikpak/shares.ts`, `src/pikpak/restore.ts`, `src/pikpak/space.ts`
- `src/download/chunks.ts`, `src/download/segmented.ts`
- `src/runtime/auto-release.ts` (new), `src/runtime/engine.ts`, `src/runtime/session.ts`, `src/cli.ts`
- `src/tui/controller.ts`, `src/tui/live.ts`, `src/tui/view-model.ts`, `src/tui/app.tsx`, `src/tui/main-panel.tsx`, `src/tui/pages.tsx`
- `src/i18n/messages/{zh-CN,en,ja}.ts`, `README.md`, `README.en.md`, `README.ja.md`
- `tests/` 相关单元测试与界面测试
