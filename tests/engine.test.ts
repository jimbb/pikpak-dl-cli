import { afterAll, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { acceptShare } from "../src/auth/share-access";
import { AppError } from "../src/errors";
import { systemFiles } from "../src/platform/file-system";
import { Drive } from "../src/pikpak/drive";
import { ProviderError } from "../src/pikpak/protocol";
import { Engine, type RuntimeEvent } from "../src/runtime/engine";
import { FileWorkspace } from "../src/download/workspace";
import type { LocalFileSystem } from "../src/platform/files";
import type { PauseReason } from "../src/state/model";
import { advance, engineFixture } from "./fixtures/engine";

// 本地文件适配层在 macOS 与 Windows 上各有实现；Windows 实现背后是常驻桥接进程，测试结束时关闭。
const nativeFiles = ["darwin", "win32", "linux"].includes(process.platform);
let files: LocalFileSystem | undefined;
const localFiles = () => files ??= systemFiles();
afterAll(async () => { await files?.close(); });

const fixture = (count?: number, sizes?: number[]) => engineFixture(localFiles(), count, sizes);

test.if(nativeFiles)("分享总大小大于容量，逐文件转存、交付、按需回收，保留所有本地成果", async () => {
  const f = await fixture(); const signal = new AbortController().signal;
  try {
    for (let i = 0; i < 10 && await advance(f.engine, signal); i++) {}
    expect(f.store.summary("account", f.share.id)).toMatchObject({ status: "completed", total: 2, completed: 2 });
    expect(f.state.saves).toBe(2); expect(f.state.deleted).toEqual(["copy-1"]); expect(f.state.usage).toBe(50n);
    for (const file of f.store.files("account")) expect(await readFile(f.store.delivery("account", file.id)!.targetPath)).toEqual(f.sources.find(source => source.id === file.sourceId)!.bytes);
  } finally { await f.close(); }
});

test.if(nativeFiles)("已有同名文件校验一致时跳过转存与下载，大小模式允许无本地摘要", async () => {
  const f = await fixture(1); const signal = new AbortController().signal;
  try {
    await f.engine.scan(signal);
    const file = f.store.files("account")[0]!;
    const workspace = await FileWorkspace.open(f.store, "account", f.share.id, localFiles()); await workspace.close();
    const directory = join(f.root, "synthetic-share");
    await writeFile(join(directory, "file.bin"), f.sources[0]!.bytes);
    f.store.setConfig("existing_files", "skip-checksum");
    expect(await f.engine.presave(signal)).toBe(true);
    expect(f.store.file("account", file.id)).toMatchObject({ state: "completed", lastError: "existing_skipped" });
    expect(f.state.saves).toBe(0); expect(f.store.unresolved("account")).toEqual([]);
    expect(f.store.delivery("account", file.id)).toMatchObject({ verification: "gcid+sha256", tempPath: join(directory, "file.bin"), targetPath: join(directory, "file.bin") });
    expect(f.store.delivery("account", file.id)?.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(await readFile(join(directory, "file.bin"))).toEqual(f.sources[0]!.bytes);
  } finally { await f.close(); }
});

test.if(nativeFiles)("已有同名文件大小相同但内容不同：校验模式保留两份并下载新文件", async () => {
  const f = await fixture(1); const signal = new AbortController().signal;
  try {
    await f.engine.scan(signal);
    const file = f.store.files("account")[0]!;
    const workspace = await FileWorkspace.open(f.store, "account", f.share.id, localFiles()); await workspace.close();
    const directory = join(f.root, "synthetic-share"), original = Buffer.alloc(40, 9);
    await writeFile(join(directory, "file.bin"), original);
    f.store.setConfig("existing_files", "skip-checksum");
    expect(await f.engine.step(signal)).toBe(true);
    expect(f.store.file("account", file.id)).toMatchObject({ state: "completed", lastError: null });
    expect(f.state.saves).toBe(1);
    expect(await readFile(join(directory, "file.bin"))).toEqual(original);
    const delivery = f.store.delivery("account", file.id)!;
    expect(delivery.targetPath).not.toBe(join(directory, "file.bin"));
    expect(await readFile(delivery.targetPath)).toEqual(f.sources[0]!.bytes);
  } finally { await f.close(); }
});

test.if(nativeFiles)("已有同名文件按大小跳过时不读取内容，记录大小验证方式", async () => {
  const f = await fixture(1); const signal = new AbortController().signal;
  try {
    await f.engine.scan(signal);
    const file = f.store.files("account")[0]!;
    const workspace = await FileWorkspace.open(f.store, "account", f.share.id, localFiles()); await workspace.close();
    const directory = join(f.root, "synthetic-share");
    await writeFile(join(directory, "file.bin"), Buffer.alloc(40, 7));
    f.store.setConfig("existing_files", "skip-size");
    expect(await f.engine.step(signal)).toBe(true);
    expect(f.store.file("account", file.id)).toMatchObject({ state: "completed", lastError: "existing_skipped" });
    expect(f.state.saves).toBe(0);
    expect(f.store.delivery("account", file.id)).toMatchObject({ verification: "size", sha256: null, targetPath: join(directory, "file.bin") });
  } finally { await f.close(); }
});

test.if(nativeFiles)("指向分享目录的链接只扫描并下载该目录中的文件，相对路径从目录内容开始", async () => {
  const f = await fixture(); const signal = new AbortController().signal;
  try {
    f.store.cancel("account", f.share.id);
    const { share } = await acceptShare(f.store, f.secrets, { accountId: "account", shareId: "share", passCode: "demo", outputRoot: f.root, targetId: "folder" });
    for (let i = 0; i < 10 && await advance(f.engine, signal); i++) {}
    const files = f.store.files("account", share.id);
    expect(files.map(file => file.sourceId)).toEqual(["source-1"]);
    expect(f.store.summary("account", share.id)).toMatchObject({ status: "completed", total: 1, completed: 1 });
    expect(await readFile(f.store.delivery("account", files[0]!.id)!.targetPath)).toEqual(f.sources[1]!.bytes);
  } finally { await f.close(); }
});

test.if(nativeFiles)("步骤不扫描；扫描在认证、任务库暂停与限流期间等待，在用户暂停与下载相关的暂停期间照常进行", async () => {
  const f = await fixture(); const signal = new AbortController().signal; let requests = 0;
  const engine = new Engine(f.store, f.secrets, new Drive({ request: async (account, path, init = {}, before) => { requests++; return f.api.request(account, path, init, before); } }, "account"),
    localFiles(), () => {}, async (url, init) => { requests++; return f.fetch(url, init); }, async () => {});
  const clear = () => f.store.resume("account", { authenticated: true, permitted: true, writable: true, hasSpace: true, targetAvailable: true, trafficAvailable: true });
  try {
    expect(await engine.step(signal)).toBe(false); expect(requests).toBe(0);
    for (const reason of ["authentication", "permission", "database"] as const) {
      f.store.pause("account", reason); expect(await engine.scan(signal)).toBe(false); clear();
    }
    f.store.rateLimit("account", 60000); expect(await engine.scan(signal)).toBe(false);
    expect(requests).toBe(0); expect(f.store.share("account", f.share.id).scanStatus).toBe("pending");
    f.store.rateLimit("account", 0); f.store.setConfig("queue_paused", "1"); f.store.pause("account", "local_space");
    expect(await engine.scan(signal)).toBe(true);
    expect(f.store.share("account", f.share.id).scanStatus).toBe("complete"); expect(f.store.files("account")).toHaveLength(2);
    const scanned = requests; expect(scanned).toBeGreaterThan(0);
    expect(await engine.step(signal)).toBe(false); clear();
    expect(await engine.step(signal)).toBe(false);
    f.store.pause("account", "authentication"); f.store.setConfig("queue_paused", "0");
    expect(await engine.step(signal)).toBe(false);
    f.store.setConfig("queue_paused", "1"); f.store.clearAuthenticationPause("account");
    expect(await engine.step(signal)).toBe(false);
    expect(requests).toBe(scanned); expect(f.state.saves).toBe(0);
    f.store.setConfig("queue_paused", "0");
    expect(await engine.step(signal)).toBe(true);
    expect(f.state.saves).toBe(1); expect(await engine.scan(signal)).toBe(false);
  } finally { await f.close(); }
});

test.if(nativeFiles)("扫描引起账号暂停时，串行步骤中的下载也在安全点停止", async () => {
  const f = await fixture(1, [3 * 1024 * 1024]); f.state.limit = 10n ** 9n; const signal = new AbortController().signal;
  // 第一份数据之后挂起，直到中断：文件一直停在下载中。
  const fetch = async (url: string, init: RequestInit) => {
    const response = await f.fetch(url, init), bytes = new Uint8Array(await response.arrayBuffer());
    return new Response(new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(bytes.slice(0, 65536));
      init.signal?.addEventListener("abort", () => controller.error(Error("aborted")), { once: true });
    } }), { status: response.status, headers: response.headers });
  };
  const engine = new Engine(f.store, f.secrets, new Drive({ request: async (account, path, init = {}, before) => {
    if (path.includes("share_id=another-share")) throw new AppError("authorization_failed");
    return f.api.request(account, path, init, before);
  } }, "account"), localFiles(), () => {}, fetch, async () => {});
  try {
    await engine.scan(signal);
    const file = f.store.files("account")[0]!, running = engine.step(signal);
    while (f.store.file("account", file.id).state !== "downloading") await Bun.sleep(5);
    await acceptShare(f.store, f.secrets, { accountId: "account", shareId: "another-share", passCode: "demo", outputRoot: f.root });
    expect(await engine.scan(signal)).toBe(true);
    expect(f.store.paused("account")?.reason).toBe("authentication");
    expect(await running).toBe(false);
    expect(f.store.file("account", file.id)).toMatchObject({ state: "downloading", lastError: null });
  } finally { await f.close(); }
}, 20000);

