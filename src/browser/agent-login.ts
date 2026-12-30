import type { BrowserContext, Page, Response } from "playwright";
import { z } from "zod";
import { AgentLoginError } from "../i18n/login.js";
import { AgentDeviceStore } from "./agent-device.js";

const sessionSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  user: z.object({ type: z.literal("agent") })
});

export function redactLoginSecrets(text: string): string {
  return text
    .replace(/((?:\b|%23|%26|%3F)(?:clientSecret|grant)(?:=|%3D))[^&\s"'<>\\]+/gi, "$1[redacted]")
    .replace(/("(?:grant|clientSecret)"\s*:\s*")[^"]*"/gi, '$1[redacted]"');
}

/** A grant has no client-side mode flag. The API enforces its use count and expiry. */
export class AgentLogin {
  private readonly pending = new WeakMap<BrowserContext, Promise<void>>();
  private readonly authenticated = new WeakSet<BrowserContext>();
  readonly grantStore?: AgentDeviceStore;

  private constructor(private readonly url: URL, browser: string, private readonly timeout: number) {
    if (url.hash.startsWith("#grant=")) {
      this.grantStore = new AgentDeviceStore(url.origin, url.hash.slice("#grant=".length), browser);
    }
  }

  static fromUrl(value: string | undefined, browser: string, timeout: number): AgentLogin | undefined {
    if (!value || !URL.canParse(value)) return;
    const url = new URL(value);
    if (url.pathname !== "/agent/login") return;
    if (!url.hash && !url.searchParams.has("clientId") && !url.searchParams.has("clientSecret")) return;
    return new AgentLogin(url, browser, timeout);
  }

  private validate(): void {
    const { hash, searchParams, protocol, password, username } = this.url;
    const hasClientId = searchParams.has("clientId");
    const hasSecret = searchParams.has("clientSecret");
    const valid = hash
      ? /^#grant=[0-9a-f-]{36}\.[a-zA-Z0-9_-]{43}$/.test(hash) && !hasClientId && !hasSecret
      : searchParams.get("clientId") && searchParams.get("clientSecret");
    if (!valid || username || password || !["https:", "http:"].includes(protocol)) {
      throw new AgentLoginError("invalid");
    }
  }

  hasSession(context: BrowserContext): boolean {
    return this.authenticated.has(context);
  }

  // Concurrent tools must not race to consume a single-use link.
  async login(context: BrowserContext): Promise<void> {
    const existing = this.pending.get(context);
    if (existing) return existing;
    this.validate();
    const attempt = this.authenticate(context).catch(error => {
      if (error instanceof AgentLoginError) throw error;
      // Playwright navigation errors may include the full credential URL.
      throw new AgentLoginError("unconfirmed");
    });
    this.pending.set(context, attempt);
    try {
      await attempt;
    } finally {
      this.pending.delete(context);
    }
  }

  private async authenticate(context: BrowserContext): Promise<void> {
    if (this.grantStore && this.authenticated.has(context) && await this.currentSession(context)) return;

    this.authenticated.delete(context);
    // A fresh document forces Vue's login hook to run even on a retry. Keep the
    // credential page out of history, snapshots and the active business window.
    const page = await context.newPage();
    try {
      const [response] = await Promise.all([
        page.waitForResponse(res => res.url() === this.url.origin + "/api/v1/agent/login" &&
          res.request().method() === "POST", { timeout: this.timeout }),
        page.goto(this.url.href, { waitUntil: "domcontentloaded", timeout: this.timeout })
      ]);
      await this.confirm(page, response);
      this.authenticated.add(context);
    } finally {
      await page.close();
    }
  }

  private async confirm(page: Page, response: Response): Promise<void> {
    if ([400, 401, 403].includes(response.status())) {
      throw new AgentLoginError(this.grantStore ? "grantRejected" : "legacyRejected");
    }
    if (!response.ok()) throw new AgentLoginError("unconfirmed");
    const session = sessionSchema.parse(await response.json());
    const cookies = await page.context().cookies(this.url.origin);
    if (!cookies.some(cookie => cookie.name === "JWT" && cookie.value === session.accessToken)) {
      throw new AgentLoginError("unconfirmed");
    }
    await this.grantStore?.save(page.context(), response.request().postDataJSON()?.did);
    await page.waitForURL(url => url.origin === this.url.origin && url.pathname === "/app/index", {
      waitUntil: "domcontentloaded", timeout: this.timeout
    });
  }

  private async currentSession(context: BrowserContext): Promise<boolean> {
    const response = await context.request.get(this.url.origin + "/api/v1/auth/current", {
      maxRedirects: 0, timeout: this.timeout
    });
    try {
      if (response.status() === 401) return false;
      if (!response.ok()) throw new AgentLoginError("unconfirmed");
      const current = await response.json();
      if (current?.status !== true || current?.type !== "agent") throw new AgentLoginError("unconfirmed");
      return true;
    } finally {
      await response.dispose();
    }
  }
}
