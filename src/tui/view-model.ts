import type { FileState, Pause, PauseReason } from "../state/model";
import type { FileView, ShareView } from "../state/store";
import type { RuntimeEvent } from "../runtime/engine";
import type { Tone } from "./theme";
import { displayPath, formatBytes } from "./format";
import { locale, messagesFor, t, type Messages } from "../i18n";
import { LOCALE_NAMES } from "../i18n/locale";

// active：执行器正在处理该状态的文件，界面以动态图标表示。
export type Look = { icon: string; tone: Tone; label: string; active?: boolean };
export type Explanation = { reason: string; advice: string };

// 图标与色调；状态文字按当前语言读取（add-multilingual-ui 决策 5）。
const stateLooks: Record<FileState, Omit<Look, "label">> = {
  discovered: { icon: "·", tone: "muted" }, ready: { icon: "·", tone: "muted" },
  saving: { icon: "⇡", tone: "transfer", active: true }, awaiting_remote: { icon: "⇡", tone: "transfer", active: true },
  downloading: { icon: "↓", tone: "active", active: true }, verifying: { icon: "⟳", tone: "active", active: true },
  publishing: { icon: "↓", tone: "active", active: true }, completed: { icon: "✓", tone: "done" },
  waiting_space: { icon: "⌛", tone: "warning" }, retry_wait: { icon: "⌛", tone: "warning" },
  failed: { icon: "✗", tone: "error" }, reconciling: { icon: "⟳", tone: "warning" },
  needs_attention: { icon: "✗", tone: "error" },
};
const stateLook = (state: FileState): Look => ({ ...stateLooks[state], label: t().states[state] });
const inProgress: readonly FileState[] = ["saving", "awaiting_remote", "downloading", "verifying", "publishing"];
// 已预先转存、等待下载（presave-on-intake 决策 4）：转存已完成，云盘中有保留的副本，文件还没开始下载。
const savedWaiting = (file: Pick<FileView, "state" | "copyState">) => file.state === "awaiting_remote" && file.copyState === "retained";

type Reason = keyof Messages["reasons"];
const aliases: Record<string, Reason> = { share_access_required: "access_required", waiting_space: "cloud_space",
  operation_needs_reconciliation: "needs_reconciliation", login_required: "authorization_failed", database: "state_unavailable", credentials: "credentials_unavailable" };
export const knownReasons: readonly string[] = [...Object.keys(messagesFor("zh-CN").reasons), ...Object.keys(aliases)];

export function explain(reason: string | null): Explanation {
  if (!reason) return { reason: "", advice: "" };
  const reasons: Record<string, Explanation> = t().reasons;
  return reasons[aliases[reason] ?? reason] ?? t().unknownReason(reason);
}
export const pauseExplanation = (pause: Pause): Explanation => t().pauses[pause.reason];

// 分享扫描的状态（fix-share-pass-code-waiting 决策 3、4）：已取消或暂停的分享不算扫描中；扫描失败且原因是提取码时可以按 Enter 补填。
export const shareScanning = (share: Pick<ShareView, "scanStatus" | "cancelled" | "paused">) =>
  !share.cancelled && !share.paused && (share.scanStatus === "pending" || share.scanStatus === "active");
const passCodeReasons: readonly string[] = ["pass_code_missing", "pass_code_wrong", "access_required"];
export const needsPassCode = (share: Pick<ShareView, "scanStatus" | "lastError" | "cancelled">) =>
  !share.cancelled && share.scanStatus === "failed" && passCodeReasons.includes(share.lastError ?? "");

// 完成优先于取消，取消优先于暂停；失败与等待附带原因。
export function fileLook(file: FileView, options: { userPaused: boolean; sharePaused?: boolean; missing?: boolean; releasing?: boolean }): Look {
  // 正在释放云端副本的文件优先显示“释放中”，带动态图标。
  if (options.releasing) return { icon: "♻", tone: "transfer", label: t().looks.releasing, active: true };
  // 已完成但交付的本地文件已不在：行尾没有本地图标，状态写明原因。
  if (file.state === "completed") {
    if (options.missing) return { ...stateLooks.completed, tone: "warning", label: t().looks.completedMissing };
    if (file.lastError === "existing_skipped") return { icon: "✓", tone: "done", label: t().looks.existingSkipped };
    return stateLook("completed");
  }
  if (file.cancelled) return { icon: "⊘", tone: "muted", label: t().looks.cancelled };
  if (file.paused || options.sharePaused) return { icon: "⏸", tone: "warning", label: t().looks.paused };
  if (savedWaiting(file)) return { icon: "·", tone: "cloud", label: t().looks.saved };
  if (options.userPaused && inProgress.includes(file.state)) return { icon: "⏸", tone: "warning", label: t().looks.paused };
  const look = stateLook(file.state);
  if (file.lastError && ["failed", "needs_attention", "retry_wait"].includes(file.state)) return { ...look, label: `${look.label} · ${explain(file.lastError).reason}` };
  return look;
}