test.if(nativeFiles)("阻止扫描的暂停在安全点停下正在进行的扫描，下载相关的暂停不影响扫描", async () => {
  const f = await fixture(); const signal = new AbortController().signal;
  // gated 时下一次读取分享清单挂起，直到 open 或请求被中断。
  let gated = true, waiting = false, details = 0, open: () => void = () => {};
  const engine = new Engine(f.store, f.secrets, new Drive({ request: async (account, path, init = {}, before) => {
    if (path.includes("/share/detail")) {
      details++;
      if (gated) {
        gated = false; waiting = true;
        await new Promise<void>((resolve, reject) => { open = resolve; init.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true }); })
          .finally(() => { waiting = false; });
      }
    }
    return f.api.request(account, path, init, before);
  } }, "account"), localFiles(), () => {}, f.fetch, async () => {});
  const pause = (reason: PauseReason) => (engine as unknown as { pause(reason: PauseReason): void }).pause(reason);
  try {
    let scanning = engine.scan(signal);
    while (!waiting) await Bun.sleep(5);
    pause("local_space"); open();
    expect(await scanning).toBe(true); expect(f.store.share("account", f.share.id).scanStatus).toBe("complete");
    f.store.resume("account", { authenticated: true, permitted: true, writable: true, hasSpace: true, targetAvailable: true, trafficAvailable: true });
    f.store.requestRescan("account", f.share.id); gated = true;
    scanning = engine.scan(signal);
    while (!waiting) await Bun.sleep(5);
    const before = details; engine.blockPersistence();
    expect(await scanning).toBe(false);
    expect(details).toBe(before); expect(f.store.share("account", f.share.id).scanStatus).toBe("active");
  } finally { open(); await f.close(); }
});

