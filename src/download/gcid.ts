import { createHash } from "node:crypto";
import { ProviderError } from "../pikpak/protocol";

// 算法核对来源：rclone/backend/pikpak/helper.go 的 calcGcid。
export function gcidBlockSize(size: bigint): number {
  if (size < 0n) throw new ProviderError("integrity", "invalid-size");
  let block = 256 * 1024;
  while (block < 2 * 1024 * 1024 && size > BigInt(block) * 512n) block *= 2;
  return block;
}

export class ContentHasher {
  readonly blockSize: number;
  private blockHash = createHash("sha1");
  private readonly aggregate = createHash("sha1");
  private readonly localHash = createHash("sha256");
  private blockBytes = 0;
  private received = 0n;
  private finalized = false;

  constructor(readonly size: bigint) { this.blockSize = gcidBlockSize(size); }

  update(chunk: Uint8Array): void {
    if (this.finalized) throw new ProviderError("integrity", "already-finalized");
    if (this.received + BigInt(chunk.byteLength) > this.size) throw new ProviderError("integrity", "excess-content");
    this.localHash.update(chunk);
    this.received += BigInt(chunk.byteLength);
    for (let offset = 0; offset < chunk.byteLength;) {
      const length = Math.min(this.blockSize - this.blockBytes, chunk.byteLength - offset);
      this.blockHash.update(chunk.subarray(offset, offset + length));
      this.blockBytes += length;
      offset += length;
      if (this.blockBytes === this.blockSize) this.flushBlock();
    }
  }

  private flushBlock(): void {
    this.aggregate.update(this.blockHash.digest());
    this.blockHash = createHash("sha1");
    this.blockBytes = 0;
  }
  prefixDigest(): string {
    if (this.finalized) throw new ProviderError("integrity", "already-finalized");
    return this.localHash.copy().digest("hex");
  }

  digest(): { gcid: string; sha256: string } {
    if (this.finalized) throw new ProviderError("integrity", "already-finalized");
    if (this.received !== this.size) throw new ProviderError("integrity", "truncated-content");
    if (this.blockBytes > 0) this.flushBlock();
    this.finalized = true;
    return { gcid: this.aggregate.digest("hex"), sha256: this.localHash.digest("hex") };
  }
}

const HASH_YIELD_SLICE = 512 * 1024;
export const yieldEventLoop = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

// 按 512 KiB 分片喂入哈希器并在片间经 setImmediate 让出事件循环，避免单次大块校验长时间阻塞终端输入。
export async function updateHashYielding(target: { update(chunk: Uint8Array): unknown }, data: Uint8Array): Promise<void> {
  if (data.byteLength <= HASH_YIELD_SLICE) {
    target.update(data);
    return;
  }
  for (let offset = 0; offset < data.byteLength; offset += HASH_YIELD_SLICE) {
    if (offset > 0) await yieldEventLoop();
    target.update(data.subarray(offset, Math.min(data.byteLength, offset + HASH_YIELD_SLICE)));
  }
}
