import { expect, test } from "bun:test";
import { fileStates, type FileState } from "../src/state/model";
import type { FileView, ShareView } from "../src/state/store";
import { buildRows, describeEvent, explain, fileLocation, fileLook, followTargetKey, knownReasons, listViewport, nextAttentionTarget, nextIncompleteKey, pauseExplanation, scrollOffset, locationMark, selectable, shareCounts, shareLocation, shareScanning, type ListRow } from "../src/tui/view-model";

const summary = (status: string, total: number, completed: number) => ({ status, total, completed, cancelled: 0, failed: 0, waiting: 0, active: total - completed, reason: null });
const share = (id: string, status: string, total: number, completed: number): ShareView =>
  ({ id, title: `分享${id}`, outputRoot: "/out", scanStatus: "complete", cancelled: false, lastError: null, summary: summary(status, total, completed), paused: false });
const file = (id: string, state: FileState, extra: Partial<FileView> = {}): FileView =>
  ({ id, shareId: "s_1", relativePath: JSON.stringify([{ id, name: "季" }, { id, name: `${id}.mkv` }]), size: 100n, state, retries: 0n, cancelled: false,
    lastError: null, checkpoint: 0n, copyState: null, paused: false, ...extra });

test("每种文件状态都有图标、色调与说明；取消、暂停与完成优先级正确", () => {
  for (const state of fileStates) {
    const look = fileLook(file("f", state), { userPaused: false });
    expect(look.icon.length).toBeGreaterThan(0); expect(look.label.length).toBeGreaterThan(0);
  }
  expect(fileLook(file("f", "completed", { cancelled: true }), { userPaused: true })).toMatchObject({ icon: "✓", tone: "done" });
  expect(fileLook(file("f", "ready", { cancelled: true }), { userPaused: false })).toMatchObject({ icon: "⊘", label: "已取消" });
  expect(fileLook(file("f", "downloading"), { userPaused: true })).toMatchObject({ icon: "⏸", tone: "warning", label: "已暂停" });
  expect(fileLook(file("f", "ready"), { userPaused: true })).toMatchObject({ icon: "·", label: "排队中" });
  expect(fileLook(file("f", "failed", { lastError: "url_refresh_exhausted" }), { userPaused: false })).toMatchObject({ icon: "✗", tone: "error" });
  expect(fileLook(file("f", "failed", { lastError: "url_refresh_exhausted" }), { userPaused: false }).label).toContain("下载地址");
  expect(fileLook(file("f", "waiting_space"), { userPaused: false })).toMatchObject({ icon: "⌛", tone: "warning", label: "等待云端空间" });
});

test("预先转存：已转存、等待下载的文件显示为已转存而不是转存中，队列暂停时不显示暂停，分享计数单列", () => {
  const saved = file("f", "awaiting_remote", { copyState: "retained" });
  expect(fileLook(saved, { userPaused: false })).toEqual({ icon: "·", tone: "cloud", label: "已转存，等待下载" });
  expect(fileLook(saved, { userPaused: true }).label).toBe("已转存，等待下载");
  expect(fileLook(file("f", "awaiting_remote"), { userPaused: false })).toMatchObject({ label: "等待转存完成", active: true });
  expect(fileLook(saved, { userPaused: false, sharePaused: true }).label).toBe("已暂停");
  const counts = shareCounts([saved, file("g", "awaiting_remote"), file("h", "ready")], false);
  expect(counts).toMatchObject({ saved: 1, transferring: 1, queued: 1, cloud: 1 });
  expect(describeEvent({ type: "presaving", id: "f" }, { file: () => "f.mkv", share: () => "分享" })?.text).toContain("f.mkv");
  expect(describeEvent({ type: "presaved", id: "f" }, { file: () => "f.mkv", share: () => "分享" })).toBeNull();
});

test("所有已知原因码与暂停原因都有专门的中文说明和建议", () => {
  for (const reason of knownReasons) {
    const explanation = explain(reason);
    expect(explanation.reason).not.toContain(reason); expect(explanation.advice.length).toBeGreaterThan(0);
  }
  expect(explain("something_new")).toEqual({ reason: "未知原因（something_new）", advice: "按 r 重试；仍失败时可以取消该任务。" });
  expect(explain(null).reason).toBe("");
  for (const reason of ["authentication", "permission", "local_space", "target_unavailable", "database", "traffic_quota"] as const) {
    const explanation = pauseExplanation({ reason, fileId: null });
    expect(explanation.reason.length).toBeGreaterThan(0); expect(explanation.advice.length).toBeGreaterThan(0);
  }
});

