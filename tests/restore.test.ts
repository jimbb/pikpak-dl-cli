import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../src/state/store";
import { acceptShare } from "../src/auth/share-access";
import { Restore, RestoreCopyMissingError, RestoreSpaceError } from "../src/pikpak/restore";
import { rejection } from "./fixtures/rejection";
import { Drive } from "../src/pikpak/drive";
import { AppError } from "../src/errors";
import { ProviderError, requestJson, type Transport } from "../src/pikpak/protocol";
import type { PikpakClient } from "../src/pikpak/client";

async function fixture(failure: "none" | "lost" | "old" | "space-http" | "space-task" | "task-error" | "rate-limit" | "auth-fail" | "copy-missing" = "none") {
  const root = await mkdtemp(join(tmpdir(), "pikpak-restore-test-")); let store = new Store(join(root, "db.sqlite"));
  const values = new Map<string, string>(); const secrets = { get: async (key: string) => values.get(key) ?? null, set: async (key: string, value: string) => { values.set(key, value); }, delete: async (key: string) => { values.delete(key); } };
  store.ensureAccount("account"); const { share } = await acceptShare(store, secrets, { accountId: "account", shareId: "share", passCode: "demo", outputRoot: root });
  const scan = store.claimScan("account", share.id)!;
  const file = store.mergeFile(scan, { sourceId: "nested-source", gcid: "a".repeat(40), size: 1n, relativePath: JSON.stringify([{ id: "folder", name: "folder" }, { id: "nested-source", name: "file.bin" }]) });
  store.transition("account", file.id, "ready");
  const state = { submissions: 0, pending: false };
  const json = (value: unknown) => Response.json(value, { headers: { date: "Thu, 08 Oct 2026 10:00:00 GMT" } });
  const http: Transport = async (input, init) => {
    const path = new URL(input).pathname;
    if (path.endsWith("/share")) return json({ share_status: "OK", pass_code_token: "synthetic-grant" });
    if (path.endsWith("/file_info")) return json({ file_info: { id: file.sourceId, kind: "drive#file", size: "1", hash: file.gcid } });
    if (path.endsWith("/share/restore")) {
      state.submissions++;
      expect(JSON.parse(String(init.body)).file_ids).toEqual(["nested-source"]);
      if (failure === "lost") throw Error("accepted-but-response-lost");
      if (failure === "space-http") return Response.json({ error: "file_space_not_enough" }, { status: 400 });
      if (failure === "rate-limit") return Response.json({ error: "temporarily_unavailable" }, { status: 429, headers: { "retry-after": "15" } });
      if (failure === "auth-fail") throw new AppError("authorization_failed");
      return json({ restore_status: "RESTORE_START", restore_task_id: "task" });
    }
    if (path.endsWith("/tasks/task")) {
      if (failure === "space-task") return json({ id: "task", type: "restore", phase: "PHASE_TYPE_ERROR", message: "Storage space is not enough", params: { error_detail: "file_space_not_enough" } });
      if (failure === "task-error") return json({ id: "task", type: "restore", phase: "PHASE_TYPE_ERROR", message: "Restore failed", params: { error_detail: "provider_error" } });
      return json({ id: "task", type: "restore", phase: state.pending ? "PHASE_TYPE_RUNNING" : "PHASE_TYPE_COMPLETE", created_time: "2026-10-08T10:00:00.001Z", params: { trace_file_ids: { "nested-source": "copy" } } });
    }
    if (path.endsWith("/files/copy")) {
      if (failure === "copy-missing") return Response.json({ error: "file_not_found" }, { status: 404 });
      return json({ id: "copy", kind: "drive#file", phase: "PHASE_TYPE_COMPLETE", name: "file.bin", parent_id: "parent", size: "1", hash: file.gcid,
        created_time: failure === "old" ? "2026-10-08T09:00:00Z" : "2026-10-08T10:00:00.002Z", params: { original_file_id: file.sourceId, original_share_id: "share" } });
    }
    throw Error("unexpected-request");
  };
  const api: Pick<PikpakClient, "request"> = { request: async (_, path, init = {}, before) => {
    before?.();
    if (failure === "auth-fail" && path.endsWith("/share/restore")) throw new AppError("authorization_failed");
    return requestJson("synthetic", `https://api-drive.mypikpak.com${path}`, init, http);
  } };
  return { get store() { return store; }, file, state, get restore() { return new Restore(store, secrets, new Drive(api, "account"), async () => {}); },
    reopen() { store.close(); store = new Store(join(root, "db.sqlite")); }, close: async () => { store.close(); await rm(root, { recursive: true, force: true }); } };
}

