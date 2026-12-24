import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeMessage, MessageDecoder } from "../src/host/framing.js";
import { EXTENSION_ID } from "../src/shared/extension-identity.js";
import type { NativeMessage } from "../src/shared/protocol.js";

/** Isolated native process with temporary credentials and no inherited API keys. One call at a time. */
export async function modelSession(path: string) {
  const directory = await mkdtemp(join(tmpdir(), "folio-quality-"));
  const host = spawn(process.execPath, [path, `chrome-extension://${EXTENSION_ID}/`], {
    env: { FOLIO_DATA_DIR: directory, NO_PROXY: "*", no_proxy: "*", HOME: directory },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const decoder = new MessageDecoder();
  const exited = once(host, "exit");
  let sequence = 0;
  function send(command: object, onPreview?: () => void): Promise<unknown> {
    const id = String(++sequence);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error("本地模型响应超时")), 200_000);
      const finish = (error?: unknown, value?: unknown) => {
        clearTimeout(timer);
        host.stdout.off("data", read);
        host.off("exit", closed);
        if (error) reject(error);
        else resolve(value);
      };
      const closed = () => finish(new Error("本地程序已退出"));
      const read = (chunk: Buffer) => {
        for (const reply of decoder.push(chunk) as NativeMessage[]) {
          if (reply.id !== id) continue;
          if ("event" in reply) { if (reply.translations.some(item => item.text.trim())) onPreview?.(); }
          else if (!reply.ok) finish(new Error(reply.error.code));
          else finish(undefined, reply.result);
        }
      };
      host.once("exit", closed);
      host.stdout.on("data", read);
      host.stdin.write(encodeMessage({ id, command }));
    });
  }
  async function close() {
    host.stdin.end();
    const kill = setTimeout(() => host.kill(), 2000);
    await exited;
    clearTimeout(kill);
    await rm(directory, { recursive: true, force: true });
  }
  return { send, close };
}
