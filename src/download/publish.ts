import { AppError } from "../errors";
import type { Store, FileRecord } from "../state/store";
import type { LocalFile } from "../platform/files";
import { READ_BLOCK, sameIdentity } from "../platform/files";
import { ContentHasher } from "./gcid";
import type { FileWorkspace } from "./workspace";

const DIRECT_READ_BLOCK = 2 * 1024 * 1024;
export type PublishFileDiagnostic = { direct?: boolean; attachFallback?: string };

function fileDiagnostic(file: LocalFile): PublishFileDiagnostic {
  const candidate = file as { direct?: unknown; attachFailure?: unknown };
  return {
    ...(typeof candidate.direct === "boolean" ? { direct: candidate.direct } : {}),
    ...(typeof candidate.attachFailure === "string" ? { attachFallback: candidate.attachFailure } : {}),
  };
}

export async function hashFile(file: LocalFile, size: bigint, signal?: AbortSignal, onProgress?: (bytes: bigint) => void): Promise<{ gcid: string; sha256: string }> {
  const hash = new ContentHasher(size); let offset = 0n;
  const blockSize = (file as { direct?: unknown }).direct === false ? READ_BLOCK : DIRECT_READ_BLOCK;
  while (offset < size) {
    if (signal?.aborted) throw signal.reason ?? Error("interrupted");
    const length = Number(size - offset < BigInt(blockSize) ? size - offset : BigInt(blockSize));
    const bytes = await file.read(offset, length);
    if (!bytes.byteLength) throw Error("local-file-truncated");
    hash.update(bytes); offset += BigInt(bytes.byteLength);
    onProgress?.(offset);
  }
  if ((await file.info()).size !== size) throw Error("local-file-size-changed");
  return hash.digest();
}

// trustContent：内容刚在本进程中校验过，发布只是同卷内改名。此时核对卷与文件身份及大小即可，不再整文件读回；
// 崩溃恢复等内容来源未知的情况不传它，仍完整读回比对。
export async function reconcilePublication(store: Store, accountId: string, file: FileRecord, workspace: FileWorkspace, signal?: AbortSignal,
  options: { trustContent?: boolean; onProgress?: (bytes: bigint) => void; onFile?: (info: PublishFileDiagnostic) => void } = {}): Promise<boolean> {
  const delivery = store.delivery(accountId, file.id), plan = store.deliveryPlan(accountId, file.id);
  if (!delivery?.sha256 || !delivery.volume || !delivery.identity || !plan) throw new AppError("needs_reconciliation", "publish.missing_delivery_fields");
  const target = await workspace.directory(plan.parent);
  let existing: LocalFile;
  try { existing = await target.file(plan.name, false, true); }
  catch (error) { if ((error as { code?: string }).code === "ENOENT") return false; throw error; }
  try {
    options.onFile?.(fileDiagnostic(existing));
    const info = await existing.info();
    if (info.identity.volume !== delivery.volume) throw new AppError("needs_reconciliation", "publish.target_volume_mismatch");
    if (info.size !== file.size) throw new AppError("needs_reconciliation", "publish.target_size_mismatch");
    const identityMatched = sameIdentity(info.identity, { volume: delivery.volume, file: delivery.identity });
    if (!identityMatched) {
      // exFAT/FAT32 等文件系统在同卷改名后可能变更文件索引：只有临时文件已不存在且目标内容完整通过 GCID 与 SHA-256 校验时才接受。
      const tempDirectory = await workspace.directory(plan.tempParent);
      let tempPresent = true;
      try { const temp = await tempDirectory.file(plan.tempName, false, true); await temp.close(); }
      catch (error) { if ((error as { code?: string }).code === "ENOENT") tempPresent = false; else throw error; }
      if (tempPresent) throw new AppError("needs_reconciliation", "publish.temp_still_present");
    }
    if (!options.trustContent || !identityMatched) {
      const hash = await hashFile(existing, file.size, signal, options.onProgress);
      if (hash.sha256 !== delivery.sha256 || hash.gcid !== file.gcid) throw new AppError("needs_reconciliation", "publish.target_hash_mismatch");
    }
    await target.sync();
    if (!identityMatched) store.rebindDeliveryIdentity(accountId, file.id, info.identity);
    store.completePublication(accountId, file.id, info.identity, delivery.sha256);
    return true;
  } finally { await existing.close(); }
}

export async function publishVerified(store: Store, accountId: string, file: FileRecord, workspace: FileWorkspace, digest: { gcid: string; sha256: string },
  signal?: AbortSignal, afterPublish: () => Promise<void> = async () => {},
  options: { verified?: boolean; onProgress?: (bytes: bigint) => void; onFile?: (info: PublishFileDiagnostic) => void } = {}): Promise<void> {
  if (signal?.aborted) throw signal.reason ?? Error("interrupted");
  if (digest.gcid !== file.gcid) throw new AppError("needs_reconciliation", "publish.digest_gcid_mismatch");
  let plan = await workspace.prepare(file);
  store.planPublication(accountId, file.id, plan, await workspace.targetPath(plan), digest.sha256);
  for (let attempt = 0; attempt < 1000; attempt++) {
    if (signal?.aborted) throw signal.reason ?? Error("interrupted");
    const source = await workspace.directory(plan.tempParent), target = await workspace.directory(plan.parent);
    const local = await source.file(plan.tempName, false, true);
    try {
      options.onFile?.(fileDiagnostic(local));
      const current = await local.info(), expected = store.delivery(accountId, file.id)!;
      if (current.size !== file.size) throw new AppError("needs_reconciliation", "publish.temp_size_mismatch");
      if (!sameIdentity(current.identity, { volume: expected.volume!, file: expected.identity! })) throw new AppError("needs_reconciliation", "publish.temp_identity_mismatch");
      // verified：调用方刚完成校验，临时文件身份与大小未变时不再整文件读回。
      if (!options.verified) {
        const actual = await hashFile(local, file.size, signal, options.onProgress);
        if (actual.sha256 !== digest.sha256 || actual.gcid !== file.gcid) throw new AppError("needs_reconciliation", "publish.temp_hash_mismatch");
      }
    } finally { await local.close(); }
    if (await source.publish(plan.tempName, target, plan.name)) {
      await afterPublish();
      // 改名前已在上方或调用方完整校验内容；同卷身份未变时无需再读盘第二遍（若改名后文件系统改变了索引，reconcilePublication 仍会自动重算校验）。
      if (!await reconcilePublication(store, accountId, file, workspace, signal, {
        trustContent: true,
        ...(options.onProgress ? { onProgress: options.onProgress } : {}),
        ...(options.onFile ? { onFile: options.onFile } : {}),
      })) throw new AppError("needs_reconciliation", "publish.reconcile_missing_target");
      return;
    }
    plan = await workspace.nextTarget(file, Number(store.delivery(accountId, file.id)!.publishAttempt));
    store.planPublication(accountId, file.id, plan, await workspace.targetPath(plan), digest.sha256);
  }
  throw Error("publication-conflict-limit");
}