test("分组行：未完成展开、已完成折叠，用户折叠优先，计数区分各状态", () => {
  const shares = [share("s_1", "partial", 3, 1), share("s_2", "completed", 2, 2), share("s_3", "scanning", 0, 0)];
  const files = { s_1: [file("a", "completed"), file("b", "downloading"), file("c", "ready")], s_2: [file("d", "completed"), file("e", "completed")], s_3: [] };
  const rows = buildRows({ shares, files, expanded: {}, userPaused: false });
  const label = (row: ListRow) => row.kind === "group" ? `G:${row.path}:${row.shares}` : row.kind === "share" ? `S:${row.share.id}:${row.expanded}` : `F:${row.file.id}`;
  expect(rows.map(label)).toEqual(["G:/out:3", "S:s_1:true", "F:a", "F:b", "F:c", "S:s_2:false", "S:s_3:true"]);
  const fileRow = rows[2]!; expect(fileRow.kind === "file" && fileRow.name).toBe("a.mkv"); expect(fileRow.kind === "file" && fileRow.path).toBe("季/a.mkv");
  const folded = buildRows({ shares, files, expanded: { s_1: false, s_2: true }, userPaused: false });
  expect(folded.map(label)).toEqual(["G:/out:3", "S:s_1:false", "S:s_2:true", "F:d", "F:e", "S:s_3:true"]);
  // 按本地下载目录分组：目录按首次出现排列，组内保持原顺序；分组行不可选中。
  const elsewhere = { ...share("s_4", "completed", 0, 0), outputRoot: "/other" };
  const grouped = buildRows({ shares: [shares[0]!, elsewhere, shares[1]!], files: {}, expanded: {}, userPaused: false });
  expect(grouped.map(label)).toEqual(["G:/out:2", "S:s_1:true", "S:s_2:false", "G:/other:1", "S:s_4:false"]);
  expect(grouped.map(selectable)).toEqual([false, true, true, false, true]);
  expect(shareCounts(files.s_1, false)).toMatchObject({ total: 3, completed: 1, downloading: 1, queued: 1, paused: 0 });
  expect(shareCounts(files.s_1, true)).toMatchObject({ downloading: 0, paused: 1, queued: 1 });
  expect(shareCounts([file("x", "failed"), file("y", "waiting_space"), file("z", "ready", { cancelled: true }), file("w", "saving")], false))
    .toMatchObject({ failed: 1, waiting: 1, cancelled: 1, transferring: 1 });
});

test("滚动只在选中行离开可见区时移动，并随窗口高度和总数收敛；自动跟随支持底部前瞻行", () => {
  expect(scrollOffset(0, 3, 5, 20)).toBe(0);
  expect(scrollOffset(0, 5, 5, 20)).toBe(1);
  expect(scrollOffset(10, 4, 5, 20)).toBe(4);
  expect(scrollOffset(15, 19, 10, 20)).toBe(10);
  expect(scrollOffset(8, 2, 10, 5)).toBe(0);
  expect(scrollOffset(3, 0, 0, 5)).toBe(0);
  // 底部保留 2 行前瞻，并收敛在可见高度一半以内。
  expect(scrollOffset(0, 8, 10, 20, 2)).toBe(1);
  expect(scrollOffset(0, 19, 10, 20, 2)).toBe(10);
  expect(scrollOffset(0, 5, 5, 20, 10)).toBe(3);
  expect(scrollOffset(0, 2, 1, 5, 2)).toBe(2);
});

