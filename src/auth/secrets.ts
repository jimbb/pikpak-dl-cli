import { AppError } from "../errors";
import type { SecretStore } from "../platform/types";
import { WindowsSecrets } from "../platform/windows-secrets";

const SHARE_SECRET_REF = /^share\.[0-9a-f-]{36}$/;
const MAX_SHARE_SECRET_CACHE = 2048;

// 进程内缓存不可变的 share.<uuid> 分享访问资料，避免转存与扫描期间反复访问系统凭据库（尤其是 Windows PowerShell 桥）。
// 仅保留在内存中；修改或删除时同步更新，session.* 与客户端凭据不在此层缓存。
export function cachedShareSecrets(inner: SecretStore): SecretStore {
  const cache = new Map<string, string>();
  const remember = (reference: string, value: string) => {
    if (cache.size >= MAX_SHARE_SECRET_CACHE) cache.clear();
    cache.set(reference, value);
  };
  return {
    async get(reference: string): Promise<string | null> {
      if (SHARE_SECRET_REF.test(reference)) {
        const hit = cache.get(reference);
        if (hit !== undefined) return hit;
        const value = await inner.get(reference);
        if (value !== null) remember(reference, value);
        return value;
      }
      return inner.get(reference);
    },
    async set(reference: string, value: string): Promise<void> {
      await inner.set(reference, value);
      if (SHARE_SECRET_REF.test(reference)) remember(reference, value);
    },
    async delete(reference: string): Promise<void> {
      cache.delete(reference);
      await inner.delete(reference);
    },
  };
}

export function systemSecrets(): SecretStore {
  if (process.platform === "darwin" || process.platform === "linux") return new SystemSecrets();
  if (process.platform === "win32") return new WindowsSecrets();
  throw new AppError("unsupported_platform");
}

// Bun.secrets 在 macOS 上使用 Keychain，在 Linux 上经 libsecret 使用 Secret Service。
export class SystemSecrets implements SecretStore {
  constructor(private readonly service = "com.rozx.pikpak-downloader") {}
  private check(): void { if (process.platform !== "darwin" && process.platform !== "linux") throw new AppError("unsupported_platform"); }
  async get(reference: string): Promise<string | null> {
    this.check();
    try { return await Bun.secrets.get({ service: this.service, name: reference }); }
    catch { throw new AppError("credentials_unavailable"); }
  }
  async set(reference: string, value: string): Promise<void> {
    this.check();
    try { await Bun.secrets.set({ service: this.service, name: reference, value }); }
    catch { throw new AppError("credentials_unavailable"); }
  }
  async delete(reference: string): Promise<void> {
    this.check();
    try { await Bun.secrets.delete({ service: this.service, name: reference }); }
    catch { throw new AppError("credentials_unavailable"); }
  }
}
