import { dirname } from "node:path";
import { stat } from "node:fs/promises";
import type { Store } from "../state/store";
import type { ReleasePreview, RuntimeEvent } from "../runtime/engine";
import type { CommandResult, RuntimeSession, SessionCommand } from "../runtime/session";
import { pastePreview, type AccountView, type LogEntry, type OpenResult, type Progress, type TuiController, type TuiSnapshot } from "./controller";
import { describeEvent, type LogLine } from "./view-model";
import { fileName } from "./format";
import { taskName } from "../download/names";
import { SpeedMeter } from "./speed";
import { openDirectory } from "./open-directory";
import { configuredConnections } from "../download/connections";
import { configuredActiveFiles } from "../runtime/active-files";
import { tierCap, type Tier } from "../pikpak/tier";
import { configuredLanguage } from "../i18n/language";
import { configuredExistingFiles } from "../download/existing-files";
import { configuredAutoRelease } from "../runtime/auto-release";
import { inputCooldownRemaining, userInputActive } from "./input-activity";
import { t } from "../i18n";

export type LiveOptions = {
  store: Store; accountId: string; session: Pick<RuntimeSession, "subscribe" | "command"> & Partial<Pick<RuntimeSession, "releasable" | "releasing">>;
  quota: () => Promise<{ usage: bigint; limit: bigint }>; localFree: () => Promise<bigint>;
  stop: () => void; forceExit: () => void; open?: (path: string) => Promise<OpenResult>; tier?: () => Tier;
  account?: () => Promise<AccountView>;
  // 从剪贴板接收到分享时把终端窗口带到前台（improve-intake-feedback-and-cleanup 决策 6）。
  activate?: () => void;
  // 本地文件是否存在：true 存在，false 不存在，null 无法判断（保留上次结果）。
  exists?: (path: string) => Promise<boolean | null>;
  now?: () => number; snapshotMs?: number; flushMs?: number; quotaMs?: number; localMs?: number; presenceMs?: number; maxEvents?: number;
};
// 剪贴板接收的结果事件；一次复制可能产生多条，窗口只前置一次。
const intakeEvents = new Set(["received", "received_cancelled", "intake_issues"]);
// 这些事件前后会发生转存、回收或交付，云盘容量随之变化。
const quotaEvents = new Set(["downloading", "completed", "waiting_space", "copy_released", "release_finished", "presaved"]);
const pathExists = (path: string): Promise<boolean | null> =>
  stat(path).then(() => true, (error: { code?: string }) => error.code === "ENOENT" || error.code === "ENOTDIR" ? false : null);

type DbSlice = Pick<TuiSnapshot, "shares" | "files" | "userPaused" | "systemPause" | "outputRoot" | "connections" | "activeFiles" | "language" | "existingFiles" | "autoRelease">;