test("listViewport：大分享滚出顶部时吸顶分享行并用 listHeight - 1 滚动，无重复且不挤出选中与前瞻行", () => {
  const make = (prefix: string, shareId: string, count: number) =>
    Array.from({ length: count }, (_, index) => ({ ...file(`${prefix}_${index + 1}`, "ready"), shareId }));
  const shares = [share("s_1", "partial", 20, 5), share("s_2", "partial", 20, 0)];
  const rows = buildRows({ shares, files: { s_1: make("a", "s_1", 20), s_2: make("b", "s_2", 20) }, expanded: {}, userPaused: false });
  const keyToIndex = new Map(rows.map((row, index) => [row.key, index]));
  // 索引：0=group, 1=S:s_1, 2..21=a_1..a_20, 22=S:s_2, 23..42=b_1..b_20
  // 未滚过 S:s_1 时不吸顶。
  expect(listViewport(rows, 0, 2, 10, 0, keyToIndex)).toEqual({ offset: 0, pinned: null, bodyHeight: 10 });
  // S:s_1 刚好在首行（offset=1）时不吸顶，避免重复显示。
  expect(listViewport(rows, 0, 10, 10, 0, keyToIndex)).toEqual({ offset: 1, pinned: null, bodyHeight: 10 });
  // 再向下 1 行（selected=11）：S:s_1 滚出顶部后吸顶，bodyHeight=9，offset 平滑推进到 3（仍包含 selected=11）。
  const entering = listViewport(rows, 1, 11, 10, 0, keyToIndex);
  expect(entering.pinned?.key).toBe("s:s_1");
  expect(entering.bodyHeight).toBe(9);
  expect(entering.offset).toBe(3);
  expect(entering.offset + entering.bodyHeight).toBeGreaterThan(11);
  // 带 2 行前瞻自动跟随到 a_15（index 16）：吸顶 S:s_1 且前瞻行 17、18 仍在正文可视区内。
  const following = listViewport(rows, 0, 16, 10, 2, keyToIndex);
  expect(following.pinned?.key).toBe("s:s_1");
  expect(following.bodyHeight).toBe(9);
  expect(following.offset + following.bodyHeight - 1).toBeGreaterThanOrEqual(18);
  // 向上回到 S:s_1 时取消吸顶并露出分组行。
  expect(listViewport(rows, 3, 1, 10, 0, keyToIndex)).toEqual({ offset: 0, pinned: null, bodyHeight: 10 });
  // 滚入第二个大分享：S:s_2 仍在屏内时不吸顶，滚过 S:s_2 后吸顶切换为 S:s_2。
  expect(listViewport(rows, 15, 24, 10, 0, keyToIndex).pinned).toBeNull();
  const second = listViewport(rows, 22, 35, 10, 0, keyToIndex);
  expect(second.pinned?.key).toBe("s:s_2");
  expect(second.offset).toBeGreaterThan(22);
  // 列表高度不足 2 行时不吸顶，把唯一一行留给选中文件。
  expect(listViewport(rows, 10, 16, 1, 0, keyToIndex)).toEqual({ offset: 16, pinned: null, bodyHeight: 1 });
});

test("followTargetKey 与 nextIncompleteKey：下载与核对优先于后台预转存，暂停时不主动移动，手动开启支持兜底", () => {
  const shares = [share("s_1", "partial", 5, 1), share("s_2", "scanning", 0, 0)];
  shares[1] = { ...shares[1]!, scanStatus: "active" };
  const files = {
    s_1: [
      file("f_1", "completed"),
      file("f_2", "downloading"),
      file("f_3", "awaiting_remote", { copyState: "retained" }),
      file("f_4", "saving"),
      file("f_5", "ready"),
    ],
    s_2: [],
  };
  const rows = buildRows({ shares, files, expanded: {}, userPaused: false });
  const running = { userPaused: false, systemPause: null, stopping: false };
  // 下载中文件优先于后台预先转存；有实时进度时优先。
  expect(followTargetKey(rows, {}, running)).toBe("f:f_2");
  expect(followTargetKey(rows, { f_2: { bytes: 10n } }, running)).toBe("f:f_2");
  // f_2 完成后，队列前方的已转存待下载文件 f_3 优先于靠后的预转存 f_4，避免焦点闪跳。
  const afterDone = buildRows({ shares, files: { ...files, s_1: files.s_1.map(item => item.id === "f_2" ? { ...item, state: "completed" as const } : item) }, expanded: {}, userPaused: false });
  expect(followTargetKey(afterDone, {}, running)).toBe("f:f_3");
  // 暂停或停止时不主动移动；用户手动按 f（fallback: true）时仍跳到目标。
  expect(followTargetKey(rows, { f_2: { bytes: 10n } }, { userPaused: true, systemPause: null, stopping: false })).toBeNull();
  expect(followTargetKey(rows, { f_2: { bytes: 10n } }, { userPaused: true, systemPause: null, stopping: false, fallback: true })).toBe("f:f_2");
  expect(followTargetKey(rows, {}, { userPaused: false, systemPause: { reason: "local_space", fileId: null }, stopping: false })).toBeNull();
  // 折叠中的分享有下载中文件时退回分享行而不强行展开。
  const collapsed = buildRows({ shares, files, expanded: { s_1: false }, userPaused: false });
  expect(followTargetKey(collapsed, {}, running)).toBe("s:s_1");
  // 无活动文件时自动返回 null，fallback 依次退回未完成文件与扫描中分享。
  const idleRows = buildRows({ shares, files: { s_1: [file("f_1", "completed"), file("f_5", "ready")], s_2: [] }, expanded: {}, userPaused: false });
  expect(followTargetKey(idleRows, {}, running)).toBeNull();
  expect(followTargetKey(idleRows, {}, { ...running, fallback: true })).toBe("f:f_5");
  const scanOnly = buildRows({ shares: [shares[1]!], files: { s_2: [] }, expanded: {}, userPaused: false });
  expect(followTargetKey(scanOnly, {}, { ...running, fallback: true })).toBe("s:s_2");
  // nextIncompleteKey 跳过已完成、已取消与已暂停项并支持回绕。
  const mixRows = buildRows({
    shares: [share("s_1", "partial", 4, 2)],
    files: { s_1: [file("a", "ready"), file("b", "completed"), file("c", "ready", { paused: true }), file("d", "ready", { cancelled: true })] },
    expanded: {}, userPaused: false,
  });
  expect(nextIncompleteKey(mixRows, 3)).toBe("f:a");
  expect(nextIncompleteKey(buildRows({ shares: [share("s_1", "completed", 1, 1)], files: { s_1: [file("b", "completed")] }, expanded: { s_1: true }, userPaused: false }), 2)).toBeNull();
});

