import { AppError } from "../errors";
import type { Store } from "../state/store";

// 交付完成后自动释放云端副本（默认关闭；开启后文件完成本地校验交付即在后台安全清理云端副本，保留已完成任务记录）。
export const DEFAULT_AUTO_RELEASE = false;
export function parseAutoRelease(value: string): boolean | null {
  if (value === "on" || value === "1" || value === "true") return true;
  if (value === "off" || value === "0" || value === "false") return false;
  return null;
}
export function configuredAutoRelease(store: Pick<Store, "config">): boolean {
  return store.config("auto_release") === "1";
}
export function saveAutoRelease(store: Pick<Store, "setConfig">, value: string | boolean): boolean {
  const enabled = typeof value === "boolean" ? value : parseAutoRelease(value);
  if (enabled === null) throw new AppError("invalid_input");
  store.setConfig("auto_release", enabled ? "1" : "0");
  return enabled;
}