// 真实控制器：仅在节流窗口真正刷出时才构建快照；纯进度与内存状态变化复用缓存的任务库视图，无写入时不重查 SQLite。
export class LiveController implements TuiController {
  private current: TuiSnapshot;
  private dbCache: DbSlice | null = null;
  private lastDbVersion: string | null = null;
  private lastTier: Tier | null = null;
  private dbDirty = true;
  private releasingSet: ReadonlySet<string> = new Set();
  private readonly listeners = new Set<() => void>();
  private readonly events: LogEntry[] = [];
  private readonly progress = new Map<string, { bytes: bigint; size: bigint }>();
  private readonly meter: SpeedMeter;
  private readonly timers: Array<ReturnType<typeof setInterval>> = [];
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private lastFlush = 0;
  private quota: TuiSnapshot["quota"] = null;
  private localFree: bigint | null = null;
  private account: AccountView | null = null;
  private readingAccount = false;
  private missing = new Set<string>();
  private checking = false;
  private clipboard: TuiSnapshot["clipboard"];
  private stopping = false;
  private completed = 0;
  private activatedAt = -Infinity;
  private unsubscribe: (() => void) | null = null;
  private readonly now: () => number;
  constructor(private readonly options: LiveOptions) {
    this.now = options.now ?? Date.now;
    this.meter = new SpeedMeter(5000, this.now);
    this.clipboard = options.store.config("clipboard_watch") === "0" ? "off" : "on";
    this.current = this.build(true);
  }
  start(): void {
    this.unsubscribe = this.options.session.subscribe(event => this.handle(event));
    // 启动前任务库可能已被修改（例如暂停或配置写入），先同步快照但不占用节流窗口。
    try { if (this.options.store.version() !== this.lastDbVersion) this.current = this.build(true); } catch { /* 忽略 */ }
    this.timers.push(setInterval(() => {
      try {
        const tier = this.options.tier?.() ?? "unknown";
        const releasing = this.options.session.releasing?.() ?? [];
        const releasingChanged = releasing.length !== this.releasingSet.size || releasing.some(id => !this.releasingSet.has(id));
        if (this.options.store.version() !== this.lastDbVersion || tier !== this.lastTier || releasingChanged) this.schedule(true);
      } catch { /* 任务库关闭时忽略。 */ }
    }, this.options.snapshotMs ?? 500));
    this.timers.push(setInterval(() => void this.refreshQuota(), this.options.quotaMs ?? 60_000));
    this.timers.push(setInterval(() => void this.refreshLocal(), this.options.localMs ?? 10_000));
    // 已完成文件存在性巡检默认 60 秒一次（避免大量已完成文件每 10 秒全量 stat）；完成事件仍立即刷新。
    this.timers.push(setInterval(() => void this.refreshPresence(), this.options.presenceMs ?? this.options.localMs ?? 60_000));
    void this.refreshQuota(); void this.refreshLocal(); void this.refreshPresence(); this.refreshAccount();
  }
  dispose(): void {
    this.unsubscribe?.(); this.unsubscribe = null;
    for (const timer of this.timers.splice(0)) clearInterval(timer);
    if (this.flushTimer) clearTimeout(this.flushTimer); this.flushTimer = null;
  }

  snapshot = (): TuiSnapshot => this.current;
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  command = async (command: SessionCommand): Promise<CommandResult> => {
    const result = await this.options.session.command(command);
    if (command.kind === "setClipboardWatch" && result.ok) this.clipboard = command.enabled ? "on" : "off";
    this.schedule(true, true); return result;
  };
  note = (line: LogLine): void => { this.log(line); this.schedule(false); };
  preview = (text: string) => pastePreview(text);
  targetPath = (fileId: string): string | null => {
    try { return this.options.store.delivery(this.options.accountId, fileId)?.targetPath ?? null; } catch { return null; }
  };
  releasePreview = (id: string | null): ReleasePreview => this.options.session.releasable?.(id) ?? { ok: false, reason: "copy_absent" };
  openDirectory = async (target: { shareId: string; fileId?: string }): Promise<OpenResult> => {
    const path = target.fileId ? this.targetPath(target.fileId) : null;
    let root: string;
    try { root = this.options.store.share(this.options.accountId, target.shareId).outputRoot; } catch { return { ok: false, reason: "account_mismatch" }; }
    return (this.options.open ?? openDirectory)(path ? dirname(path) : root);
  };
  refreshAccount = (): void => {
    if (!this.options.account || this.readingAccount) return;
    this.readingAccount = true;
    this.options.account().then(account => { this.account = account; this.syncMemory(); }, () => { /* 读不到时保留上次结果。 */ })
      .finally(() => { this.readingAccount = false; });
  };
  stop = (): void => { if (this.stopping) return; this.stopping = true; this.schedule(false, true); this.options.stop(); };
  forceExit = (): void => this.options.forceExit();
  // 退出后打印在主屏幕上的会话摘要。
  summary(): string {
    let unfinished = 0;
    try { for (const files of Object.values(this.build(true).files)) unfinished += files.filter(file => file.state !== "completed" && !file.cancelled).length; } catch { /* 任务库已关闭时只报告完成数。 */ }
    return t().exit.summary(this.completed, unfinished);
  }

