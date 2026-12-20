import { Box, Text } from "ink";
import { memo, type ReactNode } from "react";
import type { Theme, Tone } from "./theme";
import type { Progress, TuiSnapshot } from "./controller";
import { displayWidth, formatBytes, formatDuration, formatSpeed, padEndWidth, truncateMiddle } from "./format";
import { explain, locationMark, needsPassCode, shareLocation, shareScanning, type ListRow, type Location, type Row, type ShareCounts, type TaskFilter } from "./view-model";
import { Banners, Bar, Header, Keys, Rule, SpinnerGlyph, bannerLines, boxHighlight, creditLabel, textHighlight } from "./parts";
import { t } from "../i18n";
import { scanBlockingPauses } from "../state/model";

export type Size = { columns: number; rows: number };
export const MIN_COLUMNS = 60, MIN_ROWS = 15;
const EVENT_LINES = 3;
// Windows 控制台写满视口末行时会触发额外卷屏，导致 Ink 强制每帧全屏清屏并绕过 incrementalRendering；
// 视口高度大于最小高度时留出 1 行底边距，让 Windows 正常走增量行级刷新，大幅降低按键重绘开销。
export function viewportSize(size: Size, platform: NodeJS.Platform = process.platform): Size {
  return platform === "win32" && size.rows > MIN_ROWS ? { columns: size.columns, rows: size.rows - 1 } : size;
}
// 标题、横幅、三条分隔线、事件区与按键提示之外的高度留给列表；覆盖层（确认框、粘贴框）占用列表底部。
// 事件区折叠时最多 3 行，展开时最多半个窗口高（improve-intake-feedback-and-cleanup 决策 7），
// 且不超过覆盖层与至少一行列表之外剩下的高度：展开后再打开确认框或粘贴框，整体仍放得进窗口。
export function panelLayout(size: Size, snapshot: TuiSnapshot, overlayLines = 0, logExpanded = false): { listHeight: number; eventLines: number } {
  const fixed = 1 + bannerLines(snapshot) + 3 + 1, room = size.rows - fixed - overlayLines - 1;
  const limit = logExpanded ? Math.max(EVENT_LINES, Math.min(Math.floor(size.rows / 2), room)) : EVENT_LINES;
  const eventLines = Math.min(limit, snapshot.events.length || 1);
  return { listHeight: Math.max(1, size.rows - fixed - eventLines - overlayLines), eventLines };
}
// 名称之外：缩进与选中标记、状态图标、位置图标、大小与状态合计约 76 列。
const nameWidthFor = (columns: number) => Math.max(18, Math.min(48, columns - 76));
// 位置图标紧贴在分享标题与文件名前面，固定占一列加一个空格，名称上下对齐。
function LocationMark({ location, theme, selected }: { location: Location; theme: Theme; selected: boolean }) {
  const icon = locationMark(location);
  return <Text><Text {...theme.paint(icon?.tone ?? "muted", selected)}>{icon?.mark ?? " "}</Text><Text> </Text></Text>;
}

// 选中行的全部文字都改用选中调色板，保证在选中背景上可读。
// failure：扫描失败的原因；passCode：可以按 Enter 补填提取码（fix-share-pass-code-waiting 决策 3）。
function CountsText({ counts, theme, scanning, failure, passCode, cancelled, paused, selected, animate, remaining = counts.remainingBytes, rate = 0 }: { counts: ShareCounts; theme: Theme; scanning: boolean; failure: string | null; passCode: boolean;
  cancelled: boolean; paused: boolean; selected: boolean; animate: boolean; remaining?: bigint; rate?: number }) {
  const paint = (tone: Tone) => theme.paint(tone, selected);
  const part = (value: number, text: string, tone: Tone) => value > 0 ? <Text {...paint(tone)}> · {value} {text}</Text> : null;
  const text = t().main, label = text.counts;
  const failed = failure !== null && <Text><Text {...paint("error")}>{counts.total ? " · " : "  "}✗ {failure}</Text>{passCode && <Text {...paint("key")}> · {text.enterPassCode}</Text>}</Text>;
  if (scanning && counts.total === 0) return <Text {...paint("scan")}>  {animate && <SpinnerGlyph suffix=" " />}{text.scanning}</Text>;
  if (failed && counts.total === 0) return failed;
  const eta = remaining > 0n && rate > 0 ? formatDuration(Number(remaining) / rate) : null;
  return (
    <Text>
      <Text {...paint(counts.completed === counts.total && counts.total > 0 ? "done" : "text")}>  {text.completed(counts.completed, counts.total)}</Text>
      {part(counts.downloading, label.downloading, "active")}{part(counts.transferring, label.transferring, "transfer")}{part(counts.saved, label.saved, "cloud")}{part(counts.paused, label.paused, "warning")}
      {part(counts.queued, label.queued, "muted")}{part(counts.failed, label.failed, "error")}{part(counts.waiting, label.waiting, "warning")}{part(counts.cancelled, label.cancelled, "muted")}
      {part(counts.releasing, label.releasing, "transfer")}{part(counts.missing, label.missing, "warning")}
      {remaining > 0n && <Text {...paint("muted")}> · {text.remaining(formatBytes(remaining), eta)}</Text>}
      {cancelled && <Text {...paint("muted")}>{text.shareCancelled}</Text>}
      {paused && !cancelled && <Text {...paint("warning")}>{text.sharePaused}</Text>}
      {failed}
    </Text>
  );
}