test("逐子文件保存与精确来源证明；再次执行复用已确认副本", async () => {
  const f = await fixture();
  try {
    const copy = await f.restore.ensure(f.file);
    expect(copy.ownership).toBe("created"); expect(copy.remoteId).toBe("copy");
    expect((await f.restore.ensure(f.file)).id).toBe(copy.id); expect(f.state.submissions).toBe(1);
  } finally { await f.close(); }
});
test("响应丢失保留意图，重试不产生第二次提交", async () => {
  const f = await fixture("lost");
  try {
    await expect(f.restore.ensure(f.file)).rejects.toThrow();
    expect(f.store.operationFor("account", f.file.id, "restore")?.payload.sent).toBe(true);
    f.reopen();
    await expect(f.restore.ensure(f.file)).rejects.toThrow(); expect(f.state.submissions).toBe(1);
  } finally { await f.close(); }
});
test("同名既有结果只能关联读取，不能取得创建归属", async () => {
  const f = await fixture("old");
  try { expect((await f.restore.ensure(f.file)).ownership).toBe("unverified"); }
  finally { await f.close(); }
});

test("等待预算耗尽后仍可单次核对已完成结果，不重新提交", async () => {
  const f = await fixture(); f.state.pending = true;
  try {
    await expect(f.restore.ensure(f.file)).rejects.toThrow();
    expect(f.store.operationFor("account", f.file.id, "restore")?.status).toBe("attention");
    f.state.pending = false;
    expect((await f.restore.ensure(f.file)).remoteId).toBe("copy"); expect(f.state.submissions).toBe(1);
  } finally { await f.close(); }
});

test("服务端明确返回空间不足时等待云端空间，不残留未确认操作", async () => {
  for (const failure of ["space-http", "space-task"] as const) {
    const f = await fixture(failure);
    try {
      expect(await rejection(f.restore.ensure(f.file))).toBeInstanceOf(RestoreSpaceError);
      expect(f.store.file("account", f.file.id)).toMatchObject({ state: "waiting_space", lastError: "cloud_space" });
      expect(f.store.operationFor("account", f.file.id, "restore")).toBe(null);
      expect(f.store.unresolved("account")).toEqual([]);
    } finally { await f.close(); }
  }
});

test("转存任务的其他错误仍需核对，不当作空间不足", async () => {
  const f = await fixture("task-error");
  try {
    expect(await rejection(f.restore.ensure(f.file))).toMatchObject({ code: "needs_reconciliation" });
    expect(f.store.file("account", f.file.id).state).toBe("awaiting_remote");
  } finally { await f.close(); }
});

test("转存收到明确 429 或认证拒绝时确认意图并退出 saving，不残留待核对操作", async () => {
  const limited = await fixture("rate-limit");
  try {
    const error = await rejection(limited.restore.ensure(limited.file));
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).status).toBe(429);
    expect(limited.store.file("account", limited.file.id).state).toBe("ready");
    expect(limited.store.unresolved("account")).toEqual([]);
  } finally { await limited.close(); }
  const auth = await fixture("auth-fail");
  try {
    const error = await rejection(auth.restore.ensure(auth.file));
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe("authorization_failed");
    expect(auth.store.file("account", auth.file.id).state).toBe("ready");
    expect(auth.store.unresolved("account")).toEqual([]);
  } finally { await auth.close(); }
});

test("转存已完成但远端副本已明确缺失（404 file_not_found）时确认旧意图并抛出 RestoreCopyMissingError", async () => {
  const f = await fixture("copy-missing");
  try {
    expect(await rejection(f.restore.ensure(f.file))).toBeInstanceOf(RestoreCopyMissingError);
    expect(f.store.unresolved("account")).toEqual([]);
  } finally { await f.close(); }
});