test.if(nativeFiles)("下载进度事件携带字节与大小，每秒最多 4 次", async () => {
  const f = await fixture(1, [64 * 1024]); const signal = new AbortController().signal; f.state.limit = 10n ** 9n;
  const events: Array<{ at: number; event: RuntimeEvent }> = [];
  // 把内容拆成 32 块、每块间隔 40 ms 推送（约 1.3 秒），覆盖多个节流窗口。
  const slow = async (url: string, init: RequestInit) => {
    const response = await f.fetch(url, init); const bytes = new Uint8Array(await response.arrayBuffer());
    const stream = new ReadableStream<Uint8Array>({ async start(controller) {
      for (let offset = 0; offset < bytes.length; offset += 2048) { controller.enqueue(bytes.slice(offset, offset + 2048)); await Bun.sleep(40); }
      controller.close();
    } });
    return new Response(stream, { status: response.status, headers: response.headers });
  };
  const engine = new Engine(f.store, f.secrets, new Drive(f.api, "account"), localFiles(), event => events.push({ at: Date.now(), event }), slow, async () => {});
  try {
    for (let i = 0; i < 5 && await advance(engine, signal); i++) {}
    const file = f.store.files("account")[0]!;
    expect(file.state).toBe("completed");
    const progress = events.filter(item => item.event.type === "progress");
    expect(progress.length).toBeGreaterThanOrEqual(3);
    for (const [index, item] of progress.entries()) {
      expect(item.event).toMatchObject({ id: file.id, size: 65536n });
      expect(item.event.bytes! > 0n && item.event.bytes! <= 65536n).toBe(true);
      const previous = progress[index - 1];
      if (previous) { expect(item.at - previous.at).toBeGreaterThanOrEqual(240); expect(item.event.bytes! > previous.event.bytes!).toBe(true); }
    }
  } finally { await f.close(); }
});

test.if(nativeFiles)("保存副本后分享失效，中断重开仍直接从副本完成下载", async () => {
  const f = await fixture(1); const abort = new AbortController();
  try {
    await f.engine.scan(abort.signal);
    const interrupted = new Engine(f.store, f.secrets, new Drive(f.api, "account"), localFiles(), () => {}, async (url, init) => {
      f.state.expired = true; abort.abort(); return f.fetch(url, init);
    }, async () => {});
    await interrupted.step(abort.signal);
    const before = f.state.sourceReads;
    await f.engine.reconcile(new AbortController().signal);
    await f.engine.step(new AbortController().signal);
    expect(f.state.sourceReads).toBe(before); expect(f.state.saves).toBe(1);
    expect(f.store.summary("account", f.share.id).status).toBe("completed");
  } finally { await f.close(); }
});

test.if(nativeFiles)("没有合法回收候选时等待，文件超过总容量时不删除", async () => {
  const f = await fixture(1); const signal = new AbortController().signal;
  try {
    f.state.usage = 60n; await f.engine.scan(signal); await f.engine.step(signal);
    expect(f.store.files("account")[0]?.state).toBe("waiting_space"); expect(await f.engine.step(signal)).toBe(false);
    expect(f.state.deleted).toHaveLength(0); expect(f.state.saves).toBe(0);
    const file = f.store.files("account")[0]!; f.store.retry("account", file.id); f.state.limit = 20n;
    await f.engine.step(signal);
    expect(f.store.file("account", file.id).lastError).toBe("file_exceeds_cloud_capacity"); expect(f.state.deleted).toHaveLength(0);
  } finally { await f.close(); }
});

test.if(nativeFiles)("转存被服务端以空间不足拒绝时等待云端空间，不标记待核对", async () => {
  const f = await fixture(1); const signal = new AbortController().signal;
  try {
    f.state.restoreSpaceError = true;
    await f.engine.scan(signal);
    expect(await f.engine.presave(signal)).toBe(true);
    const file = f.store.files("account")[0]!;
    expect(f.store.file("account", file.id)).toMatchObject({ state: "waiting_space", lastError: "cloud_space" });
    expect(f.store.unresolved("account")).toEqual([]);
    expect(await f.engine.presave(signal)).toBe(false);
    f.state.restoreSpaceError = false;
    f.store.retry("account", file.id);
    expect(await f.engine.step(signal)).toBe(true);
    expect(f.store.file("account", file.id).state).toBe("completed");
  } finally { await f.close(); }
});

test.if(nativeFiles)("大文件等待空间时继续较小文件，不忙循环", async () => {
  const f = await fixture(2, [40, 5]); const signal = new AbortController().signal;
  try {
    f.state.usage = 50n;
    for (let i = 0; i < 10 && await advance(f.engine, signal); i++) {}
    const files = f.store.files("account");
    expect(files.find(file => file.size === 40n)?.state).toBe("waiting_space");
    expect(files.find(file => file.size === 5n)?.state).toBe("completed");
    expect(await f.engine.step(signal)).toBe(false); expect(f.state.deleted).toHaveLength(0);
  } finally { await f.close(); }
});

