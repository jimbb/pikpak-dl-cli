const SHARE_ID = /^[A-Za-z0-9_-]{1,128}$/;
// 分享链接中分享 ID 之后的目录路径段由 PikPak 网页版把目录 ID 与分享 ID 异或编码：
// xor(base64url(id.slice(0, -2)), base64url(shareId.slice(0, -2))) + id.slice(-2) + "_" + id.slice(0, 3)。
// 与分享 ID 等长的段是未编码的原始目录 ID，原样返回；更长的段解码后返回目录 ID。
export function decodeSharePath(shareId: string, segment: string): string | null {
  if (!SHARE_ID.test(shareId) || !SHARE_ID.test(segment)) return null;
  if (segment.length === shareId.length) return segment;
  if (segment.length < 7 || shareId.length < 2) return null;
  const head = segment.slice(0, -6), mask = shareId.slice(0, -2);
  let bytes: Buffer, key: Buffer;
  try { bytes = Buffer.from(head, "base64url"); key = Buffer.from(mask, "base64url"); } catch { return null; }
  if (!bytes.length || bytes.length !== key.length) return null;
  const decoded = Buffer.from(bytes.map((value, index) => value ^ key[index]!)).toString("base64url") + segment.slice(-6, -4);
  if (decoded.length !== shareId.length || !SHARE_ID.test(decoded) || segment.slice(-4) !== `_${decoded.slice(0, 3)}`) return null;
  return decoded;
}
