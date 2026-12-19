import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppError, publicError } from "../src/errors";
import { DownloadError } from "../src/download/download-error";
import { ProviderError } from "../src/pikpak/protocol";
import { Drive } from "../src/pikpak/drive";
import { Engine } from "../src/runtime/engine";
import { describeErrorForLog, FileLogger, formatLogLine, logFilePath, readRecentLogs, rotatedLogFilePath, sanitizeLogValue } from "../src/runtime/logger";
import { isAuthPauseError } from "../src/runtime/watch";
import { acquireQueueLock } from "../src/state/lock";
import { Store } from "../src/state/store";
import { acceptShare } from "../src/auth/share-access";
import { ContentHasher } from "../src/download/gcid";
import { chineseEnv } from "./fixtures/language";
import { engineFixture } from "./fixtures/engine";
import { systemFiles } from "../src/platform/file-system";

const nativeFiles = ["darwin", "win32", "linux"].includes(process.platform);

test("日志脱敏：拒绝凭据、链接、路径与任意错误消息，保留受控诊断标签", () => {
  expect(sanitizeLogValue("publish.temp_still_present")).toBe("publish.temp_still_present");
  expect(sanitizeLogValue(404)).toBe("404");
  expect(sanitizeLogValue(1234n)).toBe("1234");
  expect(sanitizeLogValue(true)).toBe("true");
  expect(sanitizeLogValue("https://mypikpak.com/s/V123456")).toBe("[redacted]");
  expect(sanitizeLogValue("https://dl.mypikpak.net/x?token=secret-token")).toBe("[redacted]");
  expect(sanitizeLogValue("Bearer eyJhbGciOiJIUzI1NiJ9.secret")).toBe("[redacted]");
  expect(sanitizeLogValue("C:\\Users\\secret\\movie.mp4")).toBe("[redacted]");
  expect(sanitizeLogValue("a=b")).toBe("[redacted]");

  const safeApp = new AppError("needs_reconciliation", "publish.temp_still_present");
  expect(safeApp.detail).toBe("publish.temp_still_present");
  expect(publicError(safeApp)).not.toContain("publish.temp_still_present");
  expect(describeErrorForLog(safeApp)).toEqual({
    errorType: "AppError", errorCode: "needs_reconciliation", errorDetail: "publish.temp_still_present",
  });

  // 不合规的 detail 会被构造器丢弃，绝不进入日志。
  const unsafeApp = new AppError("needs_reconciliation", "https://mypikpak.com/s/secret");
  expect(unsafeApp.detail).toBeUndefined();
  expect(describeErrorForLog(unsafeApp)).toEqual({ errorType: "AppError", errorCode: "needs_reconciliation" });

  expect(describeErrorForLog(new ProviderError("drive", "provider-error", 400, undefined, 9))).toEqual({
    errorType: "ProviderError", providerStage: "drive", providerReason: "provider-error", httpStatus: 400, providerErrorCode: 9,
  });
  expect(describeErrorForLog(new DownloadError("truncated_content"))).toEqual({
    errorType: "DownloadError", errorCode: "truncated_content",
  });

  const bridgeErr = Object.assign(new Error("EBUSY"), { code: "EBUSY", detail: "publish.publish.rename.win32_32" });
  expect(describeErrorForLog(bridgeErr)).toEqual({
    errorType: "Error", errorCode: "EBUSY", errorDetail: "publish.publish.rename.win32_32",
  });

  // 任意底层错误消息不得写入日志。
  const leaky = new Error("GET https://dl.mypikpak.net/signed?pass=9999 Bearer secret-jwt failed at /home/alice/private.mkv");
  const line = formatLogLine("ERROR", "engine.failed", describeErrorForLog(leaky), new Date("2026-12-19T15:00:00.000Z"));
  expect(line).toBe("2026-12-19T15:00:00.000Z [ERROR] engine.failed errorType=Error\n");
  expect(line).not.toContain("mypikpak");
  expect(line).not.toContain("secret");
  expect(line).not.toContain("private.mkv");
});