  private handle(event: RuntimeEvent): void {
    if (event.type === "progress" && event.id && event.bytes !== undefined && event.size !== undefined) {
      this.progress.set(event.id, { bytes: event.bytes, size: event.size }); this.meter.sample(event.id, event.bytes);
      this.schedule(false);
      return;
    }
    if (event.type === "completed" && event.id) { this.completed++; this.progress.delete(event.id); this.meter.forget(event.id); }
    if (event.type === "clipboard_unavailable") this.clipboard = "unavailable";
    if (event.type === "clipboard_recovered" || (event.type === "started" && event.reason !== "clipboard_off")) this.clipboard = this.options.store.config("clipboard_watch") === "0" ? "off" : "on";
    if (event.type === "started" && event.reason === "clipboard_off") this.clipboard = "off";
    if (quotaEvents.has(event.type)) void this.refreshQuota();
    if (event.reason === "clipboard" && intakeEvents.has(event.type) && this.now() - this.activatedAt >= 1000) {
      this.activatedAt = this.now();
      try { this.options.activate?.(); } catch { /* 前置窗口只是提示，失败不影响接收。 */ }
    }
    // 文件完成发布后本地剩余空间随之变化，立即刷新；只增量检查刚完成的目标文件，避免大列表下每次完成全量 stat。
    if (event.type === "completed") {
      void this.refreshLocal();
      if (event.id) void this.refreshFilePresence(event.id);
      else void this.refreshPresence();
    }
    const line = describeEvent(event, { share: id => this.shareTitle(id), file: id => this.fileTitle(id) });
    if (line) this.log(line);
    this.schedule(true);
  }
  private log(line: LogLine): void {
    this.events.push({ ...line, at: this.now() });
    const max = this.options.maxEvents ?? 50; if (this.events.length > max) this.events.splice(0, this.events.length - max);
  }
  private shareTitle(id: string): string | null {
    try { const title = this.options.store.shareTitle(this.options.accountId, id); return title === null ? null : taskName(title); } catch { return null; }
  }
  private fileTitle(id: string): string | null {
    try { return fileName(this.options.store.file(this.options.accountId, id).relativePath); } catch { return null; }
  }
  private async refreshQuota(): Promise<void> {
    try { const quota = await this.options.quota(); this.quota = { usage: quota.usage, limit: quota.limit }; this.syncMemory(); } catch { /* 读不到容量时保留上次结果。 */ }
  }
  private async refreshLocal(): Promise<void> {
    try { this.localFree = await this.options.localFree(); this.syncMemory(); } catch { /* 读不到本地空间时保留上次结果。 */ }
  }

  // 已完成文件交付的本地文件是否仍在（add-task-controls 决策 6）：只 stat，不打开文件、不改任务库；无法判断时保留上次结果。
  private async refreshPresence(): Promise<void> {
    if (this.checking) return; this.checking = true;
    try {
      const exists = this.options.exists ?? pathExists, next = new Set<string>();
      for (const target of this.options.store.deliveredTargets(this.options.accountId)) {
        const present = await exists(target.targetPath);
        if (present === false || (present === null && this.missing.has(target.fileId))) next.add(target.fileId);
      }
      if (next.size !== this.missing.size || [...next].some(id => !this.missing.has(id))) { this.missing = next; this.syncMemory(); }
    } catch { /* 任务库不可读时保留上次结果。 */ }
    finally { this.checking = false; }
  }
  private async refreshFilePresence(fileId: string): Promise<void> {
    const targetPath = this.targetPath(fileId);
    if (!targetPath) return;
    try {
      const exists = this.options.exists ?? pathExists;
      const present = await exists(targetPath);
      if (present === null) return;
      const had = this.missing.has(fileId);
      if (!present && !had) { this.missing = new Set([...this.missing, fileId]); this.syncMemory(); }
      else if (present && had) { const next = new Set(this.missing); next.delete(fileId); this.missing = next; this.syncMemory(); }
    } catch { /* 任务库不可读时保留上次结果。 */ }
  }