test.if(nativeFiles)("已确认副本丢失时有界重新保存，不需要重新下载有效前缀", async () => {
  const f = await fixture(1); const abort = new AbortController();
  try {
    await f.engine.scan(abort.signal);
    const stopped = new Engine(f.store, f.secrets, new Drive(f.api, "account"), localFiles(), () => {}, async (url, init) => {
      abort.abort(); return f.fetch(url, init);
    }, async () => {});
    await stopped.step(abort.signal);
    f.state.cloud.delete("copy-1"); f.state.usage = 10n;
    await f.engine.step(new AbortController().signal);
    expect(f.state.saves).toBe(2);
    const file = f.store.files("account")[0]!;
    expect(file.state).toBe("completed"); expect(file.retries).toBe(1n);
    expect(f.state.deleted).toHaveLength(0);
  } finally { await f.close(); }
});

test.if(nativeFiles)("本地空间不足和数据库失败暂停执行，不触发云端清理", async () => {
  const f = await fixture(1); const signal = new AbortController().signal;
  try {
    await f.engine.scan(signal);
    const lowSpace: LocalFileSystem = { close: async () => {}, root: async path => {
      const root = await localFiles().root(path);
      return { identity: () => root.identity(), child: (name, create) => root.child(name, create), file: (name, create, readOnly) => root.file(name, create, readOnly),
        publish: (name, target, targetName) => root.publish(name, target, targetName), removeFile: (name, expected) => root.removeFile(name, expected),
        close: () => root.close(), sync: () => root.sync(), freeBytes: async () => 0n };
    } };
    const engine = new Engine(f.store, f.secrets, new Drive(f.api, "account"), lowSpace, () => {}, f.fetch);
    await engine.step(signal); expect(f.store.paused("account")?.reason).toBe("local_space"); expect(f.state.saves).toBe(0);
    f.store.cancel("account", f.share.id); f.store.recheckCancelledPause("account"); expect(f.store.paused("account")).toBe(null);
    expect(f.state.deleted).toHaveLength(0);
  } finally { await f.close(); }
  const broken = await fixture(1);
  try {
    await broken.engine.scan(signal);
    broken.store.checkpoint = () => { throw Object.assign(Error("synthetic-write-failure"), { code: "SQLITE_READONLY" }); };
    await broken.engine.step(signal);
    expect(broken.store.paused("account")?.reason).toBe("database");
    expect(await broken.engine.step(signal)).toBe(false); expect(broken.state.deleted).toHaveLength(0);
  } finally { await broken.close(); }
});

test.if(nativeFiles)("流量额度只读验证后才恢复，限流遵守等待而不删除", async () => {
  const f = await fixture(1); const signal = new AbortController().signal;
  try {
    await f.engine.scan(signal);
    const quota = new Engine(f.store, f.secrets, new Drive(f.api, "account"), localFiles(), () => {}, async () => new Response(null, { status: 402 }));
    await quota.step(signal); expect(f.store.paused("account")?.reason).toBe("traffic_quota");
    await quota.resumeTrafficPause(signal); expect(f.store.paused("account")?.reason).toBe("traffic_quota");
    await f.engine.resumeTrafficPause(signal); expect(f.store.paused("account")).toBe(null);
    await f.engine.step(signal); expect(f.store.files("account")[0]?.state).toBe("completed"); expect(f.state.deleted).toHaveLength(0);
  } finally { await f.close(); }
  const limited = await fixture(1);
  try {
    await limited.engine.scan(signal);
    const rate = new Engine(limited.store, limited.secrets, new Drive(limited.api, "account"), localFiles(), () => {}, async () => new Response(null, { status: 429, headers: { "retry-after": "60" } }));
    await rate.step(signal); expect(limited.store.rateLimited("account")).toBe(true);
    expect(await rate.step(signal)).toBe(false); expect(limited.state.deleted).toHaveLength(0);
  } finally { await limited.close(); }
});

test.if(nativeFiles)("副本缺失但源已更新时不拼接旧版，模糊 404 不自动重转存", async () => {
  for (const mode of ["changed", "ambiguous"] as const) {
    const f = await fixture(1); const abort = new AbortController();
    try {
      await f.engine.scan(abort.signal);
      const interrupted = new Engine(f.store, f.secrets, new Drive(f.api, "account"), localFiles(), () => {}, async (url, init) => { abort.abort(); return f.fetch(url, init); }, async () => {});
      await interrupted.step(abort.signal);
      const file = f.store.files("account")[0]!;
      if (mode === "changed") {
        f.state.cloud.delete("copy-1"); f.state.usage = 10n; f.sources[0]!.hash = "b".repeat(40);
      } else {
        const request = f.api.request;
        f.api.request = async (account, path, init, before) => {
          if (path.endsWith("/files/copy-1")) throw new ProviderError("metadata", "not_found", 404);
          return request(account, path, init, before);
        };
      }
      await f.engine.step(new AbortController().signal);
      expect(f.state.saves).toBe(1); expect(f.state.deleted).toHaveLength(0);
      expect(f.store.file("account", file.id).lastError).toBe(mode === "changed" ? "version_changed" : "needs_reconciliation");
    } finally { await f.close(); }
  }
});