function FileStatus({ row, progress, theme, selected }: { row: Extract<Row, { kind: "file" }>; progress: Progress | undefined; theme: Theme; selected: boolean }) {
  const paint = (tone: Tone) => theme.paint(tone, selected);
  const bytes = progress?.bytes ?? row.file.checkpoint, size = row.file.size;
  const percent = size > 0n ? Number(bytes * 100n / size) : 100;
  if (row.look.label === t().looks.paused) {
    return <Text><Bar percent={percent} theme={theme} tone="warning" selected={selected} /><Text {...paint("text")}>  {percent}%</Text><Text {...paint("warning")}>  {row.look.label}</Text></Text>;
  }
  if (row.file.state === "downloading" && !row.file.cancelled) {
    return (
      <Text>
        <Bar percent={percent} theme={theme} selected={selected} /><Text {...paint("strong")}>  {percent}%</Text>
        <Text {...paint("text")}>  {formatBytes(bytes)}/{formatBytes(size)}</Text>
        {progress?.rate != null && <Text {...paint("active")}>  {formatSpeed(progress.rate)}</Text>}
        {progress?.eta != null && <Text {...paint("muted")}>  {formatDuration(progress.eta)}</Text>}
      </Text>
    );
  }
  if (row.file.state === "reconciling" && !row.file.cancelled && progress) {
    return (
      <Text>
        <Bar percent={percent} theme={theme} tone="warning" selected={selected} /><Text {...paint("strong")}>  {percent}%</Text>
        <Text {...paint("text")}>  {formatBytes(bytes)}/{formatBytes(size)}</Text>
        {progress.rate != null && <Text {...paint("warning")}>  {formatSpeed(progress.rate)}</Text>}
        <Text {...paint("warning")}>  {row.look.label}</Text>
      </Text>
    );
  }
  return <Text {...paint(row.look.tone)}>{row.look.label}</Text>;
}

export type FileProgressMeta = { shareId: string; checkpoint: bigint; size: bigint };
export type ShareProgressSummary = { extraBytes: bigint; rate: number };

