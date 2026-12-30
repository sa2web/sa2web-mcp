import { createHash, randomUUID } from "node:crypto";
import type { Stats } from "node:fs";
import { lstat, mkdir, readFile, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { BrowserContext, BrowserContextOptions } from "playwright";
import { z } from "zod";
import { AgentLoginError } from "../i18n/login.js";

const deviceDirectory = resolve(process.env.SA2_DEVICE_DIR?.trim() || join(homedir(), ".sa2-mcp", "devices"));
const bindingSchema = z.object({
  did: z.string().uuid(),
  proof: z.string().regex(/^[a-zA-Z0-9_-]{43}$/),
  expires: z.number().positive()
}).strict();

function checkPermissions(stats: Stats, directory: boolean): void {
  if (directory ? !stats.isDirectory() : !stats.isFile()) throw new AgentLoginError("deviceState");
  if (process.getuid && (stats.uid !== process.getuid() || (stats.mode & 0o077) !== 0)) {
    throw new AgentLoginError("deviceState");
  }
}

async function privateDirectory(): Promise<void> {
  await mkdir(deviceDirectory, { recursive: true, mode: 0o700 });
  checkPermissions(await lstat(deviceDirectory), true);
}

function containsPath(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return !isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep);
}

export async function checkUploadPaths(paths: string[]): Promise<void> {
  const root = await realpath(deviceDirectory).catch(error => {
    if (error.code !== "ENOENT") throw new AgentLoginError("deviceState");
    return undefined;
  });
  if (!root) return;
  for (const path of paths) {
    const file = await realpath(path);
    if (containsPath(root, file) || containsPath(file, root)) {
      throw new AgentLoginError("protectedFile");
    }
  }
}

/** Only the Agent device proof is durable. Never serialize a browser profile or session tokens. */
export class AgentDeviceStore {
  private readonly file: string;
  private readonly cookieName: string;

  constructor(private readonly origin: string, grant: string, browser: string) {
    const key = createHash("sha256").update(JSON.stringify([origin, browser, grant])).digest("hex");
    this.file = join(deviceDirectory, key + ".json");
    this.cookieName = "sa_agent_" + grant.split(".")[0];
  }

  async load(): Promise<BrowserContextOptions["storageState"]> {
    try {
      // Check access before allowing the server to bind a new browser.
      await privateDirectory();
      const stats = await lstat(this.file).catch(error => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      });
      if (!stats) return undefined;
      checkPermissions(stats, false);
      const binding = bindingSchema.parse(JSON.parse(await readFile(this.file, "utf8")));
      if (binding.expires * 1000 <= Date.now()) throw new AgentLoginError("deviceState");
      const url = new URL(this.origin);
      return {
        origins: [{ origin: this.origin, localStorage: [{ name: "did", value: binding.did }] }],
        cookies: [{
          name: this.cookieName, value: binding.proof, expires: binding.expires,
          domain: url.hostname, path: "/", httpOnly: true, secure: url.protocol === "https:", sameSite: "Lax"
        }]
      };
    } catch {
      throw new AgentLoginError("deviceState");
    }
  }

  async save(context: BrowserContext, did: unknown): Promise<void> {
    const temp = this.file + "." + randomUUID();
    try {
      const proof = (await context.cookies(this.origin)).find(cookie => cookie.name === this.cookieName);
      // ONCE and TIMED issue only the session cookie.
      if (!proof) return;
      const url = new URL(this.origin);
      if (!proof.httpOnly || proof.domain !== url.hostname || proof.path !== "/" ||
          (url.protocol === "https:" && !proof.secure)) throw new AgentLoginError("deviceState");
      const binding = bindingSchema.parse({ did, proof: proof.value, expires: proof.expires });
      await privateDirectory();
      await writeFile(temp, JSON.stringify(binding), { flag: "wx", mode: 0o600 });
      await rename(temp, this.file);
    } catch {
      await unlink(temp).catch(error => {
        if (error.code !== "ENOENT") throw new AgentLoginError("deviceState");
      });
      throw new AgentLoginError("deviceState");
    }
  }
}