test("事件区描述使用名称而非内部 ID，进度事件不进入事件区", () => {
  const names = { share: (id: string) => id === "s_1" ? "某某合集" : null, file: (id: string) => id === "f_1" ? "episode01.mkv" : null };
  expect(describeEvent({ type: "completed", id: "f_1" }, names)).toEqual({ icon: "✓", tone: "done", text: "episode01.mkv 校验通过，已完成" });
  expect(describeEvent({ type: "scanned", id: "s_1", count: 3 }, names)?.text).toBe("「某某合集」扫描完成：3 个文件");
  expect(describeEvent({ type: "received", id: "s_1" }, names)?.text).toBe("已接收分享「某某合集」");
  expect(describeEvent({ type: "file_waiting", id: "f_1", reason: "network_failure" }, names)?.text).toContain("episode01.mkv");
  expect(describeEvent({ type: "paused", reason: "authentication" }, names)).toMatchObject({ icon: "⏸", tone: "warning" });
  expect(describeEvent({ type: "command", reason: "pauseQueue" }, names)?.text).toBe("队列已暂停");
  expect(describeEvent({ type: "command_failed", reason: "output_unavailable" }, names)).toMatchObject({ icon: "✗", tone: "error" });
  expect(describeEvent({ type: "progress", id: "f_1", bytes: 1n, size: 2n }, names)).toBe(null);
  expect(describeEvent({ type: "completed", id: "f_unknown" }, names)?.text).toContain("f_unknown");
});

test("释放云端副本的事件描述：已释放、已不存在、未释放、被拒绝、失败与命令", () => {
  const names = { share: (id: string) => id === "s_1" ? "某某合集" : null, file: (id: string) => id === "f_1" ? "episode01.mkv" : null };
  expect(describeEvent({ type: "copy_released", id: "f_1", bytes: 412n * 1048576n }, names)).toEqual({ icon: "♻", tone: "done", text: "episode01.mkv 的云端副本已释放（412 MB）" });
  expect(describeEvent({ type: "copy_missing", id: "f_1" }, names)?.text).toBe("episode01.mkv 的云端副本已不在云盘中，记录已更新");
  expect(describeEvent({ type: "copy_release_skipped", id: "f_1", reason: "copy_changed" }, names)?.text).toBe("episode01.mkv 的云端副本未释放：云端副本已被改动，已改为受保护，不会删除");
  expect(describeEvent({ type: "copy_release_denied", id: "f_1", reason: "permission_denied" }, names)).toEqual({ icon: "✗", tone: "error",
    text: "episode01.mkv 的云端副本未能释放：PikPak 拒绝了删除请求，副本保留（permission_denied）" });
  expect(describeEvent({ type: "copy_release_denied", id: "f_1", reason: "has space" }, names)?.text).toBe("episode01.mkv 的云端副本未能释放：PikPak 拒绝了删除请求，副本保留");
  expect(describeEvent({ type: "copy_release_failed", id: "f_1", reason: "rate_limited" }, names)?.text).toBe("episode01.mkv 的云端副本释放失败：请求过于频繁，PikPak 暂时限流");
  expect(describeEvent({ type: "command", reason: "releaseCopy", id: "s_1", count: 2 }, names)?.text).toBe("正在释放 分享「某某合集」 的 2 个云端副本");
  for (const reason of ["copy_absent", "copy_in_use", "copy_not_owned", "copy_changed", "release_denied"]) expect(explain(reason).reason).not.toContain("未知原因");
});