// 扁平化单行布局（1 Box + 1 Text）并经 React.memo 按行隔离：方向键移动仅重渲染 2 行，进度 tick 仅重渲染活跃行；
// animate 为 true 时，正在执行的文件与扫描中的分享由叶子组件独立订阅 200 ms 旋转帧，避免整屏重绘。
export const RowLine = memo(function RowLine({ row, selected, snapshot, progress, theme, columns, animate = false, shareExtraBytes = 0n, shareRate = 0, shareProgress }: {
  row: ListRow; selected: boolean; snapshot?: TuiSnapshot | undefined; progress?: Progress | undefined; theme: Theme; columns: number; animate?: boolean;
  shareExtraBytes?: bigint | undefined; shareRate?: number | undefined; shareProgress?: ShareProgressSummary | undefined;
}) {
  if (row.kind === "group") {
    // 分组行：青色粗线夹住的本地下载目录，后接分享数；分享行比它缩进一级。路径过长时从中间省略。
    return (
      <Text wrap="truncate-end">
        <Text {...theme.paint("active")}>━━ </Text><Text {...theme.paint("group")} bold>{truncateMiddle(row.path, Math.max(10, columns - 24))}</Text>
        <Text {...theme.paint("active")}> ━━</Text><Text {...theme.paint("muted")}>  {t().main.groupShares(row.shares)}</Text>
      </Text>
    );
  }
  if (row.kind === "share") {
    const extra = shareProgress?.extraBytes ?? shareExtraBytes;
    const rate = shareProgress?.rate ?? shareRate;
    const remaining = row.counts.remainingBytes > extra ? row.counts.remainingBytes - extra : 0n;
    return (
      <Box {...boxHighlight(theme.selection, selected)}>
        <Text wrap="truncate-end">
          <Text {...theme.paint("muted", selected)}>{row.expanded ? "  ▼ " : "  ▶ "}</Text>
          <LocationMark location={shareLocation(row.counts)} theme={theme} selected={selected} />
          <Text {...theme.paint("strong", selected)} bold {...textHighlight(theme.selection, selected)}>{t().quote(row.share.title ?? row.share.id)}</Text>
          <CountsText counts={row.counts} theme={theme} scanning={shareScanning(row.share)} cancelled={row.share.cancelled} paused={row.share.paused} selected={selected} animate={animate}
            remaining={remaining} rate={rate}
            failure={row.share.scanStatus === "failed" && !row.share.cancelled ? explain(row.share.lastError ?? "scan_failed").reason : null} passCode={needsPassCode(row.share)} />
        </Text>
      </Box>
    );
  }
  const nameWidth = nameWidthFor(columns);
  const effectiveProgress = progress ?? snapshot?.progress[row.file.id];
  const displayName = truncateMiddle(row.path, nameWidth);
  const nameGap = Math.max(1, nameWidth - displayWidth(displayName) + 1);
  const sizeText = padEndWidth(formatBytes(row.file.size), 9);
  return (
    <Box {...boxHighlight(theme.selection, selected)}>
      {/* 按显示宽度补齐各定宽列并单行截断，免去每行 7 层 Yoga Box 嵌套开销。 */}
      <Text wrap="truncate-end">
        <Text {...theme.paint("key", selected)} bold>{selected ? "    > " : "      "}</Text>
        <Text {...theme.paint(row.look.tone, selected)}>{row.look.active && animate ? <SpinnerGlyph suffix="  " /> : padEndWidth(row.look.icon, 3)}</Text>
        <LocationMark location={row.location} theme={theme} selected={selected} />
        <Text {...theme.paint("text", selected)} bold={selected} {...textHighlight(theme.selection, selected)}>{displayName}</Text>
        {" ".repeat(nameGap)}
        <Text {...theme.paint("muted", selected)}>{sizeText}</Text>
        <FileStatus row={row} progress={effectiveProgress} theme={theme} selected={selected} />
      </Text>
    </Box>
  );
});

