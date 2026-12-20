import { loadShareAccess } from "../auth/share-access";
import { AppError } from "../errors";
import type { SecretStore } from "../platform/types";
import type { CopyRecord, FileRecord, Store } from "../state/store";
import { Drive, definitelyMissing, object, integer, validId, remoteFile } from "./drive";
import { requireShareAccess, ShareScanError } from "./shares";
import { ProviderError, serverTime } from "./protocol";
import { creationEvidence, mappedCopy } from "./ownership";

export class RestoreSpaceError extends Error {
  constructor() { super("file_space_not_enough"); this.name = "RestoreSpaceError"; }
}
export class RestoreCopyMissingError extends Error {
  constructor() { super("remote_copy_missing"); this.name = "RestoreCopyMissingError"; }
}
export type VerifiedSource = { grant: string; remoteTime: number | null; secretRef: string };

const GRANT_TTL_MS = 5 * 60 * 1000;
const isGrantRejection = (error: unknown): boolean =>
  (error instanceof ShareScanError && error.code === "access_required")
  || (error instanceof ProviderError && (error.status === 401 || error.status === 403
    || ["pass_code_empty", "pass_code_error", "share_access_required", "invalid_pass_code_token"].includes(error.reason)));

export class Restore {
  private readonly grants = new Map<string, { token: string; remoteTime: number | null; expiresAt: number }>();
  constructor(private readonly store: Store, private readonly secrets: SecretStore, private readonly drive: Drive,
    private readonly wait: (milliseconds: number, signal?: AbortSignal) => Promise<void> = async (milliseconds, signal) => {
      if (signal?.aborted) return;
      await new Promise<void>(resolve => {
        const finish = () => { clearTimeout(timer); signal?.removeEventListener("abort", finish); resolve(); };
        const timer = setTimeout(finish, milliseconds); signal?.addEventListener("abort", finish, { once: true });
      });
    }, private readonly now: () => number = Date.now) {}
  private grantKey(account: string, shareRemoteId: string, secretRef: string): string {
    return `${account}\0${shareRemoteId}\0${secretRef}`;
  }
  private async shareGrant(account: string, shareRemoteId: string, secretRef: string, signal?: AbortSignal, fresh = false): Promise<{ token: string; remoteTime: number | null; cached: boolean }> {
    const key = this.grantKey(account, shareRemoteId, secretRef);
    if (!fresh) {
      const hit = this.grants.get(key);
      if (hit && this.now() < hit.expiresAt) return { token: hit.token, remoteTime: hit.remoteTime, cached: true };
    }
    const access = await loadShareAccess(this.secrets, secretRef, account, shareRemoteId);
    const query = new URLSearchParams({ share_id: shareRemoteId, pass_code: access.passCode });
    const root = await this.drive.api.request(account, `/drive/v1/share?${query}`, signal ? { signal } : {});
    const token = requireShareAccess(root);
    const remoteTime = serverTime(root);
    this.grants.set(key, { token, remoteTime, expiresAt: this.now() + GRANT_TTL_MS });
    return { token, remoteTime, cached: false };
  }
  private async verifySource(account: string, shareRemoteId: string, secretRef: string, file: FileRecord, signal?: AbortSignal, fresh = false): Promise<VerifiedSource> {
    const init = signal ? { signal } : {};
    const grant = await this.shareGrant(account, shareRemoteId, secretRef, signal, fresh);
    let response: Record<string, unknown>;
    try {
      const sourceQuery = new URLSearchParams({ share_id: shareRemoteId, file_id: file.sourceId, pass_code_token: grant.token });
      response = await this.drive.api.request(account, `/drive/v1/share/file_info?${sourceQuery}`, init);
    } catch (error) {
      if (grant.cached && isGrantRejection(error)) {
        this.grants.delete(this.grantKey(account, shareRemoteId, secretRef));
        return this.verifySource(account, shareRemoteId, secretRef, file, signal, true);
      }
      throw error;
    }
    const source = object(response.file_info ?? response.file ?? response);
    if (source.id !== file.sourceId || source.kind !== "drive#file" || integer(source.size) !== file.size
      || typeof source.hash !== "string" || source.hash.toLowerCase() !== file.gcid) throw Error("source-version-changed");
    return { grant: grant.token, remoteTime: serverTime(response) ?? grant.remoteTime, secretRef };
  }
  async checkSource(file: FileRecord, signal?: AbortSignal): Promise<VerifiedSource | null> {
    const account = this.drive.accountId;
    const pending = this.store.operationFor(account, file.id, "restore");
    if (pending?.payload.sent || this.store.copyForFile(account, file.id)) return null;
    const share = this.store.share(account, file.shareId);
    // 清理旧版本或异常遗留的未提交转存意图，来源核对本身只读，不再新建意图。
    if (pending && pending.status === "intent" && pending.payload.sent === false) {
      this.store.updateOperation(account, pending.id, { status: "confirmed", payload: { outcome: pending.secretRef !== share.secretRef ? "superseded_before_submit" : "not_submitted" } });
    }
    return this.verifySource(account, share.remoteId, share.secretRef, file, signal);
  }
  async ensure(file: FileRecord, signal?: AbortSignal, verified?: VerifiedSource | null): Promise<CopyRecord> {
    const account = this.drive.accountId;
    file = this.store.file(account, file.id);
    const existing = this.store.copyForFile(account, file.id); if (existing) return existing;
    const share = this.store.share(account, file.shareId);
    let operation = this.store.operationFor(account, file.id, "restore");
    if (operation && !operation.payload.sent && operation.secretRef !== share.secretRef) {
      this.store.updateOperation(account, operation.id, { status: "confirmed", payload: { outcome: "superseded_before_submit" } }); operation = null;
    }
    if (!operation) operation = this.store.operation(account, this.store.beginOperation(account, file.id, "restore", { sent: false }));
    const interrupted = () => { if (signal?.aborted) throw signal.reason ?? Error("interrupted"); };
    if (!operation.payload.sent) {
      const reused = verified && verified.secretRef === operation.secretRef ? verified : null;
      const init = signal ? { signal } : {};
      try {
        interrupted();
        const checked = reused ?? await this.verifySource(account, share.remoteId, operation.secretRef, file, signal);
        const remoteTime = checked.remoteTime;
        operation = this.store.updateOperation(account, operation.id, { payload: { ...(remoteTime !== null ? { notBefore: new Date(remoteTime).toISOString() } : {}), deadline: Date.now() + 600000, polls: 0 } });
        const operationId = operation.id;
        const saved = await this.drive.api.request(account, "/drive/v1/share/restore", {
          ...init, method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ share_id: share.remoteId, pass_code_token: checked.grant, file_ids: [file.sourceId], params: { trace_file_ids: file.sourceId } }),
        }, () => {
          interrupted();
          this.store.transaction(() => {
            this.store.updateOperation(account, operationId, { payload: { sent: true } });
            this.store.transition(account, file.id, "saving");
          });
        });
        const taskId = saved.restore_task_id;
        if (saved.restore_status !== "RESTORE_START") throw new AppError("needs_reconciliation", "restore.unexpected_status");
        if (!validId(taskId)) throw new AppError("needs_reconciliation", "restore.invalid_task_id");
        if (this.store.taskAlreadyRecorded(account, taskId, operation.id)) throw new AppError("needs_reconciliation", "restore.duplicate_task_id");
        operation = this.store.updateOperation(account, operation.id, { status: "submitted", taskId });
        this.store.transition(account, file.id, "awaiting_remote");
      } catch (error) {
        operation = this.store.operation(account, operation.id);
        // 服务端在响应或任务状态里明确说明空间不足：没有产生副本，结果已知，转为等待云端空间。
        if (error instanceof ProviderError && error.reason === "file_space_not_enough") {
          this.store.updateOperation(account, operation.id, { status: "confirmed", payload: { outcome: "file_space_not_enough" } });
          this.store.waitForSpace(account, file.id);
          throw new RestoreSpaceError();
        }
        // 服务端明确返回 4xx 拒绝（不含 408 请求超时）或认证失效：未建立转存任务，确认意图并退出 saving，交给既有限流/认证/错误处理。
        const explicitRejection = (error instanceof AppError && ["authorization_failed", "login_required", "credentials_unavailable", "account_mismatch"].includes(error.code))
          || (error instanceof ProviderError && error.status !== undefined && error.status >= 400 && error.status < 500 && error.status !== 408);
        if (!operation.payload.sent || explicitRejection) {
          this.store.updateOperation(account, operation.id, { status: "confirmed", payload: { outcome: !operation.payload.sent ? "not_submitted" : "rejected" } });
          if (this.store.file(account, file.id).state === "saving") this.store.recoverSaving(account, file.id);
          // 缓存的 pass_code_token 被服务端拒绝时清除缓存并立刻用新授权重试一次，避免消耗文件重试次数。
          if (reused && isGrantRejection(error)) {
            this.grants.delete(this.grantKey(account, share.remoteId, operation.secretRef));
            return this.ensure(file, signal, null);
          }
        } else if (!operation.taskId) {
          this.store.updateOperation(account, operation.id, { status: "attention" });
          throw new AppError("needs_reconciliation", "restore.no_task_after_send");
        }
        throw error;
      }
    }
    if (!operation.taskId) throw new AppError("needs_reconciliation", "restore.missing_task_id");
    let reconcileOnce = true;
    while (reconcileOnce || ((operation.payload.polls ?? 0) < 150 && Date.now() <= (operation.payload.deadline ?? 0))) {
      reconcileOnce = false;
      interrupted();
      operation = this.store.updateOperation(account, operation.id, { payload: { polls: (operation.payload.polls ?? 0) + 1 } });
      const task = await this.drive.task(operation.taskId!, signal);
      const destination = mappedCopy(task, file.sourceId);
      if (destination) operation = this.store.updateOperation(account, operation.id, { resultId: destination });
      if (task.phase === "PHASE_TYPE_ERROR") {
        const params = task.params;
        const detail = params && typeof params === "object" && !Array.isArray(params) ? (params as Record<string, unknown>).error_detail : undefined;
        const message = typeof task.message === "string" ? task.message.toLowerCase() : "";
        if (detail === "file_space_not_enough" || message.includes("space is not enough")) {
          this.store.updateOperation(account, operation.id, { status: "confirmed", payload: { outcome: "file_space_not_enough" } });
          this.store.waitForSpace(account, file.id);
          throw new RestoreSpaceError();
        }
        const safeDetail = typeof detail === "string" && detail.length <= 44 && /^[a-z]+_[a-z0-9_]+$/.test(detail)
          ? `restore.task_error.${detail}` : "restore.task_error";
        throw new AppError("needs_reconciliation", safeDetail);
      }
      if (task.phase === "PHASE_TYPE_COMPLETE" && destination && destination !== file.sourceId) {
        let metadata: Record<string, unknown>;
        try { metadata = await this.drive.metadata(destination, signal); }
        catch (error) {
          if (definitelyMissing(error)) {
            this.store.updateOperation(account, operation.id, { status: "confirmed", payload: { outcome: "copy_missing" } });
            throw new RestoreCopyMissingError();
          }
          throw error;
        }
        if (metadata.phase === "PHASE_TYPE_COMPLETE") {
          const actual = remoteFile(metadata);
          if (actual.size !== file.size || actual.gcid !== file.gcid) throw new AppError("needs_reconciliation", "restore.metadata_mismatch");
          const evidence = operation.payload.notBefore ? creationEvidence({ taskId: operation.taskId!, sourceId: file.sourceId,
            shareId: share.remoteId, size: file.size, gcid: file.gcid, notBefore: operation.payload.notBefore }, task, actual.raw) : null;
          const copyId = this.store.transaction(() => {
            if (operation!.status !== "submitted") this.store.updateOperation(account, operation!.id, { status: "submitted" });
            const copyId = this.store.recordCopy(account, operation!.id, { remoteId: actual.id, parentId: actual.parentId, size: actual.size, gcid: actual.gcid });
            if (evidence) this.store.recordCreation(account, copyId, operation!.id, evidence);
            return copyId;
          });
          return this.store.copy(account, copyId);
        }
      }
      if ((operation.payload.polls ?? 0) >= 150 || Date.now() > (operation.payload.deadline ?? 0)) break;
      await this.wait(Math.min(30000, 1000 * 2 ** Math.min(operation.payload.polls ?? 0, 5)), signal);
    }
    this.store.updateOperation(account, operation.id, { status: "attention" });
    throw new AppError("needs_reconciliation", "restore.poll_timeout");
  }
}