test.if(nativeFiles)("每次断开前都有进展时不耗尽文件级重试预算", async () => {
  const f = await fixture(1); const signal = new AbortController().signal; let attempts = 0;
  // 每个请求只给出 5 字节就断开，40 字节的文件要断 7 次；每次都保存了新进度，重试次数从头计算。
  const engine = new Engine(f.store, f.secrets, new Drive(f.api, "account"), localFiles(), () => {}, async (url, init) => {
    const response = await f.fetch(url, init);
    if (!url.endsWith("copy-1") || response.status !== 206 || !(init.headers as Record<string, string>).Range?.startsWith("bytes=")) return response;
    attempts++;
    const body = new Uint8Array(await response.arrayBuffer());
    return new Response(body.slice(0, 5), { status: 206, headers: response.headers });
  }, async () => {});
  try {
    for (let step = 0; step < 24; step++) {
      if (!await advance(engine, signal) && f.store.files("account")[0]!.state === "completed") break;
      const db = new Database(join(f.root, "db.sqlite")); db.exec("UPDATE files SET retry_at=0 WHERE state='retry_wait'"); db.close();
    }
    const file = f.store.files("account")[0]!;
    expect(attempts).toBeGreaterThan(4);
    expect(file.state).toBe("completed"); expect(file.retries).toBe(1n);
  } finally { await f.close(); }
});

test.if(nativeFiles)("部分失败耗尽预算后显式重试，成功版本即使本地缺失也不重下", async () => {
  const f = await fixture(); const signal = new AbortController().signal; let failing = true, successfulReads = 0;
  const engine = new Engine(f.store, f.secrets, new Drive(f.api, "account"), localFiles(), () => {}, async (url, init) => {
    if (url.endsWith("copy-2") && failing) throw Error("temporary-network-error");
    if (url.endsWith("copy-1")) successfulReads++;
    return f.fetch(url, init);
  }, async () => {});
  try {
    for (let step = 0; step < 12; step++) {
      await advance(engine, signal);
      const db = new Database(join(f.root, "db.sqlite")); db.exec("UPDATE files SET retry_at=0 WHERE state='retry_wait'"); db.close();
    }
    const files = f.store.files("account"), completed = files.find(file => file.state === "completed")!, failed = files.find(file => file.state === "failed")!;
    expect(failed.retries).toBe(3n); expect(f.store.summary("account", f.share.id).status).toBe("partial");
    await rm(f.store.delivery("account", completed.id)!.targetPath);
    failing = false; f.store.retry("account", f.share.id);
    for (let step = 0; step < 8 && await advance(engine, signal); step++) {}
    expect(f.store.summary("account", f.share.id).status).toBe("completed");
    expect(f.state.saves).toBe(2); expect(successfulReads).toBe(1);
  } finally { await f.close(); }
});

test.if(nativeFiles)("取消永久不可用目标上的任务后，其他目标继续执行", async () => {
  const f = await fixture(1); const otherRoot = await mkdtemp(join(tmpdir(), "pikpak-other-target-")); const signal = new AbortController().signal;
  const filesystem: LocalFileSystem = { close: async () => {}, root: async path => {
    if (path === f.root) throw Object.assign(Error("missing-volume"), { code: "ENODEV" });
    return localFiles().root(path);
  } };
  const engine = new Engine(f.store, f.secrets, new Drive(f.api, "account"), filesystem, () => {}, f.fetch, async () => {});
  try {
    await engine.scan(signal); await engine.step(signal);
    expect(f.store.paused("account")?.reason).toBe("target_unavailable");
    f.store.cancel("account", f.share.id); f.store.recheckCancelledPause("account");
    const next = await acceptShare(f.store, f.secrets, { accountId: "account", shareId: "another-share", passCode: "demo", outputRoot: otherRoot });
    for (let step = 0; step < 8 && await advance(engine, signal); step++) {}
    expect(f.store.summary("account", next.share.id).status).toBe("completed");
    expect(f.store.share("account", f.share.id).cancelled).toBe(true); expect(f.state.deleted).toHaveLength(0);
  } finally { await f.close(); await rm(otherRoot, { recursive: true, force: true }); }
});

const twoChunks = 2 * 8388608 + 4099;
const rangeStart = (init: RequestInit) => Number(/^bytes=(\d+)-/.exec(new Headers(init.headers).get("range")!)![1]);

test.if(nativeFiles)("引擎按配置连接数走分段路径，进度单调增加，记住限流后降低的并发；单连接配置走顺序路径", async () => {
  const signal = new AbortController().signal;
  const f = await fixture(1, [twoChunks]); f.state.limit = 10n ** 12n;
  const events: RuntimeEvent[] = []; let limitedOnce = false;
  const fetch = async (url: string, init: RequestInit) => {
    if (rangeStart(init) === 8388608 && !limitedOnce) { limitedOnce = true; return new Response(null, { status: 429, headers: { "retry-after": "1" } }); }
    return f.fetch(url, init);
  };
  const engine = new Engine(f.store, f.secrets, new Drive(f.api, "account"), localFiles(), event => events.push(event), fetch, async () => {});
  try {
    for (let i = 0; i < 6 && await advance(engine, signal); i++) {}
    const file = f.store.files("account")[0]!;
    expect(file.state).toBe("completed"); expect(limitedOnce).toBe(true);
    expect(f.store.delivery("account", file.id)?.ranges?.mode).toBe("parallel");
    expect(await readFile(f.store.delivery("account", file.id)!.targetPath)).toEqual(f.sources[0]!.bytes);
    expect((engine as unknown as { concurrency: Map<string, number> }).concurrency.get("account")).toBe(2);
    const progress = events.filter(event => event.type === "progress");
    for (const [index, event] of progress.entries()) {
      expect(event).toMatchObject({ id: file.id, size: BigInt(twoChunks) });
      if (index > 0) expect(event.bytes! >= progress[index - 1]!.bytes!).toBe(true);
    }
    expect(f.state.deleted).toHaveLength(0);
  } finally { await f.close(); }
  const single = await fixture(1, [twoChunks]); single.state.limit = 10n ** 12n; single.store.setConfig("download_connections", "1");
  try {
    for (let i = 0; i < 6 && await advance(single.engine, signal); i++) {}
    const file = single.store.files("account")[0]!;
    expect(file.state).toBe("completed"); expect(single.store.delivery("account", file.id)?.ranges).toBe(null);
  } finally { await single.close(); }
}, 60000);