// 任务位置（add-task-controls 决策 6）：本地格为已完成且文件存在、已完成但文件已不存在、未完成但有断点数据，或没有本地数据；
// 云端格表示最近一份副本仍在云盘中（保留中、删除中或受保护）。
export type Location = { local: "full" | "missing" | "partial" | null; cloud: boolean };
export function fileLocation(file: FileView, missing = false): Location {
  const local = file.state === "completed" ? (missing ? "missing" : "full") : file.checkpoint > 0n ? "partial" : null;
  return { local, cloud: file.copyState !== null && file.copyState !== "deleted" };
}

export type ShareCounts = { total: number; completed: number; downloading: number; transferring: number; saved: number; queued: number; paused: number; failed: number; waiting: number; cancelled: number;
  local: number; partial: number; cloud: number; missing: number; releasing: number; remainingBytes: bigint };
// 位置图标（add-task-controls 决策 6）：每行只用一个单宽文本符号（不用 emoji）。
// ▣ 只在本地（绿色；只有下载了一部分的数据、云端也没有副本时为灰色），⧉ 本地与云端都有（青色），☁ 只在云端（淡蓝色，含下载中的文件），都不在时留空。
export const LOCATION_MARKS = { local: "\u25a3", both: "\u29c9", cloud: "\u2601" } as const;
export function locationMark(location: Location): { mark: string; tone: Tone } | null {
  const local = location.local === "full";
  if (local && location.cloud) return { mark: LOCATION_MARKS.both, tone: "active" };
  if (local) return { mark: LOCATION_MARKS.local, tone: "done" };
  if (location.cloud) return { mark: LOCATION_MARKS.cloud, tone: "cloud" };
  if (location.local === "partial") return { mark: LOCATION_MARKS.local, tone: "muted" };
  return null;
}
// 分享的位置：有已完成且在本地的文件即为本地，否则有下载了一部分的文件即为部分；有文件在云端即为云端。
export const shareLocation = (counts: ShareCounts): Location => ({ local: counts.local ? "full" : counts.partial ? "partial" : null, cloud: counts.cloud > 0 });
export function shareCounts(files: FileView[], userPaused: boolean, sharePaused = false, missing: ReadonlySet<string> = new Set(), releasing: ReadonlySet<string> = new Set()): ShareCounts {
  const counts: ShareCounts = { total: files.length, completed: 0, downloading: 0, transferring: 0, saved: 0, queued: 0, paused: 0, failed: 0, waiting: 0, cancelled: 0,
    local: 0, partial: 0, cloud: 0, missing: 0, releasing: 0, remainingBytes: 0n };
  for (const file of files) {
    if (releasing.has(file.id)) counts.releasing++;
    const location = fileLocation(file, missing.has(file.id));
    if (location.cloud) counts.cloud++;
    if (location.local) counts[location.local === "full" ? "local" : location.local]++;
    if (file.state === "completed") counts.completed++;
    else if (file.cancelled) counts.cancelled++;
    else {
      if (file.size > file.checkpoint) counts.remainingBytes += file.size - file.checkpoint;
      if (file.paused || sharePaused) counts.paused++;
      else if (savedWaiting(file)) counts.saved++;
      else if (inProgress.includes(file.state)) {
        if (userPaused) counts.paused++;
        else if (file.state === "saving" || file.state === "awaiting_remote") counts.transferring++;
        else counts.downloading++;
      } else if (file.state === "discovered" || file.state === "ready") counts.queued++;
      else if (file.state === "failed" || file.state === "needs_attention") counts.failed++;
      else counts.waiting++;
    }
  }
  return counts;
}

export const TASK_FILTERS = ["all", "open", "failed"] as const;
export type TaskFilter = typeof TASK_FILTERS[number];
const failedFilterStates: ReadonlySet<FileState> = new Set(["failed", "needs_attention", "waiting_space", "retry_wait"]);
const fileMatchesFilter = (file: FileView, filter: TaskFilter): boolean =>
  filter === "all" ? true
  : filter === "open" ? file.state !== "completed" && !file.cancelled
  : !file.cancelled && failedFilterStates.has(file.state);