test("任务位置：已完成看本地文件是否仍在，未完成看断点；云端看最近一份副本；分享计数", () => {
  const done = file("a", "completed"), partial = file("b", "downloading", { checkpoint: 10n, copyState: "retained" }), fresh = file("c", "ready");
  expect(fileLocation(done)).toEqual({ local: "full", cloud: false });
  expect(fileLocation(done, true)).toEqual({ local: "missing", cloud: false });
  expect(fileLocation(partial)).toEqual({ local: "partial", cloud: true });
  expect(fileLocation(fresh)).toEqual({ local: null, cloud: false });
  expect(fileLook(done, { userPaused: false, missing: true })).toEqual({ icon: "✓", tone: "warning", label: "已完成 · 本地文件已不在" });
  expect(fileLook(done, { userPaused: false })).toEqual({ icon: "✓", tone: "done", label: "已完成" });
  expect(fileLook(done, { userPaused: false, releasing: true })).toEqual({ icon: "♻", tone: "transfer", label: "释放中", active: true });
  expect(fileLook({ ...done, lastError: "existing_skipped" }, { userPaused: false })).toEqual({ icon: "✓", tone: "done", label: "已存在，跳过" });
  expect(fileLook({ ...done, lastError: "existing_skipped" }, { userPaused: false, missing: true }).label).toContain("本地文件已不在");
  expect(describeEvent({ type: "existing_skipped", id: "a" }, { share: () => null, file: () => "a.mkv" })?.text).toBe("a.mkv 已存在，已跳过");
  expect(describeEvent({ type: "command", reason: "setExistingFiles", mode: "skip-checksum" }, { share: () => null, file: () => null })?.text).toBe("同名文件处理方式：校验相同跳过");
  expect(shareCounts([done, partial], false, false, new Set(), new Set(["a"]))).toMatchObject({ releasing: 1, completed: 1 });
  for (const state of ["retained", "deleting", "protected"] as const) expect(fileLocation({ ...done, copyState: state }).cloud).toBe(true);
  expect(fileLocation({ ...done, copyState: "deleted" }).cloud).toBe(false);
  expect(shareCounts([done, partial, fresh, { ...done, id: "d", copyState: "retained" }], false, false, new Set(["a"]))).toMatchObject({ cloud: 2, missing: 1, local: 1, partial: 1 });
  expect(shareLocation(shareCounts([done], false))).toEqual({ local: "full", cloud: false });
  expect(shareLocation(shareCounts([partial, fresh], false))).toEqual({ local: "partial", cloud: true });
  expect(shareLocation(shareCounts([fresh], false))).toEqual({ local: null, cloud: false });
  // 每行一个图标：▣ 只在本地（只有部分数据时为灰色），⧉ 两处都有，☁ 只在云端，都不在时没有图标。
  expect(locationMark({ local: "full", cloud: true })).toEqual({ mark: "⧉", tone: "active" });
  expect(locationMark({ local: "full", cloud: false })).toEqual({ mark: "▣", tone: "done" });
  expect(locationMark({ local: "missing", cloud: true })).toEqual({ mark: "☁", tone: "cloud" });
  expect(locationMark({ local: "partial", cloud: true })).toEqual({ mark: "☁", tone: "cloud" });
  expect(locationMark({ local: "partial", cloud: false })).toEqual({ mark: "▣", tone: "muted" });
  expect(locationMark({ local: "missing", cloud: false })).toBe(null); expect(locationMark({ local: null, cloud: false })).toBe(null);
  const rows = buildRows({ shares: [share("s_1", "partial", 2, 1)], files: { s_1: [done, partial] }, expanded: {}, userPaused: false, missing: new Set(["a"]) });
  expect(rows.flatMap(row => row.kind === "file" ? [row.location] : [])).toEqual([{ local: "missing", cloud: false }, { local: "partial", cloud: true }]);
});