test.if(nativeFiles)("分段下载升级上报的限流走账号限流路径，不消耗回收、不删除云端副本", async () => {
  const signal = new AbortController().signal;
  const f = await fixture(1, [twoChunks]); f.state.limit = 10n ** 12n;
  try {
    await f.engine.scan(signal);
    const limited = new Engine(f.store, f.secrets, new Drive(f.api, "account"), localFiles(), () => {},
      async () => new Response(null, { status: 429, headers: { "retry-after": "61" } }), async () => {});
    await limited.step(signal);
    const file = f.store.files("account")[0]!;
    expect(f.store.rateLimited("account")).toBe(true); expect(file.state).toBe("retry_wait"); expect(file.lastError).toBe("rate_limited");
    expect(await limited.step(signal)).toBe(false); expect(f.state.deleted).toHaveLength(0);
  } finally { await f.close(); }
}, 60000);

test.if(nativeFiles)("发布遇本地文件短暂占用（EBUSY）按临时占用重试，释放后无需重下直接完成", async () => {
  const f = await fixture(1); const signal = new AbortController().signal;
  let busy = true;
  const wrap = (dir: Awaited<ReturnType<LocalFileSystem["root"]>>): Awaited<ReturnType<LocalFileSystem["root"]>> & { inner: typeof dir } => ({
    inner: dir, identity: () => dir.identity(), freeBytes: () => dir.freeBytes(),
    child: async (name, create) => wrap(await dir.child(name, create)),
    file: (name, create, readOnly) => dir.file(name, create, readOnly),
    publish: async (name, target, targetName) => {
      if (busy) { busy = false; throw Object.assign(Error("EBUSY"), { code: "EBUSY" }); }
      return dir.publish(name, (target as { inner?: typeof dir }).inner ?? target, targetName);
    },
    removeFile: (name, expected) => dir.removeFile(name, expected), sync: () => dir.sync(), close: () => dir.close(),
  });
  const fs: LocalFileSystem = { root: async path => wrap(await localFiles().root(path)), close: async () => {} };
  const engine = new Engine(f.store, f.secrets, new Drive(f.api, "account"), fs, () => {}, f.fetch, async () => {});
  try {
    await engine.scan(signal);
    await engine.step(signal);
    const file = f.store.files("account")[0]!;
    expect(file.state).toBe("reconciling"); expect(file.lastError).toBe("local_file_busy");
    const db = new Database(join(f.root, "db.sqlite")); db.exec("UPDATE files SET retry_at=0 WHERE id='" + file.id + "'"); db.close();
    await engine.step(signal);
    expect(f.store.file("account", file.id)).toMatchObject({ state: "completed", lastError: null });
    expect(f.state.saves).toBe(1);
    expect(await readFile(f.store.delivery("account", file.id)!.targetPath)).toEqual(f.sources[0]!.bytes);
  } finally { await f.close(); }
});

test.if(nativeFiles)("启动核对可恢复处于 needs_attention 的发布与转存任务，并处理云端已删副本", async () => {
  // 1) 发布曾失败落入 needs_attention：重启核对迁回 reconciling 并完成发布。
  const pub = await fixture(1); const signal = new AbortController().signal;
  let failPublish = true;
  const wrapPub = (dir: Awaited<ReturnType<LocalFileSystem["root"]>>): Awaited<ReturnType<LocalFileSystem["root"]>> & { inner: typeof dir } => ({
    inner: dir, identity: () => dir.identity(), freeBytes: () => dir.freeBytes(),
    child: async (name, create) => wrapPub(await dir.child(name, create)),
    file: (name, create, readOnly) => dir.file(name, create, readOnly),
    publish: async (name, target, targetName) => {
      if (failPublish) { failPublish = false; throw Error("native-failure"); }
      return dir.publish(name, (target as { inner?: typeof dir }).inner ?? target, targetName);
    },
    removeFile: (name, expected) => dir.removeFile(name, expected), sync: () => dir.sync(), close: () => dir.close(),
  });
  const pubFs: LocalFileSystem = { root: async path => wrapPub(await localFiles().root(path)), close: async () => {} };
  const pubEngine = new Engine(pub.store, pub.secrets, new Drive(pub.api, "account"), pubFs, () => {}, pub.fetch, async () => {});
  try {
    await pubEngine.scan(signal);
    await pubEngine.step(signal);
    const file = pub.store.files("account")[0]!;
    expect(file.state).toBe("needs_attention");
    await pubEngine.reconcile(signal);
    expect(pub.store.file("account", file.id)).toMatchObject({ state: "completed", lastError: null });
    expect(await readFile(pub.store.delivery("account", file.id)!.targetPath)).toEqual(pub.sources[0]!.bytes);
  } finally { await pub.close(); }

  // 2) 转存曾落入 needs_attention 且云端副本后来已被删除：重启核对确认旧意图、恢复 ready 并重新转存下载完成。
  const missing = await fixture(1);
  try {
    await missing.engine.scan(signal);
    const file = missing.store.files("account")[0]!;
    missing.store.transition("account", file.id, "ready");
    const op = missing.store.beginOperation("account", file.id, "restore", { sent: true, deadline: Date.now() + 60000, polls: 0 });
    missing.store.updateOperation("account", op, { status: "attention", taskId: "task-missing" });
    missing.store.fileError("account", file.id, "operation_needs_reconciliation", true);
    const baseRequest = missing.api.request;
    missing.api.request = async (account, path, init, before) => {
      if (path.endsWith("/tasks/task-missing")) return { id: "task-missing", type: "restore", phase: "PHASE_TYPE_COMPLETE", params: { trace_file_ids: { [file.sourceId]: "gone-copy" } } };
      if (path.endsWith("/files/gone-copy")) throw new ProviderError("drive", "file_not_found", 404);
      return baseRequest(account, path, init, before);
    };
    const engine = new Engine(missing.store, missing.secrets, new Drive(missing.api, "account"), localFiles(), () => {}, missing.fetch, async () => {});
    await engine.reconcile(signal);
    expect(missing.store.unresolved("account")).toEqual([]);
    expect(missing.store.file("account", file.id)).toMatchObject({ state: "ready", lastError: null });
    await engine.step(signal);
    expect(missing.store.file("account", file.id).state).toBe("completed");
  } finally { await missing.close(); }
});