const clock = (at: number) => new Date(at).toLocaleTimeString("zh-CN", { hour12: false });
// logHint：在事件区上方的分隔线右侧提示 v 筛选、f 自动跟随状态与 l 展开或收起事件区（只在主面板可用时显示）；按键提示行已没有空间。
export function MainPanel({ snapshot, rows, selected, offset, pinned = null, size, theme, overlay, overlayLines = 0, logExpanded = false, autoScroll = true, filter = "all", fileMeta, logHint = false, keys }: {
  snapshot: TuiSnapshot; rows: ListRow[]; selected: number; offset: number; pinned?: Extract<Row, { kind: "share" }> | null; size: Size; theme: Theme;
  overlay?: ReactNode; overlayLines?: number; logExpanded?: boolean; autoScroll?: boolean; filter?: TaskFilter; fileMeta?: ReadonlyMap<string, FileProgressMeta>; logHint?: boolean; keys: Array<[string, string]>;
}) {
  const { listHeight, eventLines } = panelLayout(size, snapshot, overlayLines, logExpanded);
  const width = size.columns - 2;
  const events = snapshot.events.slice(-eventLines);
  // 暂停、停止中或系统暂停时执行器不在工作，文件图标保持静止；扫描只在停止中或阻止扫描的系统暂停时停下（scan-shares-on-intake 决策 6）。
  const working = !snapshot.stopping && !snapshot.userPaused && !snapshot.systemPause;
  const scanning = !snapshot.stopping && !(snapshot.systemPause && scanBlockingPauses.includes(snapshot.systemPause.reason));
  const moving = (row: ListRow) => row.kind === "file" ? working && !!row.look.active : row.kind === "share" && scanning && shareScanning(row.share) && row.counts.total === 0;
  // 只遍历当前活跃进度项（通常 1–5 项）汇总各分享的实时已下增量与速度，避免大列表每帧全量扫描。
  const shareProgress = new Map<string, ShareProgressSummary>();
  if (working && fileMeta) {
    for (const [fileId, prog] of Object.entries(snapshot.progress)) {
      const meta = fileMeta.get(fileId);
      if (!meta) continue;
      const capped = prog.bytes > meta.size ? meta.size : prog.bytes;
      const delta = capped > meta.checkpoint ? capped - meta.checkpoint : 0n;
      const entry = shareProgress.get(meta.shareId) ?? { extraBytes: 0n, rate: 0 };
      entry.extraBytes += delta;
      if (prog.rate != null && prog.rate > 0) entry.rate += prog.rate;
      shareProgress.set(meta.shareId, entry);
    }
  }
  const showPinned = pinned !== null && listHeight >= 2;
  const visible = rows.slice(offset, offset + (showPinned ? listHeight - 1 : listHeight));
  const emptyText = filter !== "all" && snapshot.shares.length > 0 ? t().main.emptyFiltered(t().keys.filter(filter)) : t().main.empty;
  return (
    <Box flexDirection="column" height={size.rows} paddingX={1}>
      <Header snapshot={snapshot} theme={theme} width={width} />
      <Banners snapshot={snapshot} theme={theme} />
      <Rule width={width} theme={theme} />
      <Box flexDirection="column" height={listHeight}>
        {rows.length === 0
          ? <Text {...theme.paint("muted")}>{emptyText}</Text>
          : <>
              {showPinned && (() => {
                const sp = shareProgress.get(pinned.share.id);
                return <RowLine key={`pin:${pinned.key}`} row={pinned} selected={false} theme={theme} columns={size.columns} animate={moving(pinned)} shareExtraBytes={sp?.extraBytes ?? 0n} shareRate={sp?.rate ?? 0} />;
              })()}
              {visible.map((row, index) => {
                const sp = row.kind === "share" ? shareProgress.get(row.share.id) : undefined;
                return <RowLine key={row.key} row={row} selected={offset + index === selected} theme={theme} columns={size.columns} animate={moving(row)}
                  {...(row.kind === "file" ? { progress: snapshot.progress[row.file.id] } : {})}
                  {...(row.kind === "share" ? { shareExtraBytes: sp?.extraBytes ?? 0n, shareRate: sp?.rate ?? 0 } : {})} />;
              })}
            </>}
      </Box>
      {overlay}
      <Rule width={width} theme={theme} {...logHint && !snapshot.stopping ? {
        label: [
          { text: "v", tone: "key" },
          { text: ` ${t().keys.filter(filter)}`, tone: filter === "all" ? "muted" : "warning" },
          { text: "  ", tone: "muted" },
          { text: "f", tone: "key" },
          { text: ` ${t().keys.follow(autoScroll)}`, tone: autoScroll ? "active" : "muted" },
          { text: "  ", tone: "muted" },
          { text: "l", tone: "key" },
          { text: ` ${t().keys.log(logExpanded)}`, tone: "muted" },
        ],
      } : {}} />
      <Box flexDirection="column" height={eventLines}>
        {events.length === 0 ? <Text {...theme.paint("muted")}>{t().main.noEvents}</Text> : events.map((event, index) => (
          <Text key={`${event.at}-${index}`} wrap="truncate-end">
            <Text {...theme.paint("muted")}>{clock(event.at)}  </Text><Text {...theme.paint(event.tone)}>{event.icon} </Text><Text {...theme.paint("text")}>{event.text}</Text>
          </Text>
        ))}
      </Box>
      <Rule width={width} theme={theme} label={creditLabel()} />
      {snapshot.stopping
        ? <Text {...theme.paint("warning")}>{t().main.stopping}</Text>
        : <Keys items={keys} theme={theme} maxWidth={width} />}
    </Box>
  );
}
