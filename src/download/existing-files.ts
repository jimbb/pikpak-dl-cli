import { AppError } from "../errors";
import type { Store } from "../state/store";

// 已有同名文件的处理方式：rename 保留两份（默认，新文件加后缀）；skip-size 大小一致即跳过；skip-checksum 大小与 GCID 校验值都一致才跳过。
export const EXISTING_FILE_MODES = ["rename", "skip-size", "skip-checksum"] as const;
export type ExistingFileMode = typeof EXISTING_FILE_MODES[number];
export const DEFAULT_EXISTING_FILES: ExistingFileMode = "rename";
export function parseExistingFiles(value: string): ExistingFileMode | null {
  return (EXISTING_FILE_MODES as readonly string[]).includes(value) ? value as ExistingFileMode : null;
}
export function configuredExistingFiles(store: Pick<Store, "config">): ExistingFileMode {
  return parseExistingFiles(store.config("existing_files") ?? "") ?? DEFAULT_EXISTING_FILES;
}
export function saveExistingFiles(store: Pick<Store, "setConfig">, value: string): ExistingFileMode {
  const mode = parseExistingFiles(value);
  if (mode === null) throw new AppError("invalid_input");
  store.setConfig("existing_files", mode);
  return mode;
}