const shareMatchesFilter = (share: ShareView, counts: ShareCounts, filter: TaskFilter): boolean =>
  filter === "all" ? true
  : filter === "open" ? !share.cancelled && (counts.total === 0 ? share.summary.status !== "completed" : counts.completed + counts.cancelled < counts.total)
  : !share.cancelled && (share.scanStatus === "failed" || counts.failed > 0 || counts.waiting > 0);

// 分组行（add-task-controls 决策 8）：按分享的本地下载目录分组，只显示、不可选中。
export type GroupRow = { kind: "group"; key: string; path: string; shares: number };
export type ListRow = Row | GroupRow;
export const selectable = (row: ListRow | undefined): row is Row => !!row && row.kind !== "group";
export type Row = { kind: "share"; key: string; share: ShareView; counts: ShareCounts; expanded: boolean }
  | { kind: "file"; key: string; shareId: string; file: FileView; name: string; path: string; look: Look; location: Location };
// 未完成的分享默认展开，全部完成的默认折叠；用户的折叠选择优先。支持按全部/未完成/失败筛选同时保留分享真实汇总。
export function buildRows(input: { shares: ShareView[]; files: Record<string, FileView[]>; expanded: Record<string, boolean | undefined>; userPaused: boolean;
  missing?: ReadonlySet<string>; releasing?: ReadonlySet<string>; filter?: TaskFilter }): ListRow[] {
  const missing = input.missing ?? new Set<string>(), releasing = input.releasing ?? new Set<string>(), filter = input.filter ?? "all";
  const rows: ListRow[] = [];
  // 目录按首次出现的顺序排列，组内分享保持原顺序。
  const groups = new Map<string, ShareView[]>();
  for (const share of input.shares) {
    let list = groups.get(share.outputRoot);
    if (!list) { list = []; groups.set(share.outputRoot, list); }
    list.push(share);
  }
  for (const [path, shares] of groups) {
    const matched: Array<{ share: ShareView; files: FileView[]; counts: ShareCounts }> = [];
    for (const share of shares) {
      const files = input.files[share.id] ?? [];
      const counts = shareCounts(files, input.userPaused, share.paused, missing, releasing);
      if (shareMatchesFilter(share, counts, filter)) matched.push({ share, files, counts });
    }
    if (!matched.length) continue;
    rows.push({ kind: "group", key: `g:${path}`, path, shares: matched.length });
    for (const { share, files, counts } of matched) {
      const expanded = input.expanded[share.id] ?? share.summary.status !== "completed";
      rows.push({ kind: "share", key: `s:${share.id}`, share, counts, expanded });
      if (expanded) for (const file of files) {
        if (!fileMatchesFilter(file, filter)) continue;
        const display = displayPath(file.relativePath);
        const slash = display.lastIndexOf("/");
        rows.push({ kind: "file", key: `f:${file.id}`, shareId: share.id, file, name: slash >= 0 ? display.slice(slash + 1) : display, path: display,
          look: fileLook(file, { userPaused: input.userPaused, sharePaused: share.paused, missing: missing.has(file.id), releasing: releasing.has(file.id) }), location: fileLocation(file, missing.has(file.id)) });
      }
    }
  }
  return rows;
}

// 按列表显示顺序查找下一条失败、需核对或扫描失败的任务（支持回绕）；折叠中的分享一并返回 shareId 以便自动展开。
export function nextAttentionTarget(
  shares: readonly ShareView[],
  files: Readonly<Record<string, FileView[]>>,
  currentKey: string | null,
): { key: string; expandShareId?: string } | null {
  const groups = new Map<string, ShareView[]>();
  for (const share of shares) {
    let list = groups.get(share.outputRoot);
    if (!list) { list = []; groups.set(share.outputRoot, list); }
    list.push(share);
  }
  let pos = 0, currentPos = -1;
  const targets: Array<{ pos: number; key: string; expandShareId?: string }> = [];
  for (const group of groups.values()) {
    for (const share of group) {
      const shareKey = `s:${share.id}`;
      if (shareKey === currentKey) currentPos = pos;
      if (!share.cancelled && share.scanStatus === "failed") targets.push({ pos, key: shareKey });
      pos++;
      for (const file of files[share.id] ?? []) {
        const fileKey = `f:${file.id}`;
        if (fileKey === currentKey) currentPos = pos;
        if (!file.cancelled && (file.state === "failed" || file.state === "needs_attention")) {
          targets.push({ pos, key: fileKey, expandShareId: share.id });
        }
        pos++;
      }
    }
  }
  if (!targets.length) return null;
  const picked = targets.find(item => item.pos > currentPos) ?? targets[0]!;
  return picked.expandShareId ? { key: picked.key, expandShareId: picked.expandShareId } : { key: picked.key };
}

