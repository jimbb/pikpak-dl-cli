function start(script: string) {
  const bootstrap = "& ([ScriptBlock]::Create([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadLine()))))";
  const worker = Bun.spawn(["powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(bootstrap, "utf16le").toString("base64")],
    { stdin: "pipe", stdout: "pipe", stderr: "ignore", env: { ...process.env, PIKPAK_BRIDGE_PARENT_PID: String(process.pid) } });
  worker.stdin.write(`${Buffer.from(script, "utf8").toString("base64")}\n`);
  return worker;
}
type Worker = ReturnType<typeof start>;
const readerFor = (worker: Worker) => worker.stdout.getReader();
type Reader = ReturnType<typeof readerFor>;
const SAFE_BRIDGE_DETAIL = /^[a-z0-9_.:-]{1,96}$/;

export class ProcessBridge {
  private worker: Worker | null = null;
  private reader: Reader | null = null;
  private decoder = new TextDecoder();
  private buffer = "";
  private closed = false;
  private queue: Promise<unknown> = Promise.resolve();
  private ready = false;
  constructor(private readonly script: string) {}
  call(request: Record<string, unknown>): Promise<unknown> {
    const next = this.queue.then(() => this.exchange(request)); this.queue = next.catch(() => {}); return next;
  }
  private async exchange(request: Record<string, unknown>): Promise<unknown> {
    if (this.closed) throw Object.assign(Error("native-session-closed"), { detail: "bridge.already_closed" });
    if (!this.worker) { this.worker = start(this.script); this.reader = readerFor(this.worker); }
    const worker = this.worker; const reader = this.reader!;
    let timedOut = false;
    const timeout = setTimeout(() => { timedOut = true; worker.kill(); }, 15000);
    let result: Record<string, unknown>;
    try {
      if (!this.ready) {
        await worker.stdin.flush();
        const hello = JSON.parse(await this.line(reader)) as Record<string, unknown>;
        if (hello.ready !== true) throw Error("native-initialization-failed");
        this.ready = true;
      }
      worker.stdin.write(`${JSON.stringify(request)}\n`); await worker.stdin.flush();
      result = JSON.parse(await this.line(reader)) as Record<string, unknown>;
    } catch (error) {
      await this.close();
      const action = typeof request.action === "string" && /^[a-z]+$/.test(request.action) ? request.action : "unknown";
      const cause = timedOut ? "timeout" : error instanceof Error && error.message === "native-initialization-failed" ? "init_failed"
        : error instanceof Error && error.message === "native-response-too-large" ? "response_too_large"
        : error instanceof Error && error.message === "native-session-closed" ? "eof" : "io_error";
      throw Object.assign(Error("native-session-closed"), { detail: `bridge.${action}.${cause}` });
    }
    finally { clearTimeout(timeout); }
    if (result.ok !== true) {
      const code = ["EEXIST", "ENOENT", "ENOSPC", "EACCES", "EBUSY", "unsafe-path"].includes(String(result.code)) ? String(result.code) : "native-failure";
      const detail = typeof result.detail === "string" && SAFE_BRIDGE_DETAIL.test(result.detail) ? result.detail : undefined;
      throw Object.assign(Error(code), detail ? { code, detail } : { code });
    }
    return result.value;
  }
  private async line(reader: Reader): Promise<string> {
    while (!this.buffer.includes("\n")) {
      const chunk = await reader.read(); if (chunk.done) throw Error("native-session-closed");
      this.buffer += this.decoder.decode(chunk.value, { stream: true });
      if (this.buffer.length > 1048576) throw Error("native-response-too-large");
    }
    const end = this.buffer.indexOf("\n"); const line = this.buffer.slice(0, end); this.buffer = this.buffer.slice(end + 1);
    return line;
  }
  async close(): Promise<void> {
    if (this.closed) return; this.closed = true;
    this.worker?.kill(); await this.worker?.exited;
    await this.reader?.cancel().catch(() => {}); this.buffer = "";
  }
}
