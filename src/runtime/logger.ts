import { appendFileSync, lstatSync, mkdirSync, renameSync, unlinkSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { AppError } from "../errors";
import { DownloadError } from "../download/download-error";
import { ProviderError } from "../pikpak/protocol";
import { RestoreCopyMissingError, RestoreSpaceError } from "../pikpak/restore";
import { ShareScanError } from "../pikpak/shares";
import { stateRoot } from "../state/paths";

export type LogLevel = "INFO" | "WARN" | "ERROR";
export type LogValue = string | number | bigint | boolean | null | undefined;
export type LogFields = Record<string, LogValue>;
export interface RuntimeLogger {
  log(level: LogLevel, event: string, fields?: LogFields): void;
}

export const DEFAULT_LOG_MAX_BYTES = 2 * 1024 * 1024;
const SAFE_EVENT = /^[a-z0-9_.:-]{1,64}$/;
const SAFE_KEY = /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/;
// 严禁空格、斜杠、://、?、&、= 等可能携带 URL、路径、提取码或凭据的字符。
const SAFE_VALUE = /^[A-Za-z0-9_.:+-]{1,96}$/;
const SAFE_ERROR_CODE = /^[A-Za-z0-9_-]{1,48}$/;
const SAFE_ERROR_DETAIL = /^[a-z0-9_.:-]{1,96}$/;

const KNOWN_INTERNAL_MESSAGES = new Set([
  "unsafe-path", "native-failure", "native-session-closed", "native-initialization-failed",
  "native-response-too-large", "invalid-native-handle", "invalid-native-info", "invalid-native-read",
  "invalid-native-size", "filesystem-mismatch", "identity-mismatch", "file-offset-unrepresentable",
  "zero-byte-write", "local-file-truncated", "local-file-size-changed", "source-version-changed",
  "directory-conflict-limit", "file-conflict-limit", "publication-conflict-limit",
  "invalid-source-path", "path-unrepresentable", "interrupted", "not-directory", "suspend-timeout",
]);

export function logFilePath(root = stateRoot()): string {
  return join(root, "logs", "runtime.log");
}

export function rotatedLogFilePath(path: string): string {
  return path.endsWith(".log") ? `${path.slice(0, -4)}.1.log` : `${path}.1`;
}

export function sanitizeLogValue(value: string | number | bigint | boolean): string {
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "invalid";
  return SAFE_VALUE.test(value) ? value : "[redacted]";
}

export function formatLogLine(level: LogLevel, event: string, fields?: LogFields, now: Date = new Date()): string {
  const safeEvent = SAFE_EVENT.test(event) ? event : "event";
  const parts = [`${now.toISOString()} [${level}] ${safeEvent}`];
  if (fields) {
    for (const [key, value] of Object.entries(fields)) {
      if (value === null || value === undefined || !SAFE_KEY.test(key)) continue;
      parts.push(`${key}=${sanitizeLogValue(value)}`);
    }
  }
  return `${parts.join(" ")}\n`;
}

// 只从错误对象提取受控字段，绝不直接写入任意 Error.message、堆栈或服务端响应正文。
export function describeErrorForLog(error: unknown): LogFields {
  if (error instanceof AppError) {
    return { errorType: "AppError", errorCode: error.code, ...(error.detail ? { errorDetail: error.detail } : {}) };
  }
  if (error instanceof ProviderError) {
    return {
      errorType: "ProviderError",
      providerStage: error.stage,
      providerReason: error.reason,
      ...(error.status !== undefined ? { httpStatus: error.status } : {}),
      ...(error.errorCode !== undefined ? { providerErrorCode: error.errorCode } : {}),
    };
  }
  if (error instanceof DownloadError) {
    return { errorType: "DownloadError", errorCode: error.code };
  }
  if (error instanceof ShareScanError) {
    return { errorType: "ShareScanError", errorCode: error.code, providerReason: error.reason };
  }
  if (error instanceof RestoreSpaceError) {
    return { errorType: "RestoreSpaceError", errorCode: "file_space_not_enough" };
  }
  if (error instanceof RestoreCopyMissingError) {
    return { errorType: "RestoreCopyMissingError", errorCode: "remote_copy_missing" };
  }
  const fields: LogFields = {
    errorType: error instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(error.name) ? error.name : typeof error,
  };
  const rawCode = error && typeof error === "object" ? (error as { code?: unknown }).code : undefined;
  if (typeof rawCode === "string" && SAFE_ERROR_CODE.test(rawCode)) fields.errorCode = rawCode;
  const rawDetail = error && typeof error === "object" ? (error as { detail?: unknown }).detail : undefined;
  if (typeof rawDetail === "string" && SAFE_ERROR_DETAIL.test(rawDetail)) fields.errorDetail = rawDetail;
  if (error instanceof Error && KNOWN_INTERNAL_MESSAGES.has(error.message)) {
    if (!fields.errorCode) fields.errorCode = error.message;
    else if (!fields.errorDetail && fields.errorCode !== error.message) fields.errorDetail = error.message;
  }
  return fields;
}

function safeRegularFile(path: string): { exists: boolean; size: number; regular: boolean } {
  try {
    const info = lstatSync(path);
    return { exists: true, size: info.size, regular: info.isFile() && !info.isSymbolicLink() };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { exists: false, size: 0, regular: true };
    return { exists: true, size: 0, regular: false };
  }
}

export class FileLogger implements RuntimeLogger {
  private readonly maxBytes: number;
  private readonly now: () => Date;
  constructor(readonly path: string = logFilePath(), options: { maxBytes?: number; now?: () => Date } = {}) {
    this.maxBytes = Math.max(1024, options.maxBytes ?? DEFAULT_LOG_MAX_BYTES);
    this.now = options.now ?? (() => new Date());
  }
  log(level: LogLevel, event: string, fields?: LogFields): void {
    try {
      mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
      const current = safeRegularFile(this.path);
      if (!current.regular) return;
      if (current.exists && current.size >= this.maxBytes) {
        const rotated = rotatedLogFilePath(this.path);
        const backup = safeRegularFile(rotated);
        if (!backup.regular) return;
        try { renameSync(this.path, rotated); }
        catch {
          try { unlinkSync(rotated); } catch { /* 忽略旧备份不存在 */ }
          renameSync(this.path, rotated);
        }
      }
      const line = formatLogLine(level, event, fields, this.now());
      appendFileSync(this.path, line, { encoding: "utf8", mode: 0o600 });
    } catch { /* 日志写入失败不影响任务执行。 */ }
  }
}

async function readRegularLines(path: string): Promise<string[] | null> {
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink()) return null;
    const content = await readFile(path, "utf8");
    const lines = content.split(/\r?\n/);
    if (lines.length && lines.at(-1) === "") lines.pop();
    return lines;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function readRecentLogs(path: string, limit = 100): Promise<{ exists: boolean; lines: string[] }> {
  const current = await readRegularLines(path);
  const rotated = current && current.length >= limit ? null : await readRegularLines(rotatedLogFilePath(path));
  if (current === null && rotated === null) return { exists: false, lines: [] };
  const combined = [...(rotated ?? []), ...(current ?? [])];
  return { exists: true, lines: combined.slice(-limit) };
}