// 选中行离开可见区时才滚动，偏移限制在有效范围内；自动跟随时可在底部保留少量前瞻行。
export function scrollOffset(previous: number, selected: number, height: number, total: number, lookahead = 0): number {
  if (height <= 0) return 0;
  const max = Math.max(0, total - height);
  const margin = Math.max(0, Math.min(lookahead, Math.floor((height - 1) / 2)));
  let offset = Math.min(Math.max(previous, 0), max);
  if (selected < offset) offset = selected;
  else if (selected >= offset + height - margin) offset = selected - (height - margin) + 1;
  return Math.min(Math.max(offset, 0), max);
}

export type Viewport = { offset: number; pinned: Extract<Row, { kind: "share" }> | null; bodyHeight: number };

// 计算列表视口与吸顶分享行（pin-active-share-header 决策 1）：
// 当选中文件所属的分享行滚出顶部且可视高度至少 2 行时，把该分享行固定在列表首行，
// 正文区使用剩余 listHeight - 1 行滚动，避免吸顶后把选中项或前瞻行挤出底部。
export function listViewport(
  rows: readonly ListRow[],
  previousOffset: number,
  selected: number,
  listHeight: number,
  lookahead = 0,
  keyToIndex?: ReadonlyMap<string, number>,
): Viewport {
  if (listHeight <= 0 || rows.length === 0) return { offset: 0, pinned: null, bodyHeight: Math.max(0, listHeight) };
  const scrolled = scrollOffset(previousOffset, selected, listHeight, rows.length, lookahead);
  const baseOffset = scrolled === selected && selected > 0 && listHeight > 1 && rows[selected - 1]?.kind === "group"
    ? scrolled - 1 : scrolled;
  const current = rows[selected];
  if (listHeight >= 2 && current?.kind === "file") {
    const shareKey = `s:${current.shareId}`;
    const shareIndex = keyToIndex ? (keyToIndex.get(shareKey) ?? -1) : rows.findIndex(item => item.key === shareKey);
    const shareRow = shareIndex >= 0 ? rows[shareIndex] : undefined;
    if (shareRow?.kind === "share" && shareIndex < baseOffset) {
      const bodyHeight = listHeight - 1;
      // scrollOffset 对高度单调不增，恒有 offset >= baseOffset > shareIndex，吸顶行不会在正文重复。
      const offset = scrollOffset(previousOffset, selected, bodyHeight, rows.length, lookahead);
      return { offset, pinned: shareRow, bodyHeight };
    }
  }
  return { offset: baseOffset, pinned: null, bodyHeight: listHeight };
}

const deliveringStates: ReadonlySet<FileState> = new Set(["downloading", "verifying", "publishing", "reconciling"]);
const transferStates: ReadonlySet<FileState> = new Set(["saving", "awaiting_remote"]);