test.if(nativeFiles)("下载期间刷新元数据遇到 404 file_not_found 触发有界重新转存而非待核对", async () => {
  const f = await fixture(1); const signal = new AbortController().signal;
  let reads = 0;
  const baseRequest = f.api.request;
  f.api.request = async (account, path, init, before) => {
    if (path.endsWith("/files/copy-1") && ++reads === 2) {
      f.state.cloud.delete("copy-1"); f.state.usage = 10n;
      throw new ProviderError("drive", "file_not_found", 404);
    }
    return baseRequest(account, path, init, before);
  };
  const engine = new Engine(f.store, f.secrets, new Drive(f.api, "account"), localFiles(), () => {}, f.fetch, async () => {});
  try {
    await engine.scan(signal);
    await engine.step(signal);
    const file = f.store.files("account")[0]!;
    expect(file.state).toBe("ready"); expect(file.retries).toBe(1n); expect(file.lastError).toBeNull();
    await engine.step(signal);
    expect(f.store.file("account", file.id).state).toBe("completed");
    expect(f.state.saves).toBe(2);
  } finally { await f.close(); }
});

test.if(nativeFiles)("reconciling 状态遇临时网络错误时保留核对状态并退避，不触发数据库暂停", async () => {
  const f = await fixture(1); const signal = new AbortController().signal;
  try {
    await f.engine.scan(signal);
    const file = f.store.files("account")[0]!;
    f.store.transition("account", file.id, "ready");
    const op = f.store.beginOperation("account", file.id, "restore", { sent: true, deadline: Date.now() + 60000, polls: 0 });
    f.store.updateOperation("account", op, { status: "submitted", taskId: "task-net" });
    f.store.fileError("account", file.id, "needs_reconciliation", true);
    f.store.retry("account", file.id);
    expect(f.store.file("account", file.id).state).toBe("reconciling");
    const baseRequest = f.api.request;
    f.api.request = async (account, path, init, before) => {
      if (path.endsWith("/tasks/task-net")) throw new ProviderError("drive", "network-error");
      return baseRequest(account, path, init, before);
    };
    const engine = new Engine(f.store, f.secrets, new Drive(f.api, "account"), localFiles(), () => {}, f.fetch, async () => {});
    expect(await engine.step(signal)).toBe(true);
    expect(f.store.paused("account")).toBeNull();
    expect(f.store.file("account", file.id)).toMatchObject({ state: "reconciling", lastError: "remote_request_failed", retries: 1n });
  } finally { await f.close(); }
});

test.if(nativeFiles)("预先转存同名跳过与串行步骤并发准备同一分享目录时不发生竞争", async () => {
  const f = await fixture(2); f.state.limit = 10n ** 9n; const signal = new AbortController().signal;
  f.store.setConfig("existing_files", "skip-size");
  try {
    await f.engine.scan(signal);
    await Promise.all([f.engine.presave(signal), f.engine.step(signal)]);
    expect(f.store.paused("account")).toBeNull();
    for (let i = 0; i < 6 && await advance(f.engine, signal); i++) {}
    expect(f.store.summary("account", f.share.id)).toMatchObject({ status: "completed", total: 2, completed: 2 });
  } finally { await f.close(); }
});