  private readDb(): DbSlice {
    const { store, accountId } = this.options;
    // 任务名称去掉文件后缀显示（add-task-controls 决策 9），与任务目录名一致。
    const shares = store.shareViews(accountId).map(share => share.title === null ? share : { ...share, title: taskName(share.title) });
    const allFiles = store.allFileViews(accountId);
    const files = Object.fromEntries(shares.map(share => [share.id, allFiles[share.id] ?? []]));
    const activeFiles = this.activeFiles();
    this.lastDbVersion = store.version();
    this.lastTier = activeFiles.tier;
    this.dbCache = {
      shares, files,
      userPaused: store.config("queue_paused") === "1",
      systemPause: store.paused(accountId),
      outputRoot: store.config("output_root"),
      connections: configuredConnections(store),
      activeFiles,
      language: configuredLanguage(store),
      existingFiles: configuredExistingFiles(store),
      autoRelease: configuredAutoRelease(store),
    };
    return this.dbCache;
  }
  private syncReleasing(): ReadonlySet<string> {
    const next = this.options.session.releasing?.() ?? [];
    if (next.length === this.releasingSet.size && next.every(id => this.releasingSet.has(id))) return this.releasingSet;
    this.releasingSet = new Set(next);
    return this.releasingSet;
  }
  private build(checkDb: boolean): TuiSnapshot {
    const tier = this.options.tier?.() ?? "unknown";
    const db = !this.dbCache || (checkDb && (this.options.store.version() !== this.lastDbVersion || tier !== this.lastTier))
      ? this.readDb() : this.dbCache;
    const progress: Record<string, Progress> = {};
    for (const [id, value] of this.progress) progress[id] = { ...value, rate: this.meter.rate(id), eta: this.meter.eta(id, value.size) };
    return {
      ...db, quota: this.quota, localFree: this.localFree, clipboard: this.clipboard, progress, events: [...this.events],
      stopping: this.stopping, localMissing: this.missing, releasing: this.syncReleasing(), account: this.account,
    };
  }
  private activeFiles(): TuiSnapshot["activeFiles"] {
    const configured = configuredActiveFiles(this.options.store), tier = this.options.tier?.() ?? "unknown";
    return { configured, tier, effective: Math.min(configured, tierCap(tier)) };
  }
  // 低频纯内存字段更新（容量、本地剩余、账号资料）：不查 SQLite，立即更新当前快照并按节流通知界面。
  private syncMemory(): void {
    try { this.current = this.build(false); } catch { return; }
    this.schedule(false);
  }
  // 合并通知：在节流窗口内不再提前重建快照，真正刷出时才构建并通知界面。
  // 默认节流下纯进度按 250 ms 对齐引擎节拍（并在连续按键期间短暂让出），任务库状态变更按 100 ms 快速刷出。
  private schedule(dbChanged: boolean, immediate = false): void {
    const wasDirty = this.dbDirty;
    if (dbChanged) this.dbDirty = true;
    if (immediate) {
      if (this.flushTimer) { clearTimeout(this.flushTimer); this.flushTimer = null; }
      this.flush(true); return;
    }
    if (this.flushTimer) {
      if (!wasDirty && dbChanged && this.options.flushMs === undefined) {
        clearTimeout(this.flushTimer); this.flushTimer = null;
      } else return;
    }
    const interval = this.options.flushMs ?? (this.dbDirty ? 100 : 250);
    const wait = interval - (this.now() - this.lastFlush);
    if (wait <= 0) { this.flush(false); return; }
    this.flushTimer = setTimeout(() => { this.flushTimer = null; this.flush(false); }, wait);
  }
  private flush(immediate: boolean): void {
    if (!immediate && !this.dbDirty && this.options.flushMs === undefined && userInputActive()) {
      const delay = Math.max(10, Math.ceil(inputCooldownRemaining()));
      this.flushTimer = setTimeout(() => { this.flushTimer = null; this.flush(false); }, delay);
      return;
    }
    const checkDb = this.dbDirty;
    this.dbDirty = false;
    try { this.current = this.build(checkDb); } catch { return; }
    this.lastFlush = this.now();
    for (const listener of this.listeners) listener();
  }
}