// 自动跟随的目标行键（add-tui-auto-scroll 决策 1）：
// 优先下载/校验/落盘/核对中的文件（优先已有实时进度），不被后台预先转存抢走焦点；
// 无下载中文件时选队列最前方的转存中或已转存待下载文件；折叠分享不强行展开，退回该分享行；
// fallback 为 true 时（用户手动按 f 开启）在无活动文件时退回首个未完成任务或扫描中的分享。
export function followTargetKey(
  rows: readonly ListRow[],
  progress: Readonly<Record<string, unknown>>,
  options: { userPaused: boolean; systemPause: Pause | null; stopping: boolean; fallback?: boolean },
): string | null {
  const paused = options.stopping || options.userPaused || options.systemPause !== null;
  if (paused && !options.fallback) return null;
  let deliveringWithProgress: string | null = null;
  let delivering: string | null = null;
  let transferOrSaved: string | null = null;
  let collapsedDelivering: string | null = null;
  let collapsedTransfer: string | null = null;
  let firstOpen: string | null = null;
  let firstIncomplete: string | null = null;
  let firstIncompleteShare: string | null = null;
  let firstScanning: string | null = null;
  let sharePaused = false;
  for (const row of rows) {
    if (row.kind === "group") continue;
    if (row.kind === "share") {
      sharePaused = row.share.paused;
      if (!row.expanded && !row.share.cancelled && !row.share.paused) {
        if (!collapsedDelivering && row.counts.downloading > 0) collapsedDelivering = row.key;
        if (!collapsedTransfer && (row.counts.transferring > 0 || row.counts.saved > 0)) collapsedTransfer = row.key;
      }
      if (options.fallback) {
        if (!firstScanning && shareScanning(row.share)) firstScanning = row.key;
        if (!firstIncompleteShare && !row.share.cancelled && row.counts.completed + row.counts.cancelled < row.counts.total) firstIncompleteShare = row.key;
      }
      continue;
    }
    const { file } = row;
    if (file.state === "completed" || file.cancelled) continue;
    if (options.fallback && !firstIncomplete) firstIncomplete = row.key;
    if (file.paused || sharePaused) continue;
    if (options.fallback && !firstOpen) firstOpen = row.key;
    if (deliveringStates.has(file.state)) {
      if (!delivering) delivering = row.key;
      if (!deliveringWithProgress && file.id in progress) deliveringWithProgress = row.key;
    } else if (!transferOrSaved && transferStates.has(file.state)) {
      transferOrSaved = row.key;
    }
  }
  const active = deliveringWithProgress ?? delivering ?? collapsedDelivering ?? transferOrSaved ?? collapsedTransfer;
  if (active) return active;
  if (!options.fallback) return null;
  return firstOpen ?? firstIncomplete ?? firstIncompleteShare ?? firstScanning;
}

// 当前选中文件刚完成而尚无新的活动文件时，寻找下一个未完成、未取消且未暂停的文件行（先向后找，再回绕到列表前段）。
export function nextIncompleteKey(rows: readonly ListRow[], fromIndex: number): string | null {
  const pausedShares = new Set<string>();
  for (const row of rows) if (row.kind === "share" && row.share.paused) pausedShares.add(row.share.id);
  const candidate = (row: ListRow | undefined): string | null =>
    row?.kind === "file" && row.file.state !== "completed" && !row.file.cancelled && !row.file.paused && !pausedShares.has(row.shareId)
      ? row.key : null;
  for (let i = Math.max(0, fromIndex + 1); i < rows.length; i++) {
    const key = candidate(rows[i]);
    if (key) return key;
  }
  for (let i = 0; i < Math.min(fromIndex, rows.length); i++) {
    const key = candidate(rows[i]);
    if (key) return key;
  }
  return null;
}