test("FileLogger 按上限轮转日志并跨文件读取尾部；遇符号链接或不可写路径静默跳过", async () => {
  const root = await mkdtemp(join(tmpdir(), "pikpak-logger-test-"));
  try {
    const file = logFilePath(root);
    const rotated = rotatedLogFilePath(file);
    let tick = Date.parse("2026-12-19T15:00:00.000Z");
    const logger = new FileLogger(file, { maxBytes: 1024, now: () => new Date(tick += 1000) });
    for (let i = 1; i <= 15; i++) logger.log("INFO", "test.entry", { seq: i, tag: "padding_token_0123456789_abcdef" });

    const currentText = await readFile(file, "utf8");
    const rotatedText = await readFile(rotated, "utf8");
    expect(rotatedText.length).toBeGreaterThanOrEqual(1024);
    expect(currentText.length).toBeGreaterThan(0);

    // 跨轮转文件读取最后 10 行应包含新旧文件的连续记录。
    const recent = await readRecentLogs(file, 10);
    expect(recent.exists).toBe(true);
    expect(recent.lines).toHaveLength(10);
    expect(recent.lines.at(-1)).toContain("seq=15");
    expect(recent.lines[0]).toContain("seq=6");

    // 继续写入多次触发再次轮转，总文件大小保持有界（最多保留两份）。
    for (let i = 16; i <= 40; i++) logger.log("INFO", "test.entry", { seq: i, tag: "padding_token_0123456789_abcdef" });
    const bounded = (await readFile(file, "utf8")).length + (await readFile(rotated, "utf8")).length;
    expect(bounded).toBeLessThan(3072);

    // 符号链接目标不得被写入。
    if (process.platform !== "win32") {
      const target = join(root, "outside.txt");
      const link = join(root, "link.log");
      await writeFile(target, "original\n");
      await symlink(target, link);
      new FileLogger(link).log("ERROR", "should.skip", { seq: 1 });
      expect(await readFile(target, "utf8")).toBe("original\n");
    }

    // 无法创建目录时静默忽略，不抛异常。
    const blocker = join(root, "not-a-dir");
    await writeFile(blocker, "file");
    expect(() => new FileLogger(join(blocker, "logs", "runtime.log")).log("INFO", "noop")).not.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test.if(nativeFiles)("Engine 将启动核对与失败详情写入诊断日志，且不泄露链接、提取码、签名地址或文件名", async () => {
  const files = systemFiles();
  const root = await mkdtemp(join(tmpdir(), "pikpak-engine-log-"));
  const logPath = logFilePath(root);
  const logger = new FileLogger(logPath);
  const fixture = await engineFixture(files, 1);
  try {
    // 1. 让转存任务返回 PHASE_TYPE_ERROR 带 error_detail，验证 engine.failed 记录完整诊断标签。
    const api = {
      request: async (account: string, path: string, init: RequestInit = {}, before?: () => void) => {
        if (path.includes("/tasks/")) {
          before?.();
          return { id: path.split("/").at(-1)!, type: "restore", phase: "PHASE_TYPE_ERROR", message: "failed", params: { error_detail: "share_file_banned" } };
        }
        return fixture.api.request(account, path, init, before);
      },
    };
    const engine = new Engine(fixture.store, fixture.secrets, new Drive(api, "account"), files, () => {}, fixture.fetch, async () => {}, { logger });
    const signal = new AbortController().signal;
    expect(await engine.scan(signal)).toBe(true);
    expect(await engine.step(signal)).toBe(true);

    const fileRecord = fixture.store.files("account", fixture.share.id)[0]!;
    expect(fileRecord.state).toBe("needs_attention");

    // 2. 启动核对再次遇到同一未决转存任务，验证 reconcile.start / reconcile.item / reconcile.failed 记录。
    await engine.reconcile(signal);

    const content = await readFile(logPath, "utf8");
    expect(content).toContain("[ERROR] engine.failed");
    expect(content).toContain(`file=${fileRecord.id}`);
    expect(content).toContain("errorType=AppError");
    expect(content).toContain("errorCode=needs_reconciliation");
    expect(content).toContain("errorDetail=restore.task_error.share_file_banned");
    expect(content).toContain("[INFO] reconcile.start pending=1");
    expect(content).toContain("[ERROR] reconcile.failed");
    // 不记录 progress，也不泄露分享提取码、签名 URL 或文件名。
    expect(content).not.toContain("event.progress");
    expect(content).not.toContain("demo");
    expect(content).not.toContain("example.mypikpak.net");
    expect(content).not.toContain("file.bin");
    expect(content).not.toContain("synthetic-share");
  } finally {
    await fixture.close();
    await files.close();
    await rm(root, { recursive: true, force: true });
  }
}, 20000);

test.if(nativeFiles)("Engine 核对缺少交付字段的发布操作时在日志中记录具体原因", async () => {
  const root = await mkdtemp(join(tmpdir(), "pikpak-reconcile-log-"));
  const store = new Store(join(root, "tasks.sqlite"));
  const logPath = logFilePath(root);
  const logger = new FileLogger(logPath);
  const values = new Map<string, string>();
  const secrets = {
    get: async (key: string) => values.get(key) ?? null,
    set: async (key: string, value: string) => { values.set(key, value); },
    delete: async (key: string) => { values.delete(key); },
  };
  const files = systemFiles();
  try {
    store.ensureAccount("account");
    const { share } = await acceptShare(store, secrets, { accountId: "account", shareId: "share", passCode: "pass99", outputRoot: root });
    const scan = store.nextScan("account")!;
    const bytes = Buffer.from("hello-log");
    const hash = new ContentHasher(BigInt(bytes.length)); hash.update(bytes);
    store.mergeFile(scan, { sourceId: "src1", gcid: hash.digest().gcid, size: BigInt(bytes.length), relativePath: JSON.stringify([{ id: "src1", name: "secret-movie.mp4" }]) });
    store.finishScan(scan, true, null);
    const file = store.files("account", share.id)[0]!;
    store.beginOperation("account", file.id, "publish", { targetPath: join(root, "secret-movie.mp4"), attempt: 1 });
    store.fileError("account", file.id, "needs_reconciliation", true);

    const api = { request: async () => { throw new Error("unexpected-network"); } };
    const engine = new Engine(store, secrets, new Drive(api, "account"), files, () => {}, undefined, async () => {}, { logger });
    await engine.reconcile(new AbortController().signal);

    const content = await readFile(logPath, "utf8");
    expect(content).toContain("[ERROR] reconcile.failed");
    expect(content).toContain("kind=publish");
    expect(content).toContain("errorDetail=publish.missing_delivery_fields");
    expect(content).not.toContain("secret-movie.mp4");
    expect(content).not.toContain("pass99");
  } finally {
    store.close();
    await files.close();
    await rm(root, { recursive: true, force: true });
  }
}, 20000);

test("CLI logs 子命令支持 --path 与 --lines，在执行锁被占用时仍可只读运行", async () => {
  const root = await mkdtemp(join(tmpdir(), "pikpak-cli-logs-"));
  const run = async (...args: string[]) => {
    const child = Bun.spawn([process.execPath, "src/cli.ts", ...args], {
      env: chineseEnv({ PIKPAK_DOWNLOADER_STATE_DIR: root }), stdin: "ignore", stdout: "pipe", stderr: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    return { stdout, stderr, code };
  };
  try {
    const expectedPath = logFilePath(root);
    const pathOnly = await run("logs", "--path");
    expect(pathOnly.code).toBe(0);
    expect(pathOnly.stdout.trim()).toBe(expectedPath);

    const empty = await run("logs");
    expect(empty.code).toBe(0);
    expect(empty.stdout).toContain("尚无运行日志");
    expect(empty.stdout).toContain(expectedPath);

    const logger = new FileLogger(expectedPath);
    logger.log("INFO", "runtime.start", { version: "0.13.0" });
    logger.log("WARN", "event.file_waiting", { id: "f_1", reason: "local_file_busy" });
    logger.log("ERROR", "engine.failed", { file: "f_1", errorCode: "needs_reconciliation", errorDetail: "publish.temp_still_present" });

    // 占锁期间 logs 仍可只读输出。
    const lock = acquireQueueLock(join(root, "queue-lock.sqlite"));
    try {
      const full = await run("logs");
      expect(full.code).toBe(0);
      expect(full.stdout).toContain(`日志文件：${expectedPath}`);
      expect(full.stdout).toContain("runtime.start");
      expect(full.stdout).toContain("errorDetail=publish.temp_still_present");

      const tail = await run("logs", "--lines", "1");
      expect(tail.code).toBe(0);
      expect(tail.stdout).not.toContain("runtime.start");
      expect(tail.stdout).toContain("errorDetail=publish.temp_still_present");
    } finally {
      lock.release();
    }

    for (const bad of [["logs", "--lines", "0"], ["logs", "--lines", "1001"], ["logs", "--lines", "abc"], ["logs", "--unknown"], ["logs", "--path", "--lines", "10"]]) {
      expect((await run(...bad)).code).toBe(1);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30000);

test("isAuthPauseError 仅把认证/凭据/账号故障视为认证暂停，忽略临时网络与服务端错误", () => {
  expect(isAuthPauseError(new ProviderError("identity", "network-error"))).toBe(false);
  expect(isAuthPauseError(new ProviderError("quota", "server_error", 503))).toBe(false);
  expect(isAuthPauseError(new ProviderError("drive", "rate_limited", 429))).toBe(false);
  expect(isAuthPauseError(new ProviderError("identity", "non-json-response", 502))).toBe(false);
  expect(isAuthPauseError(new AppError("needs_reconciliation"))).toBe(false);
  expect(isAuthPauseError(new Error("random"))).toBe(false);

  expect(isAuthPauseError(new ProviderError("identity", "provider-error", 401))).toBe(true);
  expect(isAuthPauseError(new ProviderError("quota", "permission_denied", 403))).toBe(true);
  expect(isAuthPauseError(new ProviderError("token-refresh", "invalid_grant", 400))).toBe(true);
  expect(isAuthPauseError(new AppError("authorization_failed"))).toBe(true);
  expect(isAuthPauseError(new AppError("account_mismatch"))).toBe(true);
  expect(isAuthPauseError(new AppError("login_required"))).toBe(true);
  expect(isAuthPauseError(new AppError("credentials_unavailable"))).toBe(true);
});