test("删除任务记录的事件描述", () => {
  const names = { share: (id: string) => id === "s_1" ? "某某合集" : null, file: (id: string) => id === "f_1" ? "episode01.mkv" : null };
  expect(describeEvent({ type: "copy_released", id: "f_1", bytes: 412n * 1048576n, reason: "removed" }, names)?.text).toBe("episode01.mkv 的云端副本已释放（412 MB），任务记录已删除");
  expect(describeEvent({ type: "copy_missing", id: "f_1", reason: "removed" }, names)?.text).toBe("episode01.mkv 的云端副本已不在云盘中，任务记录已删除");
  expect(describeEvent({ type: "task_removed", id: "f_1" }, names)?.text).toBe("episode01.mkv 的任务记录已删除，本地文件保留");
  expect(describeEvent({ type: "share_removed", id: "s_1" }, names)?.text).toBe("分享「某某合集」的任务都已删除，已从列表移除");
  expect(describeEvent({ type: "command", reason: "releaseAll", count: 3 }, names)?.text).toBe("正在释放已完成与已取消任务的 3 个云端副本");
  expect(describeEvent({ type: "command", reason: "releaseAll", count: 0, size: 2n }, names)?.text).toBe("正在删除 2 个已完成或已取消任务的记录");
  expect(describeEvent({ type: "command", reason: "releaseCopy", id: "f_1", count: 0, size: 1n }, names)?.text).toBe("正在删除 episode01.mkv 的任务记录");
});

test("shareScanning：已取消或已暂停的分享不视为扫描中", () => {
  expect(shareScanning({ scanStatus: "pending", cancelled: false, paused: false })).toBe(true);
  expect(shareScanning({ scanStatus: "active", cancelled: false, paused: false })).toBe(true);
  expect(shareScanning({ scanStatus: "pending", cancelled: true, paused: false })).toBe(false);
  expect(shareScanning({ scanStatus: "active", cancelled: true, paused: false })).toBe(false);
  expect(shareScanning({ scanStatus: "active", cancelled: false, paused: true })).toBe(false);
  expect(shareScanning({ scanStatus: "complete", cancelled: false, paused: false })).toBe(false);
});

test("剩余体积、列表筛选（open/failed）与 nextAttentionTarget 失败项跳转", () => {
  const s1 = share("s_1", "partial", 3, 1);
  const s2 = share("s_2", "completed", 1, 1);
  const s3 = { ...share("s_3", "partial", 0, 0), scanStatus: "failed" as const, lastError: "share_unavailable" };
  const files = {
    s_1: [file("a", "completed", { size: 500n }), file("b", "downloading", { size: 400n, checkpoint: 150n }), file("c", "failed", { size: 300n })],
    s_2: [file("d", "completed", { size: 200n })],
    s_3: [],
  };
  // remainingBytes 扣除已完成项与断点，保留未完成待下载字节。
  expect(shareCounts(files.s_1, false).remainingBytes).toBe(550n);
  expect(shareCounts(files.s_2, false).remainingBytes).toBe(0n);
  // open 筛选隐藏已完成文件与已完成分享，同时在分享行保留真实总计（1/3 完成）。
  const openRows = buildRows({ shares: [s1, s2, s3], files, expanded: {}, userPaused: false, filter: "open" });
  expect(openRows.map(r => r.key)).toEqual(["g:/out", "s:s_1", "f:b", "f:c", "s:s_3"]);
  const s1Row = openRows.find(r => r.key === "s:s_1");
  expect(s1Row?.kind === "share" && s1Row.counts.completed === 1 && s1Row.counts.total === 3).toBe(true);
  // failed 筛选仅显示失败/等待文件与扫描失败分享。
  const failedRows = buildRows({ shares: [s1, s2, s3], files, expanded: {}, userPaused: false, filter: "failed" });
  expect(failedRows.map(r => r.key)).toEqual(["g:/out", "s:s_1", "f:c", "s:s_3"]);
  // nextAttentionTarget 按顺序在失败文件与扫描失败分享间循环并支持回绕。
  expect(nextAttentionTarget([s1, s2, s3], files, "f:a")).toEqual({ key: "f:c", expandShareId: "s_1" });
  expect(nextAttentionTarget([s1, s2, s3], files, "f:c")).toEqual({ key: "s:s_3" });
  expect(nextAttentionTarget([s1, s2, s3], files, "s:s_3")).toEqual({ key: "f:c", expandShareId: "s_1" });
  expect(nextAttentionTarget([s2], { s_2: files.s_2 }, null)).toBeNull();
  expect(describeEvent({ type: "command", reason: "setAutoRelease", mode: "on" }, { share: () => null, file: () => null })?.text).toBe("已开启交付后自动释放云端副本");
});