export type LogLine = { icon: string; tone: Tone; text: string };
export type NameLookup = { share(id: string): string | null; file(id: string): string | null };
// 事件区显示名称而非内部 ID；查不到名称时退回 ID。进度事件只更新列表，不进入事件区。
export function describeEvent(event: RuntimeEvent, names: NameLookup): LogLine | null {
  const text = t().events;
  const share = (id?: string) => t().quote((id && names.share(id)) ?? id ?? "");
  const file = (id?: string) => (id && names.file(id)) ?? id ?? "";
  const target = (id?: string) => id?.startsWith("s_") ? text.shareTarget(share(id)) : file(id);
  const why = () => explain(event.reason ?? null).reason;
  switch (event.type) {
    case "started": return { icon: "●", tone: "done", text: event.reason === "clipboard_off" ? text.startedClipboardOff : text.started };
    case "stopped": return { icon: "●", tone: "muted", text: text.stopped };
    case "received": return { icon: "+", tone: "active", text: event.reason === "clipboard" ? text.receivedClipboard(share(event.id)) : text.received(share(event.id)) };
    case "received_cancelled": return { icon: "⊘", tone: "muted", text: text.receivedCancelled(share(event.id)) };
    case "intake_issues": return { icon: "!", tone: "warning", text: text.intakeIssues };
    case "intake_failed": return { icon: "✗", tone: "error", text: text.intakeFailed };
    case "clipboard_unavailable": return { icon: "⌛", tone: "warning", text: text.clipboardUnavailable };
    case "clipboard_recovered": return { icon: "●", tone: "done", text: text.clipboardRecovered };
    case "scanning": return { icon: "⟳", tone: "scan", text: text.scanning(share(event.id)) };
    case "scanned": return { icon: "⟳", tone: "scan", text: text.scanned(share(event.id), event.count ?? 0) };
    case "scan_incomplete": return { icon: "!", tone: "warning", text: text.scanIncomplete(share(event.id)) };
    case "scan_waiting": return { icon: "⌛", tone: "warning", text: text.scanWaiting(share(event.id), why()) };
    case "saving": case "presaving": return { icon: "⇡", tone: "transfer", text: text.saving(file(event.id)) };
    case "downloading": return { icon: "↓", tone: "active", text: text.downloading(file(event.id)) };
    case "completed": return { icon: "✓", tone: "done", text: text.completed(file(event.id)) };
    case "existing_skipped": return { icon: "✓", tone: "done", text: text.existingSkipped(file(event.id)) };
    case "waiting_space": return { icon: "⌛", tone: "warning", text: text.waitingSpace(file(event.id)) };
    case "paused": return { icon: "⏸", tone: "warning", text: text.paused(t().pauses[event.reason as PauseReason]?.reason ?? why()) };
    case "attention": return { icon: "✗", tone: "error", text: text.attention(file(event.id), why()) };
    case "file_waiting": return { icon: "!", tone: "warning", text: text.fileWaiting(file(event.id), why()) };
    case "copy_released": return { icon: "♻", tone: "done", text: text.copyReleased(file(event.id), event.bytes ? formatBytes(event.bytes) : null, event.reason === "removed") };
    case "copy_missing": return { icon: "♻", tone: "muted", text: text.copyMissing(file(event.id), event.reason === "removed") };
    case "task_removed": return { icon: "♻", tone: "muted", text: text.taskRemoved(file(event.id)) };
    case "share_removed": return { icon: "♻", tone: "muted", text: text.shareRemoved(share(event.id)) };
    case "task_remove_failed": return { icon: "✗", tone: "error", text: text.taskRemoveFailed(file(event.id), why()) };
    case "copy_release_skipped": return { icon: "!", tone: "warning", text: text.releaseSkipped(file(event.id), why()) };
    case "copy_release_denied": return { icon: "✗", tone: "error",
      text: text.releaseDenied(file(event.id), explain("release_denied").reason, event.reason && /^[a-z0-9_-]{1,64}$/i.test(event.reason) ? event.reason : null) };
    case "copy_release_failed": return { icon: "✗", tone: "error", text: text.releaseFailed(file(event.id), why()) };
    case "command": {
      const kind = event.reason;
      if (kind === "retry") return { icon: "↻", tone: "active", text: text.retry(target(event.id)) };
      if (kind === "retryAll") return { icon: "↻", tone: "active", text: text.retryAll(event.count ?? 0) };
      if (kind === "setPassCode") return { icon: "↻", tone: "active", text: text.passCode(target(event.id)) };
      if (kind === "cancel") return { icon: "⊘", tone: "muted", text: text.cancel(target(event.id)) };
      if (kind === "pauseTask") return { icon: "⏸", tone: "warning", text: text.pauseTask(target(event.id)) };
      if (kind === "resumeTask") return { icon: "▶", tone: "active", text: text.resumeTask(target(event.id)) };
      if (kind === "startAll") return { icon: "▶", tone: "active", text: text.startAll };
      if (kind === "releaseCopy") return { icon: "♻", tone: "active", text: event.count ? text.releaseCopies(target(event.id), event.count) : text.removeRecords(target(event.id)) };
      if (kind === "releaseAll") return { icon: "♻", tone: "active", text: event.count ? text.releaseAll(event.count) : text.removeAll(String(event.size ?? 0n)) };
      if (kind === "pauseQueue") return { icon: "⏸", tone: "warning", text: text.pauseQueue };
      if (kind === "resumeQueue") return { icon: "▶", tone: "active", text: text.resumeQueue };
      if (kind === "setOutputRoot") return { icon: "●", tone: "done", text: event.count ? text.outputMoved(event.count) : text.output };
      if (kind === "setClipboardWatch") return { icon: "●", tone: "done", text: text.clipboard };
      if (kind === "setDownloadConnections") return { icon: "●", tone: "done", text: text.connections };
      if (kind === "setActiveFiles") return { icon: "●", tone: "done", text: text.activeFiles };
      if (kind === "setLanguage") return { icon: "●", tone: "done", text: text.language(LOCALE_NAMES[locale()]) };
      if (kind === "setExistingFiles") return { icon: "●", tone: "done", text: text.existingFiles(t().settings.existingModes[(event.mode ?? "rename") as keyof Messages["settings"]["existingModes"]] ?? event.mode ?? "") };
      if (kind === "setAutoRelease") return { icon: "●", tone: "done", text: text.autoRelease(event.mode === "on") };
      return null;
    }
    case "command_failed": return { icon: "✗", tone: "error", text: text.failed(why()) };
    default: return null;
  }
}