test.if(nativeFiles)("启动核对完成发布时发出进度与 completed 事件并记录体积与耗时", async () => {
  const signal = new AbortController().signal;
  const f = await fixture(1);
  const base = localFiles();
  let blocked = true;
  const wrapPublish = (dir: Awaited<ReturnType<LocalFileSystem["root"]>>): Awaited<ReturnType<LocalFileSystem["root"]>> & { inner: typeof dir } => ({
    inner: dir,
    identity: () => dir.identity(),
    freeBytes: () => dir.freeBytes(),
    child: async (name, create) => wrapPublish(await dir.child(name, create)),
    file: (name, create, readOnly) => dir.file(name, create, readOnly),
    publish: async (name, target, targetName) => {
      if (blocked) { blocked = false; throw Object.assign(Error("native-failure"), { code: "native-failure" }); }
      return dir.publish(name, (target as { inner?: typeof dir }).inner ?? target, targetName);
    },
    removeFile: (name, expected) => dir.removeFile(name, expected),
    sync: () => dir.sync(),
    close: () => dir.close(),
  });
  const fs: LocalFileSystem = { root: async path => wrapPublish(await base.root(path)), close: async () => {} };
  const events: Array<{ type: string; id?: string; bytes?: bigint; size?: bigint }> = [];
  const logs: Array<{ event: string; fields?: Record<string, unknown> | undefined }> = [];
  const engine = new Engine(f.store, f.secrets, new Drive(f.api, "account"), fs, event => events.push(event), f.fetch, async () => {}, {
    logger: { log: (_, event, fields) => logs.push({ event, fields }) },
  });
  try {
    await engine.scan(signal);
    await engine.step(signal);
    const file = f.store.files("account")[0]!;
    expect(file.state).toBe("needs_attention");
    events.length = 0; logs.length = 0;
    await engine.reconcile(signal);
    expect(f.store.file("account", file.id).state).toBe("completed");
    expect(events.some(e => e.type === "progress" && e.id === file.id && e.bytes === file.size)).toBe(true);
    expect(events.some(e => e.type === "completed" && e.id === file.id)).toBe(true);
    const okLog = logs.find(entry => entry.event === "reconcile.ok");
    expect(okLog?.fields?.size).toBe(file.size);
    expect(typeof okLog?.fields?.elapsedMs).toBe("number");
  } finally { await f.close(); }
});

test.if(nativeFiles)("启动核对在每个待核对项前调用回调以便消费排队命令；空间充裕时续传不重复读回前缀", async () => {
  const signal = new AbortController().signal;
  // 1) reconcile 项间回调：2 个待核对项应在每项之前触发 beforeItem。
  const f = await fixture(2);
  try {
    await f.engine.scan(signal);
    const [f1, f2] = f.store.files("account");
    f.store.beginOperation("account", f1!.id, "restore", { sent: false });
    f.store.beginOperation("account", f2!.id, "restore", { sent: false });
    let drained = 0;
    await f.engine.reconcile(signal, async () => { drained++; });
    expect(drained).toBe(2);
    expect(f.store.unresolved("account")).toEqual([]);
  } finally { await f.close(); }

  // 2) 磁盘剩余空间充裕时续传只读回一次前缀（跳过预检 remainingBytes 的重复哈希）。
  const size = 64 * 1024, half = 32 * 1024;
  const g = await fixture(1, [size]);
  g.state.limit = 10n ** 9n;
  const base = localFiles();
  let totalBytesRead = 0n;
  const wrapCount = (dir: Awaited<ReturnType<LocalFileSystem["root"]>>): Awaited<ReturnType<LocalFileSystem["root"]>> & { inner: typeof dir } => ({
    inner: dir,
    identity: () => dir.identity(),
    freeBytes: async () => 10n * 1024n * 1024n * 1024n,
    child: async (name, create) => wrapCount(await dir.child(name, create)),
    file: async (name, create, readOnly) => {
      const handle = await dir.file(name, create, readOnly);
      return {
        info: () => handle.info(),
        read: async (pos, len) => {
          const buf = await handle.read(pos, len);
          totalBytesRead += BigInt(buf.byteLength);
          return buf;
        },
        write: (pos, data) => handle.write(pos, data),
        truncate: s => handle.truncate(s), sync: () => handle.sync(), close: () => handle.close(),
      };
    },
    publish: (name, target, targetName) => dir.publish(name, (target as { inner?: typeof dir }).inner ?? target, targetName),
    removeFile: (name, expected) => dir.removeFile(name, expected),
    sync: () => dir.sync(),
    close: () => dir.close(),
  });
  const fs: LocalFileSystem = { root: async path => wrapCount(await base.root(path)), close: async () => {} };
  const engine = new Engine(g.store, g.secrets, new Drive(g.api, "account"), fs, () => {}, g.fetch, async () => {});
  try {
    await engine.scan(signal);
    const file = g.store.files("account")[0]!;
    // 准备已有半个文件的有效检查点（顺序模式），模拟断点续传。
    const ws = await (await import("../src/download/workspace")).FileWorkspace.open(g.store, "account", g.share.id, fs);
    try {
      const temp = await ws.temporary(file);
      const { ContentHasher } = await import("../src/download/gcid");
      const firstHalf = g.sources[0]!.bytes.subarray(0, half);
      await temp.write(0n, firstHalf); await temp.sync(); await temp.close();
      const h = new ContentHasher(file.size); h.update(firstHalf);
      g.store.transition("account", file.id, "ready");
      g.store.transition("account", file.id, "downloading");
      g.store.checkpoint("account", file.id, BigInt(half), h.prefixDigest());
      g.store.transientFailure("account", file.id, "network_failure", 0);
      g.store.retry("account", file.id);
    } finally { await ws.close(); }
    totalBytesRead = 0n;
    await engine.step(signal);
    expect(g.store.file("account", file.id).state).toBe("completed");
    // 顺序路径只会在 download 恢复前缀读一遍（half）+ 完成后整文件读回校验一遍（size），不再多出预检 remainingBytes 的一遍（half）。
    expect(totalBytesRead).toBe(BigInt(half + size));
  } finally { await g.close(); }
});


