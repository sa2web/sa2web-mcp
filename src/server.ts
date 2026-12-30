import { appendFileSync, mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, dirname, extname } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Browser, BrowserContext, CDPSession, chromium, devices, Dialog, firefox, Frame, Locator, Page, webkit } from "playwright";
import { z } from "zod";
import { WebAgentClient } from "./browser/web-agent-client.js";
import { AgentLogin, redactLoginSecrets } from "./browser/agent-login.js";
import { checkUploadPaths } from "./browser/agent-device.js";
import { AgentLoginError, loginMessages } from "./i18n/login.js";
import { uploadFiles } from "./browser/file-upload.js";
import { watchPageUrlPolicy } from "./browser/web-page-url.js";
import { registerWebAgentTools } from "./tools/web-agent.js";
import { Sa2ChatClient } from "./api/sa2-chat-client.js";
import { registerCommunicationTools } from "./tools/communication.js";
import { registerHandoffTools } from "./tools/handoff.js";
import { HandoffTasks } from "./tasks/handoff-tasks.js";
import { HandoffTaskTransport } from "./tasks/transport.js";
import { readHandoffBrowserContext } from "./browser/handoff-context.js";

type BrowserName = "chromium" | "firefox" | "webkit";
type LogLevel = "trace" | "debug" | "info" | "warn" | "error" | "fatal" | "off";

const LOG_LEVEL_PRIORITY: Record<LogLevel, number> = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  fatal: 60,
  off: Number.POSITIVE_INFINITY
};

const logSettings = {
  level: parseLogLevel(process.env.SA2_LOG_LEVEL),
  file: process.env.SA2_LOG_FILE?.trim() || undefined,
  stderr: parseBoolean(process.env.SA2_LOG_STDERR, true)
};

let logFileReady = false;
let logFileFailureReported = false;

class Logger {
  constructor(private readonly category: string) {}

  child(category: string): Logger {
    return new Logger(`${this.category}.${category}`);
  }

  trace(message: string, context?: unknown): void {
    this.write("trace", message, context);
  }

  debug(message: string, context?: unknown): void {
    this.write("debug", message, context);
  }

  info(message: string, context?: unknown): void {
    this.write("info", message, context);
  }

  warn(message: string, context?: unknown): void {
    this.write("warn", message, context);
  }

  error(message: string, context?: unknown): void {
    this.write("error", message, context);
  }

  fatal(message: string, context?: unknown): void {
    this.write("fatal", message, context);
  }

  private write(level: Exclude<LogLevel, "off">, message: string, context?: unknown): void {
    if (LOG_LEVEL_PRIORITY[level] < LOG_LEVEL_PRIORITY[logSettings.level]) return;
    const details = context === undefined ? "" : ` ${serializeLogContext(context)}`;
    const line = `[${new Date().toISOString()}] [${level.toUpperCase()}] [${this.category}] ${message}${details}\n`;

    if (logSettings.stderr) process.stderr.write(line);
    if (!logSettings.file) return;

    try {
      if (!logFileReady) {
        mkdirSync(dirname(logSettings.file), { recursive: true });
        logFileReady = true;
      }
      appendFileSync(logSettings.file, line, "utf8");
    } catch (error) {
      if (!logFileFailureReported) {
        logFileFailureReported = true;
        process.stderr.write(`[${new Date().toISOString()}] [ERROR] [server.logger] Unable to write SA2_LOG_FILE: ${formatError(error)}\n`);
      }
    }
  }
}

function serializeLogContext(context: unknown): string {
  try {
    return JSON.stringify(redactLogValue(context, new WeakSet<object>(), 0));
  } catch (error) {
    return JSON.stringify({ serializationError: formatError(error) });
  }
}

function redactLogValue(value: unknown, seen: WeakSet<object>, depth: number): unknown {
  if (depth > 6) return "[max-depth]";
  if (typeof value === "string") return redactLogString(value);
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactLogString(value.message),
      stack: value.stack ? redactLogString(value.stack) : undefined
    };
  }
  if (value instanceof URL) return redactLogString(value.toString());
  if (seen.has(value)) return "[circular]";
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => redactLogValue(item, seen, depth + 1));

  const output: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    output[key] = /secret|password|token|authorization|cookie|grant/i.test(key) ? "[redacted]" : redactLogValue(item, seen, depth + 1);
  }
  return output;
}

function redactLogString(value: string): string {
  return redactLoginSecrets(value)
    .replace(/([?&](?:access_token|refresh_token|token|api_key|apikey|password)=)[^&\s]+/gi, "$1[redacted]")
    .replace(/("(?:access_token|refresh_token|token|api_key|apikey|password|authorization|cookie)"\s*:\s*")[^"]*(")/gi, "$1[redacted]$2")
    .replace(/(authorization\s*[:=]\s*(?:bearer\s+)?)[^\s,]+/gi, "$1[redacted]")
    .replace(/((?:grant|clientSecret|access_token|refresh_token|token|api_key|apikey|password|cookie)\s*[=:]\s*)[^&,\s}]+/gi, "$1[redacted]");
}

function formatError(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${redactLogString(error.message)}` : redactLogString(String(error));
}

type ElementRef = {
  ref: string;
  kind:
    | "link"
    | "button"
    | "input"
    | "textarea"
    | "select"
    | "checkbox"
    | "radio"
    | "file"
    | "editable"
    | "generic"
    | "image"
    | "video"
    | "audio"
    | "source";
  selector: string;
  framePath: string[];
  text?: string;
  href?: string | null;
  label?: string;
  value?: string;
  placeholder?: string | null;
  inputType?: string | null;
  role?: string | null;
};

type LocatorArgs = {
  ref?: string;
  selector?: string;
  role?: string;
  name?: string;
  text?: string;
};

type SnapshotItem = {
  text: string;
  ref?: ElementRef;
  framePath: string[];
};

type SnapshotPayload = {
  url: string;
  title: string;
  lines: string[];
  refs: ElementRef[];
};

type ClipboardFilePayload = {
  name: string;
  mimeType: string;
  base64: string;
};

type ClipboardPayload = {
  text?: string;
  html?: string;
  rtf?: string;
  files: ClipboardFilePayload[];
};

type DeviceEmulationState = {
  enabled: boolean;
  preset: string;
  width: number;
  height: number;
  screenWidth: number;
  screenHeight: number;
  deviceScaleFactor: number;
  hasTouch: boolean;
  userAgent: string;
  orientation: "portrait" | "landscape";
  implementation: "cdp" | "playwright-viewport" | "none";
};

type WaitUntil = "load" | "domcontentloaded" | "networkidle";
type ApiGetResult<T = unknown> = { data: T; recoveredLogin: boolean };
type RemoteOpenResult = { remoteUrl: string; recoveredLogin: boolean; stillOnLogin: boolean; frameLoaded: boolean };

type FreeBrowseResponse = {
  freebrowse?: boolean;
  searchEngine?: { name?: string; url?: string };
  proxies?: Array<{ id?: number; name?: string; label?: string }>;
};

type SaasCategory = {
  id?: number;
  name?: string;
  saasList?: SaasSite[];
};

type SaasSite = {
  id?: number;
  saas?: string;
  saasLabel?: string;
  siteId?: number;
  name?: string;
  url?: string;
  cateId?: number;
  cateName?: string;
};

type WorkspaceCategory = { workspaceList: WorkspaceSite[] };

type WorkspaceSite = {
  id?: number;
  name?: string;
  origin?: string;
  url?: string;
  accounts?: WorkspaceAccount[];
};

type WorkspaceAccount = {
  id?: number;
  username?: string;
  email?: string;
  chromeId?: string;
  siteId?: number;
  url?: string;
};

type InnerSite = {
  id?: number;
  name?: string;
  url?: string;
  intro?: string;
};

type TargetType = "saas" | "workspace" | "inner";

type ListedTarget = {
  targetId: string;
  type: TargetType;
  id?: number;
  name?: string;
  label: string;
  url?: string;
  openArgs: Record<string, unknown>;
  raw: unknown;
};

// The admin app and the RBI shell can run on separate ports in development.
const loginUrl = process.env.SA2_LOGIN_URL?.trim();
const baseUrl = process.env.SA2_BASE_URL?.trim();
const config = {
  rbiOrigin: inferBaseUrl(baseUrl || loginUrl) ?? "",
  adminOrigin: inferBaseUrl(loginUrl || baseUrl) ?? "",
  loginUrl,
  loginRedirectPath: process.env.SA2_LOGIN_REDIRECT_PATH ?? "/app/login",
  loginRedirectWaitMs: parseInteger(process.env.SA2_LOGIN_REDIRECT_WAIT_MS, 8000),
  rbiFrameSelector: process.env.SA2_RBI_FRAME_SELECTOR?.trim() || "#rbi-frame",
  rbiFrameWaitMs: parseInteger(process.env.SA2_RBI_FRAME_WAIT_MS, 5000),
  rbiFrameContentWaitMs: parseInteger(process.env.SA2_RBI_FRAME_CONTENT_WAIT_MS, 15000),
  autoLoginBeforeNavigate: parseBoolean(process.env.SA2_AUTO_LOGIN_BEFORE_NAVIGATE, true),
  loginSettleMs: parseInteger(process.env.SA2_LOGIN_SETTLE_MS, 1500),
  headless: parseBoolean(process.env.SA2_HEADLESS, false),
  ignoreHttpsErrors: parseBoolean(process.env.SA2_IGNORE_HTTPS_ERRORS, !loginUrl?.includes("#grant=")),
  browserName: parseBrowserName(process.env.SA2_BROWSER ?? "chromium"),
  viewport: {
    width: parseInteger(process.env.SA2_VIEWPORT_WIDTH, 1440),
    height: parseInteger(process.env.SA2_VIEWPORT_HEIGHT, 1000)
  },
  navigationTimeoutMs: parseInteger(process.env.SA2_NAVIGATION_TIMEOUT_MS, 45_000),
  actionTimeoutMs: parseInteger(process.env.SA2_ACTION_TIMEOUT_MS, 15_000)
};

const agentLogin = AgentLogin.fromUrl(loginUrl, config.browserName, config.navigationTimeoutMs);
const logger = new Logger("server");
const browserLogger = logger.child("browser");
const navigationLogger = logger.child("navigation");
const apiLogger = logger.child("api");
const snapshotLogger = logger.child("snapshot");
const actionLogger = logger.child("action");

let browser: Browser | undefined;
let context: BrowserContext | undefined;
let page: Page | undefined;
let lastRefs = new Map<string, ElementRef>();
let openingPage: Promise<Page> | undefined;
let pendingDialog: Dialog | undefined;
let lastDialog: { type: string; message: string; defaultValue: string } | undefined;
let dialogPage: Page | undefined;
let deviceCdpSession: CDPSession | undefined;
let deviceCdpPage: Page | undefined;
let originalDeviceIdentity: { userAgent: string; platform: string; acceptLanguage: string } | undefined;
let originalRbiFrameStyle: { page: Page; value: string | null } | undefined;
let desktopViewportBeforeEmulation: { width: number; height: number } | undefined;
let deviceEmulationState: DeviceEmulationState = {
  enabled: false,
  preset: "Desktop",
  width: config.viewport.width,
  height: config.viewport.height,
  screenWidth: config.viewport.width,
  screenHeight: config.viewport.height,
  deviceScaleFactor: 1,
  hasTouch: false,
  userAgent: "",
  orientation: "landscape",
  implementation: "none"
};

const server = new McpServer({
  name: "sa2web-mcp",
  version: "0.1.0"
});

const chatClient = new Sa2ChatClient(
  config.adminOrigin,
  async () => {
    const currentPage = await ensurePage();
    return currentPage.context().request;
  },
  async () => {
    const currentPage = await ensurePage();
    if (agentLogin) return agentLogin.login(currentPage.context());
    const loginPage = await currentPage.context().newPage();
    try {
      await openLoginPage(loginPage, "domcontentloaded");
    } finally {
      await loginPage.close();
    }
  },
  config.actionTimeoutMs
);
const updatePageUrlTool = registerWebAgentTools(
  server, new WebAgentClient(ensurePage, config.rbiOrigin, config.rbiFrameSelector, config.actionTimeoutMs)
);
registerCommunicationTools(server, chatClient);
registerHandoffTools(
  server,
  chatClient,
  async () => readHandoffBrowserContext(await ensurePage()),
  () => lastRefs.clear()
);

server.tool(
  "sa2_help",
  "Start here. Explains the simplest SA2 remote-browser workflow and which tools to call next.",
  {},
  async () =>
    jsonResult({
      recommendedWorkflow: [
        "For Agent messaging, call sa2_list_communication_targets, then sa2_chat_send_message with an allowed target or a configured default route. Reuse clientMessageId on retries.",
        "To open any public website, call sa2_open_target with { type: 'cloud', url: 'https://example.com' }.",
        "To open SaaS, workspace, or inner sites, call sa2_list_available_targets first, then call sa2_open_target with one targetId.",
        "After opening a target, call page_overview for the filtered page outline and observed refs. Use page_read, page_snapshot, page_find, page_retrieve, or page_rank for focused reading.",
        "When requested, use screenshot for a filtered PNG of the shared viewport or a single ref or selector. Never retry a denied capture with a legacy tool.",
        "Use go_url, back, forward and reload for the current remote window. Observe again to obtain fresh refs after navigation.",
        "When available, get_page_url returns the committed remote HTTP(S) address. Respect URL protection and never infer a missing address from the shell.",
        "Use click, input, paste, press_key, search, set_checked, select_option, scroll, move_mouse, and drag with refs from the Web Agent tools. canvas_capture captures one observed canvas. Never mix these refs with legacy browser_snapshot refs."
      ],
      examples: {
        cloudBrowse: { tool: "sa2_open_target", arguments: { type: "cloud", url: "https://example.com" } },
        cloudBrowseWithProxy: { tool: "sa2_open_target", arguments: { type: "cloud", url: "https://example.com", surf: "us" } },
        chooseSavedTarget: { tool: "sa2_list_available_targets", arguments: {} },
        openSavedTarget: { tool: "sa2_open_target", arguments: { targetId: "workspace:123" } }
      },
      compatibilityTools: [
        "browser_navigate",
        "browser_navigate_back",
        "browser_navigate_forward",
        "browser_reload",
        "browser_list_proxies",
        "browser_list_saas_sites",
        "browser_enter_saas_site",
        "browser_list_workspaces",
        "browser_enter_workspace",
        "browser_list_inner_sites",
        "browser_enter_inner_site",
        "browser_evaluate",
        "browser_run_code"
      ]
    })
);

server.tool(
  "sa2_list_available_targets",
  "Use this first when the user wants to open a SaaS site, workspace, inner site, or asks what saved targets are available. Returns stable targetId values for sa2_open_target.",
  {},
  async () => {
    const result = await listAvailableTargets();
    return jsonResult(result);
  }
);

server.tool(
  "sa2_open_target",
  "Open any SA2 target with one tool. For public websites use type=cloud and url. Saved targets can be opened by targetId or by type plus name; name matching is case-insensitive.",
  {
    targetId: z.string().optional().describe("Stable id returned by sa2_list_available_targets, such as saas:12, workspace:34, or inner:56. For a named workspace, match both site and username in the label. Never substitute a direct URL for workspace access."),
    type: z.enum(["cloud", "saas", "workspace", "inner"]).optional().describe("Use cloud for arbitrary public URLs, or saas/workspace/inner for saved targets."),
    id: z.number().optional().describe("Saved target id. For workspace this means account id."),
    name: z.string().optional().describe("Optional saved target name when id/targetId is unknown."),
    target_ref: z.string().optional().describe("Alias of name for clients that use target_ref."),
    platform: z.string().optional().describe("Alias of name for clients that identify a saved SaaS target by platform."),
    url: z.string().optional().describe("Target website URL. Required when type=cloud."),
    surf: z.string().optional().describe("Cloud browsing proxy name. Invalid or missing values use direct."),
    waitUntil: z.enum(["load", "domcontentloaded", "networkidle"]).default("domcontentloaded")
  },
  async (args: {
    targetId?: string;
    type?: "cloud" | TargetType;
    id?: number;
    name?: string;
    target_ref?: string;
    platform?: string;
    url?: string;
    surf?: string;
    waitUntil: WaitUntil;
  }) => jsonResult(await openSmartTarget(args))
);

server.tool(
  "browser_open_login",
  loginMessages.description,
  {
    waitUntil: z.enum(["load", "domcontentloaded", "networkidle"]).default("domcontentloaded")
  },
  async ({ waitUntil }: { waitUntil: "load" | "domcontentloaded" | "networkidle" }) => {
    if (!config.loginUrl) throw new AgentLoginError("missing");
    const p = await ensurePage();
    await openLoginPage(p, waitUntil);
    if (agentLogin && p.url() === "about:blank") {
      await openAppIndex(p, waitUntil);
    }
    return textResult(agentLogin ? loginMessages.authenticated : loginMessages.opened);
  }
);

server.tool(
  "browser_navigate",
  "Advanced compatibility tool. Navigate to a public URL through cloud browsing. Prefer sa2_open_target with type=cloud for simpler agent behavior.",
  {
    url: z.string().min(1).describe("The target website URL to open through the remote browser."),
    surf: z.string().optional().describe("Optional proxy name from /api/v1/home/freebrowse proxies. Defaults to direct."),
    waitUntil: z.enum(["load", "domcontentloaded", "networkidle"]).default("domcontentloaded")
  },
  async ({ url, surf, waitUntil }: { url: string; surf?: string; waitUntil: WaitUntil }) => {
    const resolvedSurf = await resolveSurfName(surf);
    const remoteUrl = buildCloudBrowseUrl(url, resolvedSurf);
    const result = await openRemoteUrl(remoteUrl, waitUntil);
    return jsonResult({
      remoteUrl: result.remoteUrl,
      surf: resolvedSurf,
      requestedSurf: surf ?? null,
      recoveredLogin: result.recoveredLogin,
      stillOnLogin: result.stillOnLogin,
      frameLoaded: result.frameLoaded
    });
  }
);

server.tool("browser_navigate_back", "Go back by clicking the remote browser toolbar button #btn-back.", {}, async () => {
  const p = await ensurePage();
  await clickToolbarButton(p, "#btn-back");
  return textResult("Navigated back.");
});

server.tool("browser_navigate_forward", "Go forward by clicking the remote browser toolbar button #btn-forward.", {}, async () => {
  const p = await ensurePage();
  await clickToolbarButton(p, "#btn-forward");
  return textResult("Navigated forward.");
});

server.tool("browser_reload", "Reload by clicking the remote browser toolbar button #btn-reload.", {}, async () => {
  const p = await ensurePage();
  await clickToolbarButton(p, "#btn-reload");
  return textResult("Reloaded.");
});

server.tool("browser_list_saas_sites", "Advanced compatibility tool. List all SaaS sites from /api/v1/home/saas. Prefer sa2_list_available_targets.", {}, async () => {
  const result = await browserApiGet<SaasCategory[]>("/api/v1/home/saas");
  return jsonResult({
    recoveredLogin: result.recoveredLogin,
    raw: result.data,
    sites: flattenSaasSites(result.data)
  });
});

server.tool("browser_list_proxies", "Advanced compatibility tool. List cloud browsing proxy options from /api/v1/home/freebrowse.", {}, async () => {
  const result = await browserApiGet<FreeBrowseResponse>("/api/v1/home/freebrowse");
  const proxies = result.data.proxies ?? [];
  return jsonResult({
    recoveredLogin: result.recoveredLogin,
    freebrowse: result.data.freebrowse ?? false,
    searchEngine: result.data.searchEngine ?? null,
    raw: result.data,
    proxies,
    options: [{ id: 0, name: "direct", label: "Direct" }, ...proxies]
  });
});

server.tool(
  "browser_enter_saas_site",
  "Advanced compatibility tool. Enter a SaaS site by saasList id or name. Prefer sa2_open_target with a targetId.",
  {
    id: z.number().optional(),
    name: z.string().optional(),
    waitUntil: z.enum(["load", "domcontentloaded", "networkidle"]).default("domcontentloaded")
  },
  async ({ id, name, waitUntil }: { id?: number; name?: string; waitUntil: WaitUntil }) => {
    const sites = flattenSaasSites((await browserApiGet<SaasCategory[]>("/api/v1/home/saas")).data);
    const site = findByIdOrName(sites, id, name, "SaaS site");
    if (!site.saas || !site.url) throw new Error(`Matched SaaS site is missing saas or url: ${JSON.stringify(site)}`);
    const result = await openRemoteUrl(buildRemoteUrlFromParams({ saas: site.saas }, site.url), waitUntil);
    return jsonResult({ ...result, matched: site });
  }
);

server.tool("browser_list_workspaces", "Advanced compatibility tool. List all workspace sites and accounts from /api/v1/home/multis. Prefer sa2_list_available_targets.", {}, async () => {
  const result = await browserApiGet<WorkspaceCategory[]>("/api/v1/home/multis");
  return jsonResult({
    recoveredLogin: result.recoveredLogin,
    raw: result.data,
    accounts: flattenWorkspaceAccounts(result.data)
  });
});

server.tool(
  "browser_enter_workspace",
  "Advanced compatibility tool. Enter a workspace account by accountId or by siteId + username. Prefer sa2_open_target with a targetId.",
  {
    accountId: z.number().optional(),
    siteId: z.number().optional(),
    username: z.string().optional(),
    waitUntil: z.enum(["load", "domcontentloaded", "networkidle"]).default("domcontentloaded")
  },
  async ({ accountId, siteId, username, waitUntil }: { accountId?: number; siteId?: number; username?: string; waitUntil: WaitUntil }) => {
    const accounts = flattenWorkspaceAccounts((await browserApiGet<WorkspaceCategory[]>("/api/v1/home/multis")).data);
    const account = findWorkspaceAccount(accounts, accountId, siteId, username);
    if (!account.id || !account.url) throw new Error(`Matched workspace account is missing id or url: ${JSON.stringify(account)}`);
    const result = await openRemoteUrl(buildRemoteUrlFromParams({ multi: account.id }, account.url), waitUntil);
    return jsonResult({ ...result, matched: account });
  }
);

server.tool("browser_list_inner_sites", "Advanced compatibility tool. List all inner sites from /api/v1/home/innerSites. Prefer sa2_list_available_targets.", {}, async () => {
  const result = await browserApiGet<InnerSite[]>("/api/v1/home/innerSites");
  return jsonResult({
    recoveredLogin: result.recoveredLogin,
    raw: result.data,
    sites: result.data
  });
});

server.tool(
  "browser_enter_inner_site",
  "Advanced compatibility tool. Enter an inner site by id or name. Prefer sa2_open_target with a targetId.",
  {
    id: z.number().optional(),
    name: z.string().optional(),
    waitUntil: z.enum(["load", "domcontentloaded", "networkidle"]).default("domcontentloaded")
  },
  async ({ id, name, waitUntil }: { id?: number; name?: string; waitUntil: WaitUntil }) => {
    const sites = (await browserApiGet<InnerSite[]>("/api/v1/home/innerSites")).data;
    const site = findByIdOrName(sites, id, name, "inner site");
    if (!site.id || !site.url) throw new Error(`Matched inner site is missing id or url: ${JSON.stringify(site)}`);
    const result = await openRemoteUrl(buildRemoteUrlFromParams({ internal: site.id }, site.url), waitUntil);
    return jsonResult({ ...result, matched: site });
  }
);

server.tool(
  "browser_snapshot",
  [
    "Legacy compatibility tool. Prefer page_overview or snapshot through the independent RBI tools. Do not mix legacy and Web Agent refs.",
    "Capture a flat, model-readable semantic snapshot of the target page inside iframe#rbi-frame, including same-origin descendant iframes.",
    "The output is not an indented DOM tree: each line is a semantic record such as PAGE, FRAME, HEADING, TEXT, PARAGRAPH, BUTTON, LINK, INPUT, IMAGE, VIDEO, AUDIO, or SOURCE.",
    "Use ref=eN values for follow-up automation actions such as click, type, select, check, upload, hover, or drag.",
    "Readable text records include id=tN. Interactive/media records may include context=[t1,t2], which means the element is near or associated with those text records; resolve the ids by reading the matching text lines in the same snapshot.",
    "Important: id=tN and context=[tN] are snapshot-only text references, not DOM ids, not CSS selectors, and not valid refs for interaction tools. Do not pass tN, #tN, or text[id='tN'] to browser_extract_text, browser_click, or browser_type.",
    "Raw URLs and src/href/srcset values are intentionally omitted from snapshot text; elements with links or resources still receive refs and lightweight flags such as hasUrl=true or hasSource=true.",
    "Use the optional filter argument with a real CSS selector to snapshot only matching subtrees in the root page and each same-origin descendant iframe. Omit filter for the full page.",
    "Prefer this tool before interacting with the page so you can choose stable refs instead of guessing selectors."
  ].join(" "),
  {
    filter: z.string().optional().describe("Optional real CSS selector. Only matching element subtrees are included in each same-origin frame. Omit for an unfiltered full-page snapshot.")
  },
  async ({ filter }: { filter?: string }) => {
    const normalizedFilter = filter?.trim() || undefined;
    const p = await ensurePage();
    const rootFrame = await getRequiredRbiFrame(p);
    const snapshot = await collectSnapshot(rootFrame, normalizedFilter);
    return textResult(snapshot.lines.join("\n"));
  }
);

server.tool(
  "browser_extract_text",
  [
    "Legacy compatibility tool. Prefer page_read through the independent RBI tools. Do not mix legacy and Web Agent refs.",
    "Extract visible text from the current page.",
    "The optional selector must be a real CSS selector from the page DOM.",
    "Snapshot text ids such as id=t7 are only references inside browser_snapshot output; do not use t7, #t7, or text[id='t7'] as selector. Read the matching TEXT id=t7 line in the snapshot instead, or omit selector to extract all visible text."
  ].join(" "),
  {
    selector: z.string().optional().describe("Optional real CSS selector to scope text extraction. Do not pass snapshot text ids such as t7, #t7, or text[id='t7'].")
  },
  async ({ selector }: { selector?: string }) => {
    const p = await ensurePage();
    const rootFrame = await getRequiredRbiFrame(p);
    if (selector) {
      const textRef = snapshotTextRefSelector(selector);
      if (textRef) {
        throw new Error(
          `Invalid selector: ${selector}. ${textRef} is a browser_snapshot text-line id, not a DOM selector or actionable ref. Read the matching TEXT id=${textRef} line in the snapshot, use ref=eN for actions, or call browser_extract_text without selector.`
        );
      }
      const locator = await findLocatorInFrameTree(rootFrame, { selector });
      if (!locator) throw new Error(`Selector not found in iframe#rbi-frame tree: ${selector}`);
      return textResult(await locator.innerText({ timeout: config.actionTimeoutMs }));
    }
    return textResult(await collectVisibleText(rootFrame));
  }
);

server.tool(
  "browser_click",
  "Legacy compatibility tool. Prefer click through the independent RBI tools. Do not mix legacy and Web Agent refs. Click an element by snapshot ref, role/name, text, selector, or x/y coordinates.",
  {
    ref: z.string().optional(),
    selector: z.string().optional(),
    role: z.enum(["button", "link", "textbox", "checkbox", "radio", "tab", "menuitem", "combobox", "option"]).optional(),
    name: z.string().optional(),
    text: z.string().optional(),
    x: z.number().optional(),
    y: z.number().optional()
  },
  async (args: {
    ref?: string;
    selector?: string;
    role?: "button" | "link" | "textbox" | "checkbox" | "radio" | "tab" | "menuitem" | "combobox" | "option";
    name?: string;
    text?: string;
    x?: number;
    y?: number;
  }) => {
    const p = await ensurePage();
    const rootFrame = await getRequiredRbiFrame(p);
    const locator = await resolveLocator(rootFrame, args);

    if (locator) {
      return textResult(await runActionWithDialog(p, () => locator.click({ timeout: config.actionTimeoutMs, force: true }), "Clicked."));
    }

    if (typeof args.x === "number" && typeof args.y === "number") {
      const { x, y } = args;
      return textResult(await runActionWithDialog(p, () => p.mouse.click(x, y), `Clicked at ${x},${y}.`));
    }

    throw new Error("Provide one of ref, selector, role/name, text, or x/y.");
  }
);

server.tool(
  "browser_type",
  "Legacy compatibility tool. Prefer input through the independent RBI tools. Do not mix legacy and Web Agent refs. Type or fill text into an element by snapshot ref, role/name, selector, or the focused element. Textareas and contenteditable rich-text editors preserve multiline input; both actual newlines and escaped \\n sequences are accepted.",
  {
    text: z.string(),
    ref: z.string().optional(),
    selector: z.string().optional(),
    role: z.enum(["textbox", "searchbox", "combobox"]).optional(),
    name: z.string().optional(),
    pressEnter: z.boolean().default(false),
    append: z.boolean().default(false)
  },
  async (args: {
    text: string;
    ref?: string;
    selector?: string;
    role?: "textbox" | "searchbox" | "combobox";
    name?: string;
    pressEnter: boolean;
    append: boolean;
  }) => {
    actionLogger.info("browser_type requested", {
      ref: args.ref ?? null,
      selector: args.selector ?? null,
      role: args.role ?? null,
      name: args.name ?? null,
      textLength: args.text.length,
      lineCount: normalizeMultilineText(args.text).split("\n").length,
      append: args.append,
      pressEnter: args.pressEnter
    });
    const p = await ensurePage();
    const rootFrame = await getRequiredRbiFrame(p);
    const locator = (await resolveLocator(rootFrame, args)) ?? (await findFocusedEditableInFrameTree(rootFrame));
    actionLogger.info("browser_type locator resolved", { hasLocator: Boolean(locator) });

    const action = async () => {
      if (locator) {
        await typeIntoLocator(p, locator, args.text, args.append);
      } else {
        await p.keyboard.type(args.text);
      }

      if (args.pressEnter) {
        await p.waitForTimeout(1000);
        await p.keyboard.press("Enter");
      }
    };

    const result = await runActionWithDialog(p, action, "Typed.",args.text.length*1000+3000);
    if (result !== "Typed.") {
      return textResult(result);
    }

    return textResult("Typed.");
  }
);

server.tool(
  "browser_press",
  "Legacy compatibility tool. Prefer press_key through the independent RBI tools. Do not mix legacy and Web Agent refs. Press a keyboard key, such as Enter, Escape, Tab, ArrowDown, or Control+A.",
  { key: z.string().min(1) },
  async ({ key }: { key: string }) => {
    const p = await ensurePage();
    return textResult(await runActionWithDialog(p, () => p.keyboard.press(key), `Pressed ${key}.`));
  }
);

server.tool(
  "browser_press_key",
  "Legacy compatibility tool. Prefer press_key through the independent RBI tools. Do not mix legacy and Web Agent refs. Press a keyboard key, such as Enter, Escape, Tab, ArrowDown, or Control+A.",
  { key: z.string().min(1) },
  async ({ key }: { key: string }) => {
    const p = await ensurePage();
    return textResult(await runActionWithDialog(p, () => p.keyboard.press(key), `Pressed ${key}.`));
  }
);
server.tool(
  "browser_wait",
  "Wait for time, text, selector, or URL substring.",
  {
    ms: z.number().int().positive().optional(),
    text: z.string().optional(),
    selector: z.string().optional(),
    urlIncludes: z.string().optional()
  },
  async ({ ms, text, selector, urlIncludes }: { ms?: number; text?: string; selector?: string; urlIncludes?: string }) => {
    const p = await ensurePage();
    const rootFrame = await getRequiredRbiFrame(p);

    if (selector) {
      await waitForLocatorInFrameTree(rootFrame, { selector }, config.navigationTimeoutMs);
      return textResult(`Found selector: ${selector}`);
    }

    if (text) {
      await waitForLocatorInFrameTree(rootFrame, { text }, config.navigationTimeoutMs);
      return textResult(`Found text: ${text}`);
    }

    if (urlIncludes) {
      await waitForUrlIncludes(p, rootFrame, urlIncludes);
      return textResult(`URL includes: ${urlIncludes}`);
    }

    await p.waitForTimeout(ms ?? 1000);
    return textResult(`Waited ${ms ?? 1000}ms.`);
  }
);

server.tool(
  "browser_scroll",
  "Legacy compatibility tool. Prefer scroll through the independent RBI tools. Do not mix legacy and Web Agent refs. Scroll the target page or a scrollable element. With no target or movement arguments, scrolls the root page down 600px. Use ref/selector/role/name/text with mode=intoView to reveal an element, mode=by for relative movement, or mode=to/top/bottom for an absolute position.",
  {
    ref: z.string().optional(),
    selector: z.string().optional(),
    role: z.enum(["button", "link", "textbox", "checkbox", "radio", "tab", "menuitem", "combobox", "option"]).optional(),
    name: z.string().optional(),
    text: z.string().optional(),
    mode: z.enum(["by", "to", "intoView"]).optional(),
    direction: z.enum(["up", "down", "left", "right", "top", "bottom"]).optional(),
    amount: z.number().positive().optional(),
    x: z.number().optional(),
    y: z.number().optional(),
    behavior: z.enum(["auto", "smooth"]).default("auto"),
    block: z.enum(["start", "center", "end", "nearest"]).default("center"),
    inline: z.enum(["start", "center", "end", "nearest"]).default("nearest")
  },
  async (args: LocatorArgs & {
    mode?: "by" | "to" | "intoView";
    direction?: "up" | "down" | "left" | "right" | "top" | "bottom";
    amount?: number;
    x?: number;
    y?: number;
    behavior: "auto" | "smooth";
    block: "start" | "center" | "end" | "nearest";
    inline: "start" | "center" | "end" | "nearest";
  }) => {
    const p = await ensurePage();
    const rootFrame = await getRequiredRbiFrame(p);
    const hasTarget = Boolean(args.ref || args.selector || args.role || args.name || args.text);
    const locator = hasTarget ? await resolveLocator(rootFrame, args) : undefined;
    if (hasTarget && !locator) throw new Error("Unable to find the requested scroll target.");

    const hasMovement = args.direction !== undefined || args.x !== undefined || args.y !== undefined || args.amount !== undefined;
    const mode = args.mode ?? (locator && !hasMovement ? "intoView" : "by");
    if (mode === "intoView" && !locator) throw new Error("mode=intoView requires ref, selector, role/name, or text.");

    let scrollResult: Record<string, unknown> | undefined;
    const status = await runActionWithDialog(
      p,
      async () => {
        scrollResult = await performScroll(rootFrame, locator, {
          mode,
          direction: args.direction,
          amount: args.amount ?? 600,
          x: args.x,
          y: args.y,
          behavior: args.behavior,
          block: args.block,
          inline: args.inline
        });
      },
      "Scrolled."
    );
    if (status !== "Scrolled.") return textResult(status);
    return jsonResult({ action: "scrolled", ...(scrollResult ?? {}) });
  }
);

server.tool(
  "browser_hover",
  "Legacy compatibility tool. Prefer move_mouse through the independent RBI tools. Do not mix legacy and Web Agent refs. Hover over an element by snapshot ref, role/name, text, or selector.",
  {
    ref: z.string().optional(),
    selector: z.string().optional(),
    role: z.enum(["button", "link", "textbox", "checkbox", "radio", "tab", "menuitem", "combobox", "option"]).optional(),
    name: z.string().optional(),
    text: z.string().optional()
  },
  async (args: LocatorArgs) => {
    const p = await ensurePage();
    const rootFrame = await getRequiredRbiFrame(p);
    const locator = await resolveLocator(rootFrame, args);
    if (!locator) throw new Error("Provide one of ref, selector, role/name, or text.");
    return textResult(await runActionWithDialog(p, () => locator.hover({ timeout: config.actionTimeoutMs }), "Hovered."));
  }
);

server.tool(
  "browser_drag",
  "Legacy compatibility tool. Prefer drag through the independent RBI tools. Do not mix legacy and Web Agent refs. Drag and drop from one element to another by ref or selector.",
  {
    startRef: z.string().optional(),
    startSelector: z.string().optional(),
    endRef: z.string().optional(),
    endSelector: z.string().optional()
  },
  async (args: { startRef?: string; startSelector?: string; endRef?: string; endSelector?: string }) => {
    const p = await ensurePage();
    const rootFrame = await getRequiredRbiFrame(p);
    const source = await resolveLocator(rootFrame, { ref: args.startRef, selector: args.startSelector });
    const target = await resolveLocator(rootFrame, { ref: args.endRef, selector: args.endSelector });
    if (!source || !target) throw new Error("Provide startRef/startSelector and endRef/endSelector.");
    return textResult(await runActionWithDialog(p, () => source.dragTo(target, { timeout: config.actionTimeoutMs }), "Dragged."));
  }
);

server.tool(
  "browser_fill_form",
  "Legacy compatibility tool. Prefer input through the independent RBI tools. Do not mix legacy and Web Agent refs. Fill multiple form fields at once.",
  {
    fields: z.array(
      z.object({
        ref: z.string().optional(),
        selector: z.string().optional(),
        role: z.enum(["textbox", "searchbox", "combobox"]).optional(),
        name: z.string().optional(),
        text: z.string().optional(),
        value: z.string()
      })
    )
  },
  async ({ fields }: { fields: Array<LocatorArgs & { value: string }> }) => {
    const p = await ensurePage();
    const rootFrame = await getRequiredRbiFrame(p);
    const result = await runActionWithDialog(
      p,
      async () => {
        for (const field of fields) {
          const locator = await resolveLocator(rootFrame, field);
          if (!locator) throw new Error(`Unable to locate form field: ${JSON.stringify(field)}`);
          await locator.fill(field.value, { timeout: config.actionTimeoutMs });
        }
      },
      `Filled ${fields.length} field${fields.length === 1 ? "" : "s"}.`
    );
    return textResult(result);
  }
);

server.tool(
  "browser_select_option",
  "Legacy compatibility tool. Prefer select_option through the independent RBI tools. Do not mix legacy and Web Agent refs. Select dropdown option values by ref or selector.",
  {
    ref: z.string().optional(),
    selector: z.string().optional(),
    values: z.array(z.string()).optional(),
    value: z.string().optional(),
    label: z.string().optional(),
    index: z.number().int().nonnegative().optional()
  },
  async (args: { ref?: string; selector?: string; values?: string[]; value?: string; label?: string; index?: number }) => {
    const p = await ensurePage();
    const rootFrame = await getRequiredRbiFrame(p);
    const locator = await resolveLocator(rootFrame, { ref: args.ref, selector: args.selector });
    if (!locator) throw new Error("Provide ref or selector for browser_select_option.");
    const selection = args.values ?? (args.value ? [args.value] : args.label ? { label: args.label } : args.index !== undefined ? { index: args.index } : undefined);
    if (!selection) throw new Error("Provide values, value, label, or index.");
    let selected: string[] = [];
    const result = await runActionWithDialog(
      p,
      async () => {
        selected = await locator.selectOption(selection, { timeout: config.actionTimeoutMs });
      },
      "Selected option."
    );
    if (result !== "Selected option.") return textResult(result);
    return jsonResult({ selected });
  }
);

server.tool(
  "browser_check",
  "Legacy compatibility tool. Prefer set_checked through the independent RBI tools. Do not mix legacy and Web Agent refs. Check a checkbox or radio by ref, selector, role/name, or text.",
  {
    ref: z.string().optional(),
    selector: z.string().optional(),
    role: z.enum(["checkbox", "radio"]).optional(),
    name: z.string().optional(),
    text: z.string().optional()
  },
  async (args: LocatorArgs) => {
    const p = await ensurePage();
    const rootFrame = await getRequiredRbiFrame(p);
    const locator = await resolveLocator(rootFrame, args);
    if (!locator) throw new Error("Provide one of ref, selector, role/name, or text.");
    return textResult(await runActionWithDialog(p, () => locator.check({ timeout: config.actionTimeoutMs }), "Checked."));
  }
);

server.tool(
  "browser_uncheck",
  "Legacy compatibility tool. Prefer set_checked through the independent RBI tools. Do not mix legacy and Web Agent refs. Uncheck a checkbox by ref, selector, role/name, or text.",
  {
    ref: z.string().optional(),
    selector: z.string().optional(),
    role: z.enum(["checkbox"]).optional(),
    name: z.string().optional(),
    text: z.string().optional()
  },
  async (args: LocatorArgs) => {
    const p = await ensurePage();
    const rootFrame = await getRequiredRbiFrame(p);
    const locator = await resolveLocator(rootFrame, args);
    if (!locator) throw new Error("Provide one of ref, selector, role/name, or text.");
    return textResult(await runActionWithDialog(p, () => locator.uncheck({ timeout: config.actionTimeoutMs }), "Unchecked."));
  }
);

server.tool(
  "browser_file_upload",
  "Upload local files to an RBI file input by browser_snapshot ref or selector. Waits for Engine confirmation. Verify any final submission on the destination site separately.",
  {
    ref: z.string().optional(),
    selector: z.string().optional(),
    paths: z.array(z.string()).optional(),
    path: z.string().optional()
  },
  async ({ ref, selector, paths, path }: { ref?: string; selector?: string; paths?: string[]; path?: string }, { signal }) => {
    const files = paths ?? (path ? [path] : undefined);
    if (!files?.length) throw new Error("Provide path or paths.");
    await checkUploadPaths(files);
    const p = await ensurePage();
    const rootFrame = await getRequiredRbiFrame(p);
    const locator = await resolveLocator(rootFrame, { ref, selector });
    if (!locator) throw new Error("Provide ref or selector for a file input.");
    if (pendingDialog) return textResult(dialogOpenedText("Dialog already open.", pendingDialog));
    await uploadFiles(locator, files, config.actionTimeoutMs, signal);
    return textResult(`Uploaded ${files.length} file${files.length === 1 ? "" : "s"}.`);
  }
);

server.tool(
  "browser_paste",
  "Legacy compatibility tool. Prefer paste through the independent RBI tools. Do not mix legacy and Web Agent refs. Paste clipboard-style text and/or files into a target by snapshot ref, selector, or role/name. Supports text/plain, text/html, text/rtf, and local file paths such as images. If no target is provided, the focused editable element is used, then the root document body.",
  {
    ref: z.string().optional(),
    selector: z.string().optional(),
    role: z.enum(["textbox", "searchbox", "combobox"]).optional(),
    name: z.string().optional(),
    text: z.string().optional().describe("Optional text/plain clipboard content."),
    html: z.string().optional().describe("Optional text/html clipboard content."),
    rtf: z.string().optional().describe("Optional text/rtf clipboard content."),
    paths: z.array(z.string()).optional().describe("Optional local file paths to add to clipboardData.files."),
    path: z.string().optional().describe("Single local file path convenience alias.")
  },
  async (args: {
    ref?: string;
    selector?: string;
    role?: "textbox" | "searchbox" | "combobox";
    name?: string;
    text?: string;
    html?: string;
    rtf?: string;
    paths?: string[];
    path?: string;
  }, { signal }) => {
    const paths = uniqueStrings([...(args.paths ?? []), ...(args.path ? [args.path] : [])]);
    if (args.text === undefined && args.html === undefined && args.rtf === undefined && paths.length === 0) {
      throw new Error("Provide at least one of text, html, rtf, path, or paths.");
    }

    if (paths.length) await checkUploadPaths(paths);
    actionLogger.info("browser_paste requested", {
      ref: args.ref ?? null,
      selector: args.selector ?? null,
      role: args.role ?? null,
      name: args.name ?? null,
      textLength: args.text?.length ?? 0,
      htmlLength: args.html?.length ?? 0,
      rtfLength: args.rtf?.length ?? 0,
      fileCount: paths.length
    });

    const p = await ensurePage();
    const rootFrame = await getRequiredRbiFrame(p);
    const locator =
      (await resolveLocator(rootFrame, { ref: args.ref, selector: args.selector, role: args.role, name: args.name })) ??
      (await findFocusedEditableInFrameTree(rootFrame)) ??
      rootFrame.locator("body").first();
    const isFileInput = await locator.evaluate(
      (element) => element.tagName.toLowerCase() === "input" && (element as HTMLInputElement).type.toLowerCase() === "file"
    );

    if (isFileInput && paths.length > 0) {
      if (pendingDialog) return textResult(dialogOpenedText("Dialog already open.", pendingDialog));
      await uploadFiles(locator, paths, config.actionTimeoutMs, signal);
      return jsonResult({
        action: "pasted",
        mode: "file-input",
        fileCount: paths.length,
        types: ["Files"],
        fallbackApplied: false
      });
    }

    let pasteResult: Record<string, unknown> | undefined;
    const action = async () => {
      const files = await loadClipboardFiles(paths);
      pasteResult = await dispatchPaste(locator, {
        text: args.text,
        html: args.html,
        rtf: args.rtf,
        files
      });
    };

    const status = await runActionWithDialog(p, action, "Pasted.", Math.max(config.actionTimeoutMs, paths.length * 5_000));
    if (status !== "Pasted.") return textResult(status);
    return jsonResult({ action: "pasted", ...(pasteResult ?? {}) });
  }
);

server.tool(
  "browser_handle_dialog",
  "Accept or dismiss the current JavaScript dialog.",
  {
    accept: z.boolean().default(true),
    promptText: z.string().optional(),
    timeoutMs: z.number().int().positive().optional()
  },
  async ({ accept, promptText, timeoutMs }: { accept: boolean; promptText?: string; timeoutMs?: number }) => {
    const p = await ensurePage();
    const dialog = await waitForDialog(p, timeoutMs ?? config.actionTimeoutMs);
    const details = { type: dialog.type(), message: dialog.message(), defaultValue: dialog.defaultValue() };
    if (accept) await dialog.accept(promptText);
    else await dialog.dismiss();
    if (pendingDialog === dialog) pendingDialog = undefined;
    lastDialog = details;
    return jsonResult({ action: accept ? "accepted" : "dismissed", dialog: details });
  }
);

server.tool(
  "browser_resize",
  "Resize the browser viewport.",
  {
    width: z.number().int().positive(),
    height: z.number().int().positive()
  },
  async ({ width, height }: { width: number; height: number }) => {
    const p = await ensurePage();
    if (deviceEmulationState.enabled) {
      await applyDeviceEmulation(p, { enabled: true, width, height });
    } else {
      await p.setViewportSize({ width, height });
      deviceEmulationState.width = width;
      deviceEmulationState.height = height;
      deviceEmulationState.screenWidth = width;
      deviceEmulationState.screenHeight = height;
    }
    return textResult(`Resized viewport to ${width}x${height}.`);
  }
);

server.tool(
  "browser_list_devices",
  "List all Playwright device presets available to browser_toggle_device. Returns each preset's viewport, screen, device scale factor, touch/mobile flags, and default browser type. Desktop is included as the restore target.",
  {},
  async () => {
    const availableDevices = Object.entries(devices).map(([name, value]) => {
      const descriptor = value as RuntimeDeviceDescriptor;
      return {
        name,
        viewport: descriptor.viewport,
        screen: descriptor.screen ?? descriptor.viewport,
        deviceScaleFactor: descriptor.deviceScaleFactor,
        isMobile: descriptor.isMobile,
        hasTouch: descriptor.hasTouch,
        defaultBrowserType: descriptor.defaultBrowserType
      };
    });
    return jsonResult({
      count: availableDevices.length + 1,
      devices: [
        {
          name: "Desktop",
          viewport: config.viewport,
          screen: config.viewport,
          deviceScaleFactor: 1,
          isMobile: false,
          hasTouch: false,
          defaultBrowserType: config.browserName
        },
        ...availableDevices
      ]
    });
  }
);

server.tool(
  "browser_toggle_device",
  "Toggle the current browser page between desktop and mobile device emulation without recreating the browser context. Uses Playwright device descriptors and Chromium CDP for dynamic mobile metrics, touch, device scale factor, orientation, and user agent. On Firefox/WebKit only viewport resizing is available. Omit enabled to toggle the current state.",
  {
    enabled: z.boolean().optional().describe("Enable mobile emulation when true, restore desktop mode when false. Omit to toggle."),
    device: z.string().optional().describe("Playwright device name such as Pixel 7, iPhone 13, or iPad Mini. Desktop disables emulation."),
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
    deviceScaleFactor: z.number().positive().optional(),
    hasTouch: z.boolean().optional(),
    userAgent: z.string().min(1).optional(),
    orientation: z.enum(["portrait", "landscape"]).optional(),
    reload: z.boolean().default(false).describe("Reload after applying emulation so subsequent requests use the new user agent.")
  },
  async (args: {
    enabled?: boolean;
    device?: string;
    width?: number;
    height?: number;
    deviceScaleFactor?: number;
    hasTouch?: boolean;
    userAgent?: string;
    orientation?: "portrait" | "landscape";
    reload: boolean;
  }) => {
    const p = await ensurePage();
    const requestedDesktop = args.device?.trim().toLowerCase() === "desktop";
    const enabled = requestedDesktop ? false : args.enabled ?? (args.device ? true : !deviceEmulationState.enabled);
    const result = await applyDeviceEmulation(p, { ...args, enabled });
    if (args.reload) {
      await p.reload({ waitUntil: "domcontentloaded", timeout: config.navigationTimeoutMs });
      await waitForRbiFrameContent(p).catch(() => false);
    }
    return jsonResult({ action: "device-toggled", reloaded: args.reload, ...result });
  }
);

server.tool(
  "browser_screenshot",
  "Legacy outer browser screenshot. Use screenshot for the filtered RBI mirror. Never substitute this tool for a denied capture.",
  { fullPage: z.boolean().default(false) },
  async ({ fullPage }: { fullPage: boolean }) => {
    const p = await ensurePage();
    const data = await p.screenshot({ fullPage });
    return {
      content: [{ type: "image" as const, data: data.toString("base64"), mimeType: "image/png" }]
    };
  }
);

server.tool(
  "browser_take_screenshot",
  "Legacy outer browser screenshot. Use screenshot for the filtered RBI mirror. Never substitute this tool for a denied capture.",
  { fullPage: z.boolean().default(true) },
  async ({ fullPage }: { fullPage: boolean }) => {
    const p = await ensurePage();
    const data = await p.screenshot({ fullPage });
    return {
      content: [{ type: "image" as const, data: data.toString("base64"), mimeType: "image/png" }]
    };
  }
);

server.tool(
  "browser_evaluate",
  "Evaluate JavaScript in iframe#rbi-frame.",
  {
    expression: z.string().min(1),
    arg: z.unknown().optional()
  },
  async ({ expression, arg }: { expression: string; arg?: unknown }) => {
    const rootFrame = await getRequiredRbiFrame(await ensurePage());
    const result = await rootFrame.evaluate(
      ({ source, value }) => {
        const fn = new Function("arg", `return (${source});`);
        const evaluated = fn(value);
        return typeof evaluated === "function" ? evaluated(value) : evaluated;
      },
      { source: expression, value: arg }
    );
    return jsonResult(result);
  }
);

server.tool(
  "browser_run_code",
  "Run an async JavaScript snippet with Playwright page and iframe#rbi-frame helpers.",
  {
    code: z.string().min(1)
  },
  async ({ code }: { code: string }) => {
    const p = await ensurePage();
    const rootFrame = await getRequiredRbiFrame(p);
    const helpers = {
      resolveLocator: (args: LocatorArgs) => resolveLocator(rootFrame, args),
      rootFrame: () => rootFrame
    };
    const fn = new Function("page", "rootFrame", "helpers", `"use strict"; return (async () => {\n${code}\n})();`);
    const result = await fn(p, rootFrame, helpers);
    return jsonResult(result ?? null);
  }
);

server.tool("browser_close", "Close the current Playwright browser session.", {}, async () => {
  browserLogger.info("Closing browser session");
  await deviceCdpSession?.detach().catch(() => undefined);
  await context?.close().catch(() => undefined);
  await browser?.close().catch(() => undefined);
  page = undefined;
  context = undefined;
  browser = undefined;
  lastRefs = new Map();
  pendingDialog = undefined;
  lastDialog = undefined;
  resetDeviceEmulationState();
  browserLogger.info("Browser session closed");
  return textResult("Closed browser session.");
});

// Linux browsers may drop non-ASCII file paths when launched by a stdio
// client with no locale or the ASCII-only C locale. Keep the parent untouched.
function browserEnvironment(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.SA2_LOGIN_URL;
  if (process.platform !== "linux") return env;
  const { LC_ALL, LC_CTYPE, LANG } = env;
  const locale = LC_ALL || LC_CTYPE || LANG;
  if (locale && /utf-?8/i.test(locale)) return env;
  if (LC_ALL) env.LC_ALL = "C.UTF-8";
  else if (LC_CTYPE || LANG) env.LC_CTYPE = "C.UTF-8";
  else env.LANG = "C.UTF-8";
  return env;
}

async function ensurePage(): Promise<Page> {
  if (openingPage) return openingPage;
  openingPage = createOrReusePage();
  try {
    return await openingPage;
  } finally {
    openingPage = undefined;
  }
}

async function createOrReusePage(): Promise<Page> {
  const origin = requireBaseUrl();
  if (!browser) {
    const launcher = config.browserName === "firefox" ? firefox : config.browserName === "webkit" ? webkit : chromium;
    browserLogger.info("Launching browser", { browser: config.browserName, headless: config.headless });
    try {
      browser = await launcher.launch({ headless: config.headless, env: browserEnvironment() });
      browser.on("disconnected", () => browserLogger.warn("Browser disconnected"));
      browserLogger.info("Browser launched", { browser: config.browserName });
    } catch (error) {
      browserLogger.error("Browser launch failed", error);
      throw error;
    }
  }

  if (!context) {
    context = await browser.newContext({
      storageState: await agentLogin?.grantStore?.load(),
      viewport: config.viewport,
      ignoreHTTPSErrors: config.ignoreHttpsErrors
    });
    context.setDefaultTimeout(config.actionTimeoutMs);
    context.setDefaultNavigationTimeout(config.navigationTimeoutMs);
    browserLogger.debug("Browser context created", {
      viewport: config.viewport,
      ignoreHTTPSErrors: config.ignoreHttpsErrors,
      actionTimeoutMs: config.actionTimeoutMs,
      navigationTimeoutMs: config.navigationTimeoutMs
    });
  }

  if (!page || page.isClosed()) {
    await deviceCdpSession?.detach().catch(() => undefined);
    resetDeviceEmulationState();
    page = await context.newPage();
    await watchPageUrlPolicy(page, origin, updatePageUrlTool);
    browserLogger.debug("Browser page created");
  }
  if (dialogPage !== page) {
    dialogPage = page;
    pendingDialog = undefined;
    page.on("dialog", (dialog) => {
      pendingDialog = dialog;
      lastDialog = { type: dialog.type(), message: dialog.message(), defaultValue: dialog.defaultValue() };
      actionLogger.warn("Browser dialog opened", { type: dialog.type(), message: dialog.message() });
    });
    page.on("pageerror", (error) => browserLogger.warn("Page JavaScript error", error));
    page.on("crash", () => browserLogger.error("Page crashed", { url: page?.url() }));
    page.on("close", () => browserLogger.debug("Browser page closed"));
  }
  return page;
}

function buildCloudBrowseUrl(targetUrl: string, surf: string): string {
  const normalized = /^https?:\/\//i.test(targetUrl) ? targetUrl : `https://${targetUrl}`;
  return buildRemoteUrlFromParams({ surf }, normalized);
}

function buildRemoteUrlFromParams(params: Record<string, string | number>, targetUrl: string): string {
  const url = new URL("/", requireBaseUrl());
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  url.searchParams.set("_d", targetUrl);
  return url.toString();
}

async function openRemoteUrl(remoteUrl: string, waitUntil: WaitUntil = "domcontentloaded"): Promise<RemoteOpenResult> {
  const p = await ensurePage();
  const startedAt = Date.now();
  navigationLogger.info("Opening remote URL", { remoteUrl, waitUntil });
  try {
    if (agentLogin?.grantStore && config.autoLoginBeforeNavigate && !agentLogin.hasSession(p.context())) {
      await agentLogin.login(p.context());
    }
    await p.goto(remoteUrl, { waitUntil, timeout: config.navigationTimeoutMs });
    await p.waitForLoadState("domcontentloaded", { timeout: config.navigationTimeoutMs }).catch(() => undefined);

    let recoveredLogin = false;
    let stillOnLogin = await waitForLoginRedirectOrFrame(p);
    if (stillOnLogin && config.autoLoginBeforeNavigate && config.loginUrl) {
      navigationLogger.warn("Login recovery required before navigation");
      await openLoginPage(p, "domcontentloaded");
      await p.goto(remoteUrl, { waitUntil, timeout: config.navigationTimeoutMs });
      await p.waitForLoadState("domcontentloaded", { timeout: config.navigationTimeoutMs }).catch(() => undefined);
      recoveredLogin = true;
      stillOnLogin = await waitForLoginRedirectOrFrame(p);
    }

    const frameLoaded = stillOnLogin ? false : await waitForRbiFrameContent(p);
    navigationLogger.info("Remote URL opened", {
      durationMs: Date.now() - startedAt,
      recoveredLogin,
      stillOnLogin,
      frameLoaded
    });
    return { remoteUrl, recoveredLogin, stillOnLogin, frameLoaded };
  } catch (error) {
    navigationLogger.error("Opening remote URL failed", { remoteUrl, durationMs: Date.now() - startedAt, error });
    throw error;
  }
}

// Multiple tools may be waiting for the same single-use login to finish.
const openingIndex = new WeakMap<Page, Promise<void>>();

async function openAppIndex(p: Page, waitUntil: WaitUntil = "domcontentloaded"): Promise<void> {
  const existing = openingIndex.get(p);
  if (existing) return existing;
  const navigation = p.goto(config.adminOrigin + "/app/index", {
    waitUntil, timeout: config.navigationTimeoutMs
  }).then(() => undefined);
  openingIndex.set(p, navigation);
  try {
    await navigation;
  } finally {
    openingIndex.delete(p);
  }
}

async function ensureAppLoggedIn(): Promise<Page> {
  const p = await ensurePage();
  if (agentLogin && !agentLogin.hasSession(p.context())) {
    await agentLogin.login(p.context());
  } else if (urlMatchesLoginRedirect(p.url())) {
    await openLoginPage(p, "domcontentloaded");
  }

  if (new URL(p.url()).origin !== config.adminOrigin || urlMatchesLoginRedirect(p.url())) {
    await openAppIndex(p);
  }

  if (urlMatchesLoginRedirect(p.url()) && config.loginUrl) {
    await openLoginPage(p, "domcontentloaded");
    await openAppIndex(p);
  }

  return p;
}

async function browserApiGet<T>(path: string): Promise<ApiGetResult<T>> {
  const startedAt = Date.now();
  apiLogger.debug("API request started", { path });
  const p = await ensureAppLoggedIn();
  let result = await fetchInBrowser<T>(p, path);
  let recoveredLogin = false;

  if (result.status === 401 || urlMatchesLoginRedirect(p.url())) {
    apiLogger.warn("API request requires login recovery", { path, status: result.status });
    if (!config.loginUrl) throw new Error(`API ${path} returned ${result.status}; SA2_LOGIN_URL is not configured.`);
    await openLoginPage(p, "domcontentloaded");
    await openAppIndex(p);
    result = await fetchInBrowser<T>(p, path);
    recoveredLogin = true;
  }

  if (result.status < 200 || result.status >= 300) {
    apiLogger.error("API request failed", { path, status: result.status, durationMs: Date.now() - startedAt });
    throw new Error(`API ${path} failed with HTTP ${result.status}: ${limitText(redactLoginSecrets(result.text), 1000)}`);
  }

  apiLogger.debug("API request completed", { path, status: result.status, recoveredLogin, durationMs: Date.now() - startedAt });
  return { data: result.data as T, recoveredLogin };
}

async function fetchInBrowser<T>(p: Page, path: string): Promise<{ status: number; text: string; data: T | null }> {
  return p.evaluate(async (apiPath) => {
    const response = await fetch(apiPath, { credentials: "include" });
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    return { status: response.status, text, data };
  }, path);
}

async function resolveSurfName(requested?: string): Promise<string> {
  const wanted = requested?.trim() || "direct";
  if (wanted === "direct") return "direct";

  try {
    const freebrowse = (await browserApiGet<FreeBrowseResponse>("/api/v1/home/freebrowse")).data;
    const allowed = new Set(["direct", ...(freebrowse.proxies ?? []).map((proxy) => proxy.name).filter(Boolean) as string[]]);
    return allowed.has(wanted) ? wanted : "direct";
  } catch (error) {
    if (error instanceof AgentLoginError) throw error;
    return "direct";
  }
}

async function listAvailableTargets() {
  const freebrowse = await browserApiGet<FreeBrowseResponse>("/api/v1/home/freebrowse");
  const saas = await browserApiGet<SaasCategory[]>("/api/v1/home/saas");
  const workspaces = await browserApiGet<WorkspaceCategory[]>("/api/v1/home/multis");
  const inner = await browserApiGet<InnerSite[]>("/api/v1/home/innerSites");

  const saasSites = flattenSaasSites(saas.data);
  const workspaceAccounts = flattenWorkspaceAccounts(workspaces.data);
  const innerSites = inner.data ?? [];

  const targets: ListedTarget[] = [
    ...saasSites.flatMap((site) =>
      site.id === undefined
        ? []
        : [
            {
              targetId: `saas:${site.id}`,
              type: "saas" as const,
              id: site.id,
              name: site.name ?? site.saasLabel,
              label: [site.categoryName, site.name ?? site.saasLabel ?? site.saas].filter(Boolean).join(" / "),
              url: site.url,
              openArgs: { targetId: `saas:${site.id}` },
              raw: site
            }
          ]
    ),
    ...workspaceAccounts.flatMap((account) =>
      account.id === undefined
        ? []
        : [
            {
              targetId: `workspace:${account.id}`,
              type: "workspace" as const,
              id: account.id,
              name: account.username ?? account.email ?? account.workspaceName,
              label: [account.workspaceName, account.username ?? account.email].filter(Boolean).join(" / "),
              url: account.url,
              openArgs: { targetId: `workspace:${account.id}` },
              raw: account
            }
          ]
    ),
    ...innerSites.flatMap((site) =>
      site.id === undefined
        ? []
        : [
            {
              targetId: `inner:${site.id}`,
              type: "inner" as const,
              id: site.id,
              name: site.name,
              label: site.name ?? `inner:${site.id}`,
              url: site.url,
              openArgs: { targetId: `inner:${site.id}` },
              raw: site
            }
          ]
    )
  ];

  const proxyOptions = [{ id: 0, name: "direct", label: "Direct" }, ...(freebrowse.data.proxies ?? [])];
  return {
    recoveredLogin: {
      freebrowse: freebrowse.recoveredLogin,
      saas: saas.recoveredLogin,
      workspaces: workspaces.recoveredLogin,
      innerSites: inner.recoveredLogin
    },
    nextStep: "Call sa2_open_target with { targetId } for a saved target, or { type: 'cloud', url: 'https://example.com' } for arbitrary browsing.",
    cloudBrowsing: {
      openArgs: { type: "cloud", url: "https://example.com", surf: "direct" },
      proxyOptions
    },
    targets,
    grouped: {
      saasSites,
      workspaceAccounts,
      innerSites
    },
    raw: {
      freebrowse: freebrowse.data,
      saas: saas.data,
      workspaces: workspaces.data,
      innerSites: inner.data
    }
  };
}

async function openSmartTarget(args: {
  targetId?: string;
  type?: "cloud" | TargetType;
  id?: number;
  name?: string;
  target_ref?: string;
  platform?: string;
  url?: string;
  surf?: string;
  waitUntil: WaitUntil;
}) {
  if (args.targetId) return openSavedTargetById(args.targetId, args.waitUntil);

  const savedName = firstNonEmpty(args.name, args.target_ref, args.platform);

  if (args.type === "cloud") {
    if (!args.url) throw new Error("For cloud browsing, provide url. Example: sa2_open_target({ type: 'cloud', url: 'https://example.com' }).");
    const resolvedSurf = await resolveSurfName(args.surf);
    const result = await openRemoteUrl(buildCloudBrowseUrl(args.url, resolvedSurf), args.waitUntil);
    return {
      mode: "cloud",
      requested: { url: args.url, surf: args.surf ?? null },
      resolved: { surf: resolvedSurf },
      ...result,
      nextStep: "Call page_overview to inspect the page, or page_read to read its main content."
    };
  }

  if (args.type === "saas") return openSaasTarget(args.id, savedName, args.waitUntil);
  if (args.type === "workspace") return openWorkspaceTarget(args.id, undefined, savedName, args.waitUntil);
  if (args.type === "inner") return openInnerTarget(args.id, savedName, args.waitUntil);
  if (savedName) return openSavedTargetByName(savedName, args.waitUntil);

  throw new Error(
    "Provide either targetId from sa2_list_available_targets, or { type: 'cloud', url }. Example: sa2_open_target({ targetId: 'workspace:123' })."
  );
}

async function openSavedTargetById(targetId: string, waitUntil: WaitUntil) {
  const [type, idText] = targetId.split(":");
  const id = Number(idText);
  if (!Number.isFinite(id)) throw new Error(`Invalid targetId "${targetId}". Use a value returned by sa2_list_available_targets.`);

  if (type === "saas") return openSaasTarget(id, undefined, waitUntil, targetId);
  if (type === "workspace") return openWorkspaceTarget(id, undefined, undefined, waitUntil, targetId);
  if (type === "inner") return openInnerTarget(id, undefined, waitUntil, targetId);

  throw new Error(`Unknown targetId type "${type}". Use a value returned by sa2_list_available_targets.`);
}

async function openSavedTargetByName(name: string, waitUntil: WaitUntil) {
  const listed = await listAvailableTargets();
  const exact = listed.targets.filter((target) => targetNameValues(target).includes(normalizeTargetName(name)));
  const matches = exact.length
    ? exact
    : listed.targets.filter((target) => targetNameValues(target).some((value) => value.includes(normalizeTargetName(name))));
  if (!matches.length) throw new Error(`No saved target matched name=${name}. Call sa2_list_available_targets to inspect names.`);
  if (matches.length > 1) {
    throw new Error(`Saved target name=${name} is ambiguous. Matching targetIds: ${matches.map((target) => target.targetId).join(", ")}.`);
  }
  return openSavedTargetById(matches[0].targetId, waitUntil);
}

async function openSaasTarget(id: number | undefined, name: string | undefined, waitUntil: WaitUntil, targetId?: string) {
  const sites = flattenSaasSites((await browserApiGet<SaasCategory[]>("/api/v1/home/saas")).data);
  const site = findByIdOrName(sites, id, name, "SaaS site");
  if (!site.saas || !site.url) throw new Error(`Matched SaaS site is missing saas or url: ${JSON.stringify(site)}`);
  const result = await openRemoteUrl(buildRemoteUrlFromParams({ saas: site.saas }, site.url), waitUntil);
  return {
    mode: "saas",
    targetId: targetId ?? `saas:${site.id}`,
    matched: site,
    ...result,
    nextStep: "Call page_overview to inspect the page, or page_read to read its main content."
  };
}

async function openWorkspaceTarget(
  accountId: number | undefined,
  siteId: number | undefined,
  username: string | undefined,
  waitUntil: WaitUntil,
  targetId?: string
) {
  const accounts = flattenWorkspaceAccounts((await browserApiGet<WorkspaceCategory[]>("/api/v1/home/multis")).data);
  const account = findWorkspaceAccount(accounts, accountId, siteId, username);
  if (!account.id || !account.url) throw new Error(`Matched workspace account is missing id or url: ${JSON.stringify(account)}`);
  const result = await openRemoteUrl(buildRemoteUrlFromParams({ multi: account.id }, account.url), waitUntil);
  return {
    mode: "workspace",
    targetId: targetId ?? `workspace:${account.id}`,
    matched: account,
    ...result,
    nextStep: "Call page_overview to inspect the page, or page_read to read its main content."
  };
}

async function openInnerTarget(id: number | undefined, name: string | undefined, waitUntil: WaitUntil, targetId?: string) {
  const sites = (await browserApiGet<InnerSite[]>("/api/v1/home/innerSites")).data;
  const site = findByIdOrName(sites, id, name, "inner site");
  if (!site.id || !site.url) throw new Error(`Matched inner site is missing id or url: ${JSON.stringify(site)}`);
  const result = await openRemoteUrl(buildRemoteUrlFromParams({ internal: site.id }, site.url), waitUntil);
  return {
    mode: "internal",
    targetId: targetId ?? `inner:${site.id}`,
    matched: site,
    ...result,
    nextStep: "Call page_overview to inspect the page, or page_read to read its main content."
  };
}

function flattenSaasSites(categories: SaasCategory[]): Array<SaasSite & { categoryId?: number; categoryName?: string }> {
  return (categories ?? []).flatMap((category) =>
    (category.saasList ?? []).map((site) => ({
      ...site,
      categoryId: category.id,
      categoryName: category.name ?? site.cateName
    }))
  );
}

function flattenWorkspaceAccounts(categories: WorkspaceCategory[]): Array<WorkspaceAccount & { workspaceId?: number; workspaceName?: string; workspaceUrl?: string }> {
  const sites = categories.flatMap(category => {
    if (!Array.isArray(category.workspaceList)) {
      throw new Error("Invalid /api/v1/home/multis response: expected workspaceList for each category.");
    }
    return category.workspaceList;
  });
  return sites.flatMap((site) =>
    (site.accounts ?? []).map((account) => ({
      ...account,
      siteId: account.siteId ?? site.id,
      workspaceId: site.id,
      workspaceName: site.name,
      workspaceUrl: site.url ?? site.origin
    }))
  );
}

function findByIdOrName<T extends { id?: number; name?: string }>(items: T[], id: number | undefined, name: string | undefined, label: string): T {
  if (id === undefined && !name) throw new Error(`Provide id or name to select a ${label}.`);
  if (id !== undefined) {
    const found = items.find((item) => item.id === id);
    if (!found) throw new Error(`No ${label} matched id=${id}.`);
    return found;
  }

  const wanted = normalizeTargetName(name);
  const exact = items.filter((item) => targetNameValues(item).includes(wanted));
  const matches = exact.length ? exact : items.filter((item) => targetNameValues(item).some((value) => value.includes(wanted)));
  if (!matches.length) throw new Error(`No ${label} matched name=${name}.`);
  if (matches.length > 1) throw new Error(`${label} name=${name} is ambiguous; use id instead.`);
  return matches[0];
}

function firstNonEmpty(...values: Array<string | undefined>): string | undefined {
  return values.map((value) => value?.trim()).find((value): value is string => Boolean(value));
}

function normalizeTargetName(value: unknown): string {
  return String(value ?? "").trim().toLocaleLowerCase();
}

function targetNameValues(value: unknown): string[] {
  if (!value || typeof value !== "object") return [];
  const item = value as Record<string, unknown>;
  return [...new Set([item.name, item.label, item.saas, item.saasLabel, item.username, item.email]
    .map(normalizeTargetName)
    .filter(Boolean))];
}

function findWorkspaceAccount(
  accounts: Array<WorkspaceAccount & { workspaceId?: number; workspaceName?: string; workspaceUrl?: string }>,
  accountId?: number,
  siteId?: number,
  username?: string
) {
  if (accountId !== undefined) {
    const account = accounts.find((item) => item.id === accountId);
    if (!account) throw new Error(`No workspace account matched accountId=${accountId}.`);
    return account;
  }

  if (siteId === undefined || !username) throw new Error("Provide accountId, or provide both siteId and username.");
  const account = accounts.find((item) => item.siteId === siteId && item.username === username);
  if (!account) throw new Error(`No workspace account matched siteId=${siteId}, username=${username}.`);
  return account;
}

async function getOptionalRbiFrame(p: Page): Promise<Frame | undefined> {
  const iframe = p.locator(config.rbiFrameSelector).first();
  await iframe.waitFor({ state: "attached", timeout: config.rbiFrameWaitMs }).catch(() => undefined);
  const count = await iframe.count().catch(() => 0);
  if (count === 0) return undefined;

  const handle = await iframe.elementHandle({ timeout: config.actionTimeoutMs }).catch(() => null);
  const frame = await handle?.contentFrame();
  if (!frame) return undefined;

  await frame.locator("body").waitFor({ state: "attached", timeout: config.actionTimeoutMs }).catch(() => undefined);
  return frame;
}

async function getRequiredRbiFrame(p: Page): Promise<Frame> {
  const frame = await getOptionalRbiFrame(p);
  if (!frame) throw new Error(`Unable to find or enter ${config.rbiFrameSelector}. Open a remote browser target first.`);
  return frame;
}

async function waitForRbiFrameContent(p: Page): Promise<boolean> {
  const deadline = Date.now() + config.rbiFrameContentWaitMs;
  const iframe = p.locator(config.rbiFrameSelector).first();

  while (Date.now() < deadline) {
    const count = await iframe.count().catch(() => 0);
    if (count > 0) {
      const pageLoad = await iframe.getAttribute("page-load").catch(() => null);
      if (pageLoad === "true") return true;
    }
    await p.waitForTimeout(300);
  }

  navigationLogger.warn("Timed out waiting for RBI frame content", {
    selector: config.rbiFrameSelector,
    timeoutMs: config.rbiFrameContentWaitMs
  });
  return false;
}

async function isOnLoginRedirect(p: Page): Promise<boolean> {
  if (!config.loginRedirectPath) return false;
  if (urlMatchesLoginRedirect(p.url())) return true;

  const targetFrame = await getOptionalRbiFrame(p);
  return targetFrame ? urlMatchesLoginRedirect(targetFrame.url()) : false;
}

async function waitForLoginRedirectOrFrame(p: Page): Promise<boolean> {
  const deadline = Date.now() + config.loginRedirectWaitMs;
  while (Date.now() < deadline) {
    if (await isOnLoginRedirect(p)) return true;
    await p.waitForTimeout(250);
  }
  return isOnLoginRedirect(p);
}

function urlMatchesLoginRedirect(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.pathname === config.loginRedirectPath || parsed.pathname.endsWith(config.loginRedirectPath);
  } catch {
    return url.includes(config.loginRedirectPath);
  }
}

async function openLoginPage(p: Page, waitUntil: "load" | "domcontentloaded" | "networkidle"): Promise<void> {
  if (!config.loginUrl) throw new AgentLoginError("missing");
  if (agentLogin) return agentLogin.login(p.context());
  if (!URL.canParse(config.loginUrl) || new URL(config.loginUrl).pathname === "/agent/login") {
    throw new AgentLoginError("invalid");
  }
  navigationLogger.info("Opening login page", { waitUntil });
  try {
    await p.goto(config.loginUrl, { waitUntil, timeout: config.navigationTimeoutMs });
    if (config.loginSettleMs > 0) await p.waitForTimeout(config.loginSettleMs);
  } catch {
    throw new AgentLoginError("unconfirmed");
  }
}

async function collectSnapshot(rootFrame: Frame, filter?: string): Promise<SnapshotPayload> {
  const startedAt = Date.now();
  const title = await rootFrame.title().catch(() => "");
  const url = rootFrame.url();
  snapshotLogger.debug("Collecting snapshot", { title, url, filter: filter ?? null });
  const items = await rootFrame.evaluate((snapshotFilter) => {
    type BrowserSnapshotRef = {
      ref: string;
      kind: ElementRef["kind"];
      selector: string;
      framePath: string[];
      text?: string;
      href?: string | null;
      label?: string;
      value?: string;
      placeholder?: string | null;
      inputType?: string | null;
      role?: string | null;
    };

    type BrowserSnapshotItem = {
      text: string;
      ref?: BrowserSnapshotRef;
      framePath: string[];
    };

    const items: BrowserSnapshotItem[] = [];
    let refIndex = 1;
    let textIndex = 1;
    const textIds = new WeakMap<Node, string>();
    const filterRootsByDocument = new WeakMap<Document, Element[]>();
    const skippedTags = new Set(["script", "style", "template", "noscript", "svg"]);

    function cssEscape(value: string): string {
      if ("CSS" in window && typeof CSS.escape === "function") return CSS.escape(value);
      return value.replace(/["\\]/g, "\\$&");
    }

    function stringifyValue(value: unknown): string {
      if (value === null || value === undefined) return "";
      if (typeof value === "string") return value;
      if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
      try {
        return JSON.stringify(value) ?? "";
      } catch {
        return String(value);
      }
    }

    function compact(value: unknown, max = 120): string {
      const text = stringifyValue(value).replace(/\s+/g, " ").trim();
      return text.length > max ? `${text.slice(0, max - 1)}...` : text;
    }

    function directText(element: Element): string {
      const chunks: string[] = [];
      for (const child of Array.from(element.childNodes)) {
        if (child.nodeType === Node.TEXT_NODE) chunks.push(child.textContent ?? "");
      }
      return compact(chunks.join(" "));
    }

    function quote(value: unknown, max = 160): string {
      return `"${compact(value, max).replace(/["\\]/g, "\\$&")}"`;
    }

    function attr(name: string, value: unknown, max = 160): string {
      const text = compact(value, max);
      return text ? ` ${name}=${quote(text, max)}` : "";
    }

    function tokenAttr(name: string, value: unknown, max = 80): string {
      const text = compact(value, max);
      return text ? ` ${name}=${quote(text, max)}` : "";
    }

    function boolAttr(name: string, value: boolean): string {
      return ` ${name}=${value ? "true" : "false"}`;
    }

    function trueAttr(name: string, value: boolean): string {
      return value ? ` ${name}=true` : "";
    }

    function unique(values: string[]): string[] {
      return [...new Set(values.filter(Boolean))];
    }

    function joinUnique(values: Array<string | null | undefined>, max = 240): string {
      return compact(unique(values.map((value) => compact(value))).join(" "), max);
    }

    function nextTextId(): string {
      return `t${textIndex++}`;
    }

    function textIdFor(node: Node): string {
      const existing = textIds.get(node);
      if (existing) return existing;
      const id = nextTextId();
      textIds.set(node, id);
      return id;
    }

    function contextAttr(ids: Array<string | null | undefined>): string {
      const refs = unique(ids.map((id) => compact(id, 40)));
      return refs.length ? ` context=[${refs.join(",")}]` : "";
    }

    function filterRootsFor(document: Document): Element[] {
      if (!snapshotFilter) return document.body ? [document.body] : [];
      const cached = filterRootsByDocument.get(document);
      if (cached) return cached;

      let matches: Element[];
      try {
        matches = Array.from(document.querySelectorAll(snapshotFilter));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`Invalid browser_snapshot filter CSS selector "${snapshotFilter}": ${message}`);
      }

      const matched = new Set(matches);
      const roots = matches.filter((element) => {
        let parent = element.parentElement;
        while (parent) {
          if (matched.has(parent)) return false;
          parent = parent.parentElement;
        }
        return true;
      });
      filterRootsByDocument.set(document, roots);
      return roots;
    }

    function isIncludedByFilter(node: Node): boolean {
      if (!snapshotFilter) return true;
      const document = node.ownerDocument;
      if (!document) return false;
      return filterRootsFor(document).some((root) => root === node || root.contains(node));
    }

    function elementSelector(target: Element): string {
      const htmlTarget = target as HTMLElement;
      if (htmlTarget.id) return `#${cssEscape(htmlTarget.id)}`;

      const testId = htmlTarget.getAttribute("data-testid") || htmlTarget.getAttribute("data-test");
      if (testId) return `[data-testid="${cssEscape(testId)}"], [data-test="${cssEscape(testId)}"]`;

      const parts: string[] = [];
      let current: Element | null = target;
      while (current && current.nodeType === Node.ELEMENT_NODE && parts.length < 7) {
        const tag = current.tagName.toLowerCase();
        const parent: Element | null = current.parentElement;
        if (!parent) {
          parts.unshift(tag);
          break;
        }

        const sameTagSiblings = Array.from(parent.children).filter((child) => child.tagName === current?.tagName);
        const nth = sameTagSiblings.indexOf(current) + 1;
        parts.unshift(sameTagSiblings.length > 1 ? `${tag}:nth-of-type(${nth})` : tag);
        current = parent;
      }

      return parts.join(" > ");
    }

    function textFromIds(target: Element, attribute: string): string {
      const ids = compact(target.getAttribute(attribute), 240).split(/\s+/).filter(Boolean);
      if (!ids.length) return "";
      return compact(
        ids
          .map((id) => target.ownerDocument.getElementById(id)?.textContent)
          .filter(Boolean)
          .join(" "),
        240
      );
    }

    function explicitLabelFor(target: Element): string {
      const id = (target as HTMLElement).id;
      if (id) {
        const label = target.ownerDocument.querySelector(`label[for="${cssEscape(id)}"]`)?.textContent;
        if (compact(label)) return compact(label);
      }

      const parentLabel = target.closest("label")?.textContent;
      if (compact(parentLabel)) return compact(parentLabel);

      return "";
    }

    function ariaFor(target: Element): string {
      return compact(target.getAttribute("aria-label") || textFromIds(target, "aria-labelledby"), 200);
    }

    function labelFor(target: Element): string {
      return compact(explicitLabelFor(target) || ariaFor(target) || target.getAttribute("placeholder") || target.getAttribute("name"));
    }

    function isHidden(target: Element): boolean {
      const htmlTarget = target as HTMLElement;
      const style = target.ownerDocument.defaultView?.getComputedStyle(target);
      const rect = htmlTarget.getBoundingClientRect();
      return Boolean(
        htmlTarget.hidden ||
          target.getAttribute("aria-hidden") === "true" ||
          style?.display === "none" ||
          style?.visibility === "hidden" ||
          rect.width === 0 ||
          rect.height === 0
      );
    }

    function elementKind(element: Element): ElementRef["kind"] | undefined {
      const tag = element.tagName.toLowerCase();
      const role = element.getAttribute("role");
      const input = element as HTMLInputElement;
      const type = (input.getAttribute("type") || "text").toLowerCase();

      if (tag === "a" && compact((element as HTMLAnchorElement).href)) return "link";
      if (tag === "img") return "image";
      if (tag === "video") return "video";
      if (tag === "audio") return "audio";
      if (tag === "source") return "source";
      if (tag === "button" || role === "button" || (tag === "input" && ["button", "submit", "reset"].includes(type))) return "button";
      if (tag === "textarea") return "textarea";
      if (tag === "select") return "select";
      if (tag === "input" && type === "checkbox") return "checkbox";
      if (tag === "input" && type === "radio") return "radio";
      if (tag === "input" && type === "file") return "file";
      if (tag === "input" && type !== "hidden") return "input";
      if ((element as HTMLElement).isContentEditable) return "editable";
      if (role && ["tab", "menuitem", "option", "combobox", "textbox"].includes(role)) return "generic";
      return undefined;
    }

    function nodeLabel(element: Element, kind: ElementRef["kind"] | undefined): string {
      const input = element as HTMLInputElement;
      const label = labelFor(element);
      const valueFallback = kind === "checkbox" || kind === "radio" || kind === "file" ? "" : compact(input.value);
      return (
        label ||
        compact(element.getAttribute("title")) ||
        compact(element.getAttribute("alt")) ||
        valueFallback ||
        directText(element)
      );
    }

    function elementText(element: Element): string {
      if (element instanceof HTMLInputElement) return compact(element.value, 160);
      return compact(directText(element) || element.textContent, 200);
    }

    function firstHeadingRefs(container: Element, target: Element): string[] {
      const headings = Array.from(container.querySelectorAll("h1, h2, h3, h4, h5, h6, legend, [role='heading']"));
      for (const heading of headings) {
        if (heading === target || target.contains(heading) || !isIncludedByFilter(heading)) continue;
        const ref = headingRefFor(heading);
        if (ref) return [ref];
      }
      return [];
    }

    function nearestPreviousHeadingRefs(target: Element): string[] {
      let current: Element | null = target;
      while (current?.parentElement) {
        let sibling = current.previousElementSibling;
        while (sibling) {
          const candidates = Array.from(sibling.querySelectorAll("h1, h2, h3, h4, h5, h6, legend, [role='heading']"));
          if (/^(h[1-6]|legend)$/i.test(sibling.tagName) || sibling.getAttribute("role") === "heading") candidates.unshift(sibling);
          for (let index = candidates.length - 1; index >= 0; index -= 1) {
            const text = compact(candidates[index]?.textContent, 120);
            const ref = candidates[index] && isIncludedByFilter(candidates[index]) ? headingRefFor(candidates[index]) : "";
            if (text && ref) return [ref];
          }
          sibling = sibling.previousElementSibling;
        }
        current = current.parentElement;
      }
      return [];
    }

    function textRefsWithin(element: Element, limit = 3): string[] {
      const refs: string[] = [];
      const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node && refs.length < limit) {
        if (isIncludedByFilter(node) && !shouldSkipTextNode(node) && compact(node.textContent, 120)) refs.push(textIdFor(node));
        node = walker.nextNode();
      }
      return unique(refs);
    }

    function headingRefFor(element: Element): string {
      if (!compact(element.textContent, 120)) return "";
      if (element.tagName.toLowerCase() === "legend") return textRefsWithin(element, 1)[0] ?? "";
      return textIdFor(element);
    }

    function nearbyTextRefs(target: Element): string[] {
      const refs: string[] = [];
      for (const sibling of [target.previousElementSibling, target.nextElementSibling]) {
        if (!sibling) continue;
        const kind = elementKind(sibling);
        if (kind) continue;
        refs.push(...textRefsWithin(sibling, 2));
      }
      return unique(refs);
    }

    function contextFor(target: Element): string[] {
      const fieldset = target.closest("fieldset");
      const form = target.closest("form");
      const region = target.closest("section, article, main, aside, header, footer, dialog, [role='region'], [role='dialog'], [role='group'], [aria-label], [aria-labelledby]");
      const legend = fieldset?.querySelector("legend");
      return unique([
        ...(legend ? textRefsWithin(legend, 1) : []),
        ...(form ? firstHeadingRefs(form, target) : []),
        ...(region ? firstHeadingRefs(region, target) : []),
        ...nearestPreviousHeadingRefs(target),
        ...nearbyTextRefs(target)
      ]);
    }

    function commonAttrs(element: Element, label: string, hidden: boolean): string {
      const html = element as HTMLElement;
      const input = element as HTMLInputElement;
      return [
        attr("name", label),
        attr("text", elementText(element)),
        attr("label", explicitLabelFor(element)),
        attr("title", element.getAttribute("title")),
        attr("aria", ariaFor(element)),
        contextAttr(contextFor(element)),
        tokenAttr("role", element.getAttribute("role")),
        trueAttr("disabled", "disabled" in input && input.disabled),
        trueAttr("hidden", hidden),
        trueAttr("required", "required" in input && input.required),
        trueAttr("readonly", "readOnly" in input && input.readOnly),
        trueAttr("expanded", element.getAttribute("aria-expanded") === "true"),
        trueAttr("pressed", element.getAttribute("aria-pressed") === "true"),
        trueAttr("invalid", element.getAttribute("aria-invalid") === "true"),
        trueAttr("contenteditable", html.isContentEditable)
      ].join("");
    }

    function sourceInfo(source: Element): string {
      return joinUnique(
        [
          source.getAttribute("type") ? `type=${compact(source.getAttribute("type"), 80)}` : "",
          source.getAttribute("media") ? `media=${compact(source.getAttribute("media"), 120)}` : "",
          source.getAttribute("sizes") ? `sizes=${compact(source.getAttribute("sizes"), 120)}` : "",
          source.getAttribute("src") || source.getAttribute("srcset") || (source as HTMLSourceElement).src ? "hasSource=true" : ""
        ],
        200
      );
    }

    function mediaSources(element: Element): string {
      const values = unique(
        Array.from(element.querySelectorAll(":scope > source"))
          .map((source) => sourceInfo(source))
          .filter(Boolean)
      );
      return values.length ? ` sources=${JSON.stringify(values)}` : "";
    }

    function sourceCount(element: Element): string {
      const count = element.querySelectorAll(":scope > source[src], :scope > source[srcset]").length;
      return count > 0 ? ` sourceCount=${count}` : "";
    }

    function hasMediaSource(element: Element, media?: HTMLMediaElement): boolean {
      return Boolean(mediaSrc(media ?? (element as HTMLMediaElement)) || element.querySelector(":scope > source[src], :scope > source[srcset]"));
    }

    function mediaSrc(element: HTMLMediaElement): string {
      return compact(element.currentSrc || element.src, 240);
    }

    function pushRef(kind: ElementRef["kind"], element: Element, framePath: string[], label: string): BrowserSnapshotRef {
      const input = element as HTMLInputElement;
      const anchor = element as HTMLAnchorElement;
      const ref: BrowserSnapshotRef = {
        ref: `e${refIndex++}`,
        kind,
        selector: elementSelector(element),
        framePath,
        text: label,
        href: kind === "link" ? compact(anchor.href, 240) : null,
        label,
        value: "value" in input ? compact(input.value, 240) : "",
        placeholder: compact(input.getAttribute?.("placeholder"), 160),
        inputType: compact(input.getAttribute?.("type"), 80),
        role: compact(element.getAttribute("role"), 80)
      };
      return ref;
    }

    function pushSemantic(line: string, framePath: string[], ref?: BrowserSnapshotRef): void {
      items.push({ text: line, framePath, ref });
    }

    function shouldSkipTextNode(node: Node): boolean {
      const parent = node.parentElement;
      if (!parent) return true;
      const skippedAncestor = parent.closest("script, style, template, noscript, svg, button, a, h1, h2, h3, h4, h5, h6, textarea, select, option, video, audio, source, picture");
      if (skippedAncestor) return true;
      const labelAncestor = parent.closest("label");
      if (labelAncestor?.querySelector("input, textarea, select, [contenteditable='true']")) return true;
      if (labelAncestor instanceof HTMLLabelElement && labelAncestor.htmlFor) {
        const control = parent.ownerDocument.getElementById(labelAncestor.htmlFor);
        if (control?.matches("input, textarea, select, [contenteditable='true']")) return true;
      }
      const editableAncestor = parent.closest("[contenteditable='true']");
      if (editableAncestor) return true;
      const roleAncestor = parent.closest("[role='button'], [role='link'], [role='tab'], [role='menuitem'], [role='option'], [role='combobox'], [role='textbox']");
      if (roleAncestor) return true;
      return false;
    }

    function textLineForNode(node: Node, text: string): string {
      const parent = node.parentElement;
      const semanticAncestor = parent?.closest("li, blockquote, td, th, caption, figcaption, summary, pre, code, p");
      const tag = semanticAncestor?.tagName.toLowerCase();

      if (tag === "p") return `PARAGRAPH id=${textIdFor(node)} ${quote(text, 240)}`;
      if (tag === "li") return `LIST_ITEM id=${textIdFor(node)} ${quote(text, 240)}`;
      if (tag === "blockquote") return `QUOTE id=${textIdFor(node)} ${quote(text, 240)}`;
      if (tag === "td" || tag === "th") return `TABLE_CELL id=${textIdFor(node)} ${quote(text, 240)}`;
      if (tag === "caption" || tag === "figcaption") return `CAPTION id=${textIdFor(node)} ${quote(text, 240)}`;
      if (tag === "summary") return `SUMMARY id=${textIdFor(node)} ${quote(text, 240)}`;
      if (tag === "pre" || tag === "code") return `CODE id=${textIdFor(node)} ${quote(text, 240)}`;
      return `TEXT id=${textIdFor(node)} ${quote(text, 240)}`;
    }

    function pushElement(element: Element, framePath: string[]): void {
      const tag = element.tagName.toLowerCase();
      if (skippedTags.has(tag)) return;

      const kind = elementKind(element);
      const hidden = isHidden(element);
      const label = nodeLabel(element, kind);
      const input = element as HTMLInputElement;
      const anchor = element as HTMLAnchorElement;
      const media = element as HTMLMediaElement;
      const image = element as HTMLImageElement;

      if (/^h[1-6]$/.test(tag)) {
        const text = compact(element.textContent, 200);
        if (text) pushSemantic(`HEADING id=${textIdFor(element)} level=${tag.slice(1)} text=${quote(text, 200)}`, framePath);
        return;
      }

      if (kind === "image") {
        const src = compact(image.currentSrc || image.src, 240);
        if (!src && !label && hidden) return;
        const ref = pushRef(kind, element, framePath, label);
        pushSemantic(`IMAGE ref=${ref.ref}${attr("alt", image.alt || label)}${attr("title", element.getAttribute("title"))}${contextAttr(contextFor(element))}${trueAttr("hasSource", Boolean(src))}${trueAttr("hidden", hidden)}`, framePath, ref);
        return;
      }

      if (kind === "video") {
        const ref = pushRef(kind, element, framePath, label);
        pushSemantic(
          `VIDEO ref=${ref.ref}${attr("label", label)}${contextAttr(contextFor(element))}${trueAttr("hasSource", hasMediaSource(element, media))}${trueAttr("hasPoster", Boolean((element as HTMLVideoElement).poster))}${boolAttr("controls", media.controls)}${boolAttr("muted", media.muted)}${boolAttr("autoplay", media.autoplay)}${attr("width", (element as HTMLVideoElement).videoWidth || element.getAttribute("width"))}${attr("height", (element as HTMLVideoElement).videoHeight || element.getAttribute("height"))}${sourceCount(element)}${mediaSources(element)}${trueAttr("hidden", hidden)}`,
          framePath,
          ref
        );
        return;
      }

      if (kind === "audio") {
        const ref = pushRef(kind, element, framePath, label);
        pushSemantic(
          `AUDIO ref=${ref.ref}${attr("label", label)}${contextAttr(contextFor(element))}${trueAttr("hasSource", hasMediaSource(element, media))}${boolAttr("controls", media.controls)}${boolAttr("muted", media.muted)}${boolAttr("autoplay", media.autoplay)}${sourceCount(element)}${mediaSources(element)}${trueAttr("hidden", hidden)}`,
          framePath,
          ref
        );
        return;
      }

      if (kind === "source") {
        const parentTag = element.parentElement?.tagName.toLowerCase();
        if (parentTag === "video" || parentTag === "audio") return;
        const src = compact((element as HTMLSourceElement).src || element.getAttribute("src") || element.getAttribute("srcset"), 240);
        if (!src) return;
        const ref = pushRef(kind, element, framePath, label);
        pushSemantic(`SOURCE ref=${ref.ref} hasSource=true${attr("type", element.getAttribute("type"))}${attr("media", element.getAttribute("media"))}${attr("sizes", element.getAttribute("sizes"))}${contextAttr(contextFor(element))}`, framePath, ref);
        return;
      }

      if (kind === "link") {
        const ref = pushRef(kind, element, framePath, label);
        pushSemantic(`LINK ref=${ref.ref}${commonAttrs(element, label, hidden)}${trueAttr("hasUrl", Boolean(anchor.href))}`, framePath, ref);
        return;
      }

      if (kind === "button") {
        const ref = pushRef(kind, element, framePath, label);
        pushSemantic(`BUTTON ref=${ref.ref}${commonAttrs(element, label, hidden)}`, framePath, ref);
        return;
      }

      if (kind === "select") {
        const select = element as HTMLSelectElement;
        const ref = pushRef(kind, element, framePath, label);
        const selected = Array.from(select.selectedOptions).map((option) => compact(option.textContent || option.label || option.value, 80));
        const options = Array.from(select.options)
          .slice(0, 8)
          .map((option) => compact(option.textContent || option.label || option.value, 60))
          .filter(Boolean);
        pushSemantic(`SELECT ref=${ref.ref}${commonAttrs(element, label, hidden)}${attr("value", select.value)}${attr("selected", selected.join(", "), 160)}${options.length ? ` options=${JSON.stringify(unique(options))}` : ""}${trueAttr("multiple", select.multiple)}`, framePath, ref);
        return;
      }

      if (kind === "checkbox" || kind === "radio") {
        const ref = pushRef(kind, element, framePath, label);
        pushSemantic(`${kind === "checkbox" ? "CHECKBOX" : "RADIO"} ref=${ref.ref}${commonAttrs(element, label, hidden)}${attr("value", input.value)}${boolAttr("checked", input.checked)}`, framePath, ref);
        return;
      }

      if (kind === "file") {
        const ref = pushRef(kind, element, framePath, label);
        pushSemantic(`FILE ref=${ref.ref}${commonAttrs(element, label, hidden)}${trueAttr("multiple", input.multiple)}${attr("accept", input.accept)}`, framePath, ref);
        return;
      }

      if (kind === "input" || kind === "textarea" || kind === "editable") {
        const ref = pushRef(kind, element, framePath, label);
        const type = kind === "textarea" ? "textarea" : kind === "editable" ? "contenteditable" : compact(input.getAttribute("type") || "text");
        pushSemantic(`INPUT ref=${ref.ref} type=${quote(type, 80)}${commonAttrs(element, label, hidden)}${attr("value", "value" in input ? input.value : element.textContent, 160)}${attr("placeholder", input.getAttribute?.("placeholder"))}${attr("autocomplete", input.getAttribute?.("autocomplete"))}${attr("maxlength", input.getAttribute?.("maxlength"))}`, framePath, ref);
        return;
      }

      if (kind === "generic") {
        const ref = pushRef(kind, element, framePath, label);
        pushSemantic(`ACTION ref=${ref.ref}${commonAttrs(element, label, hidden)}`, framePath, ref);
        return;
      }

      return;
    }

    function walk(node: Node, framePath: string[]): void {
      if (node.nodeType === Node.TEXT_NODE) {
        if (shouldSkipTextNode(node)) return;
        const text = compact(node.textContent, 240);
        if (text) pushSemantic(textLineForNode(node, text), framePath);
        return;
      }

      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const element = node as Element;
      const tag = element.tagName.toLowerCase();
      if (skippedTags.has(tag)) return;

      if (tag === "iframe") {
        const selector = elementSelector(element);
        const label = labelFor(element) || compact(element.getAttribute("title")) || selector;
        const childPath = [...framePath, selector];
        pushSemantic(`FRAME name=${quote(label)} path=${quote(childPath.join(" > "), 240)}`, childPath);
        const iframe = element as HTMLIFrameElement;
        try {
          const childDocument = iframe.contentDocument;
          if (childDocument?.body) {
            walkDocument(childDocument, childPath);
          } else {
            pushSemantic(`TEXT id=${nextTextId()} "iframe body unavailable"`, childPath);
          }
        } catch {
          pushSemantic(`TEXT id=${nextTextId()} "iframe inaccessible"`, childPath);
        }
        return;
      }

      pushElement(element, framePath);
      for (const child of Array.from(element.childNodes)) walk(child, framePath);
    }

    function walkDocument(document: Document, framePath: string[]): void {
      const body = document.body;
      if (!body) return;

      if (!snapshotFilter) {
        for (const child of Array.from(body.childNodes)) walk(child, framePath);
        return;
      }

      const roots = filterRootsFor(document);
      for (const root of roots) walk(root, framePath);

      const traversedFrames = new Set(
        Array.from(document.querySelectorAll("iframe")).filter((iframe) => roots.some((root) => root === iframe || root.contains(iframe)))
      );
      for (const iframe of Array.from(document.querySelectorAll("iframe"))) {
        if (!traversedFrames.has(iframe)) walk(iframe, framePath);
      }
    }

    items.push({ text: `FRAME name="root"`, framePath: [] });
    walkDocument(document, []);
    return items;
  }, filter ?? null);

  const refs = new Map<string, ElementRef>();
  const rawLines = [
    `PAGE title=${quoteForSnapshot(title)}`,
    ...(filter ? [`FILTER selector=${quoteForSnapshot(filter)}`] : []),
    ...items.map((item) => item.text)
  ];
  const lines = limitSnapshotLines(rawLines);
  for (const item of items as SnapshotItem[]) {
    if (item.ref) refs.set(item.ref.ref, item.ref);
  }
  lastRefs = refs;
  snapshotLogger.info("Snapshot collected", {
    title,
    url,
    filter: filter ?? null,
    lines: lines.length,
    refs: refs.size,
    durationMs: Date.now() - startedAt
  });
  return { url, title, lines, refs: [...refs.values()] };
}

function limitSnapshotLines(lines: string[]): string[] {
  const maxLineLength = 1_000;
  const maxTotalLength = 120_000;
  const output: string[] = [];
  let totalLength = 0;

  for (const line of lines) {
    const safeLine = line.length > maxLineLength ? `${line.slice(0, maxLineLength - 16)}... [truncated]` : line;
    if (totalLength + safeLine.length + 1 > maxTotalLength) {
      output.push(`TRUNCATED reason="Snapshot exceeded ${maxTotalLength} characters" lines=${output.length}`);
      break;
    }

    output.push(safeLine);
    totalLength += safeLine.length + 1;
  }

  return output;
}

function quoteForSnapshot(value: unknown, max = 240): string {
  const text = limitText(String(value ?? "").replace(/\s+/g, " ").trim(), max).replace(/["\\]/g, "\\$&");
  return `"${text}"`;
}

async function resolveLocator(rootFrame: Frame, args: LocatorArgs): Promise<Locator | undefined> {
  if (args.ref) {
    const textRef = snapshotTextRefSelector(args.ref);
    if (textRef) {
      throw new Error(
        `Invalid ref: ${args.ref}. ${textRef} is a browser_snapshot text-line id, not an actionable element ref. Use element refs like ref=eN for actions, or read the matching TEXT id=${textRef} line in the snapshot for context.`
      );
    }
    const ref = lastRefs.get(args.ref);
    if (!ref) throw new Error(`Unknown ref "${args.ref}". Call browser_snapshot first.`);
    const frame = await getFrameByPath(rootFrame, ref.framePath);
    return frame.locator(ref.selector).first();
  }

  return findLocatorInFrameTree(rootFrame, args);
}

async function findLocatorInFrameTree(rootFrame: Frame, args: LocatorArgs): Promise<Locator | undefined> {
  const locator = locatorInFrame(rootFrame, args);
  if (locator && (await locator.count().catch(() => 0)) > 0) return locator.first();

  for (const child of rootFrame.childFrames()) {
    const found = await findLocatorInFrameTree(child, args);
    if (found) return found;
  }

  return undefined;
}

function locatorInFrame(frame: Frame, args: LocatorArgs): Locator | undefined {
  if (args.selector) {
    const textRef = snapshotTextRefSelector(args.selector);
    if (textRef) {
      throw new Error(
        `Invalid selector: ${args.selector}. ${textRef} is a browser_snapshot text-line id, not a DOM selector. Read the matching TEXT id=${textRef} line in the snapshot, or use an actionable ref=eN for browser actions.`
      );
    }
    return frame.locator(args.selector);
  }
  if (args.role) return frame.getByRole(args.role as Parameters<Page["getByRole"]>[0], args.name ? { name: args.name } : undefined);
  if (args.text) return frame.getByText(args.text);
  return undefined;
}

function snapshotTextRefSelector(value: unknown): string | undefined {
  const text = String(value ?? "").trim();
  const patterns = [
    /^text\s*\[\s*id\s*=\s*["']?(t\d+)["']?\s*\]$/i,
    /^\[\s*id\s*=\s*["']?(t\d+)["']?\s*\]$/i,
    /^#(t\d+)$/i,
    /^(t\d+)$/i
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]) return match[1].toLowerCase();
  }
  return undefined;
}

async function getFrameByPath(rootFrame: Frame, framePath: string[]): Promise<Frame> {
  let current = rootFrame;
  for (const selector of framePath) {
    const handle = await current.locator(selector).first().elementHandle({ timeout: config.actionTimeoutMs });
    const child = await handle?.contentFrame();
    if (!child) throw new Error(`Unable to enter child iframe at selector "${selector}". Refresh browser_snapshot and try again.`);
    current = child;
  }
  return current;
}

async function collectVisibleText(rootFrame: Frame): Promise<string> {
  const chunks = [await rootFrame.locator("body").innerText({ timeout: config.actionTimeoutMs }).catch(() => "")];
  for (const child of rootFrame.childFrames()) chunks.push(await collectVisibleText(child));
  return limitText(chunks.filter(Boolean).join("\n"), 40_000);
}

async function waitForLocatorInFrameTree(rootFrame: Frame, args: LocatorArgs, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const locator = await findLocatorInFrameTree(rootFrame, args);
    if (locator) {
      await locator.first().waitFor({ timeout: 500 }).catch(() => undefined);
      return;
    }
    await rootFrame.page().waitForTimeout(250);
  }
  throw new Error(`Timed out waiting for ${args.selector ? `selector "${args.selector}"` : args.text ? `text "${args.text}"` : "locator"}.`);
}

type RuntimeDeviceDescriptor = {
  viewport: { width: number; height: number };
  screen?: { width: number; height: number };
  userAgent: string;
  deviceScaleFactor: number;
  isMobile: boolean;
  hasTouch: boolean;
  defaultBrowserType: "chromium" | "firefox" | "webkit";
};

function resolveDeviceDescriptor(name: string): { name: string; descriptor: RuntimeDeviceDescriptor } {
  const aliases: Record<string, string> = {
    mobile: "Pixel 7",
    pixel: "Pixel 7",
    android: "Pixel 7",
    iphone: "iPhone 13",
    ipad: "iPad Mini"
  };
  const requested = aliases[name.trim().toLowerCase()] ?? name.trim();
  const matchedName = Object.keys(devices).find((key) => key.toLowerCase() === requested.toLowerCase());
  if (!matchedName) throw new Error(`Unknown Playwright device "${name}". Examples: Pixel 7, iPhone 13, iPad Mini, or Desktop.`);
  return { name: matchedName, descriptor: devices[matchedName] as RuntimeDeviceDescriptor };
}

function orientDimensions(width: number, height: number, orientation: "portrait" | "landscape"): { width: number; height: number } {
  if ((orientation === "portrait" && width > height) || (orientation === "landscape" && height > width)) {
    return { width: height, height: width };
  }
  return { width, height };
}

function platformForUserAgent(userAgent: string, fallback: string): string {
  if (/iPhone/i.test(userAgent)) return "iPhone";
  if (/iPad/i.test(userAgent)) return "iPad";
  if (/Android/i.test(userAgent)) return "Linux armv8l";
  if (/Windows/i.test(userAgent)) return "Win32";
  if (/Macintosh|Mac OS X/i.test(userAgent)) return "MacIntel";
  return fallback;
}

async function getDeviceCdpSession(p: Page): Promise<CDPSession> {
  if (deviceCdpSession && deviceCdpPage === p) return deviceCdpSession;
  await deviceCdpSession?.detach().catch(() => undefined);
  deviceCdpSession = await p.context().newCDPSession(p);
  deviceCdpPage = p;
  return deviceCdpSession;
}

function resetDeviceEmulationState(): void {
  deviceCdpSession = undefined;
  deviceCdpPage = undefined;
  originalDeviceIdentity = undefined;
  originalRbiFrameStyle = undefined;
  desktopViewportBeforeEmulation = undefined;
  deviceEmulationState = {
    enabled: false,
    preset: "Desktop",
    width: config.viewport.width,
    height: config.viewport.height,
    screenWidth: config.viewport.width,
    screenHeight: config.viewport.height,
    deviceScaleFactor: 1,
    hasTouch: false,
    userAgent: "",
    orientation: "landscape",
    implementation: "none"
  };
}

async function setRbiFrameViewport(p: Page, dimensions?: { width: number; height: number }): Promise<void> {
  let frameElement =null;
  try{
     frameElement = p.locator(config.rbiFrameSelector).first();

  }catch(err:any){
    return;
  }

   if ((frameElement==null || await frameElement.count()) === 0) return;
  

  if (dimensions) {
    if (!originalRbiFrameStyle || originalRbiFrameStyle.page !== p) {
      originalRbiFrameStyle = {
        page: p,
        value: await frameElement.getAttribute("style")
      };
    }
    await frameElement.evaluate((element, viewport) => {
      const htmlElement = element as HTMLElement;
      htmlElement.style.width = `${viewport.width}px`;
      htmlElement.style.height = `${viewport.height}px`;
      htmlElement.style.maxWidth = "none";
      htmlElement.style.maxHeight = "none";
      htmlElement.style.boxSizing = "content-box";
    }, dimensions);
    return;
  }

  if (originalRbiFrameStyle?.page === p) {
    const style = originalRbiFrameStyle.value;
    await frameElement.evaluate((element, originalStyle) => {
      if (originalStyle === null) element.removeAttribute("style");
      else element.setAttribute("style", originalStyle);
    }, style);
    originalRbiFrameStyle = undefined;
  }
}

async function applyDeviceEmulation(
  p: Page,
  args: {
    enabled: boolean;
    device?: string;
    width?: number;
    height?: number;
    deviceScaleFactor?: number;
    hasTouch?: boolean;
    userAgent?: string;
    orientation?: "portrait" | "landscape";
  }
): Promise<Record<string, unknown>> {
  originalDeviceIdentity ??= await p.evaluate(() => ({
    userAgent: navigator.userAgent,
    platform: navigator.platform,
    acceptLanguage: navigator.language
  }));
  if (args.enabled && !deviceEmulationState.enabled) {
    desktopViewportBeforeEmulation = p.viewportSize() ?? {
      width: deviceEmulationState.width,
      height: deviceEmulationState.height
    };
  }

  let nextState: DeviceEmulationState;
  if (!args.enabled) {
    const desktopViewport = desktopViewportBeforeEmulation ?? config.viewport;
    const orientation = args.orientation ?? (desktopViewport.width <= desktopViewport.height ? "portrait" : "landscape");
    const dimensions = orientDimensions(
      args.width ?? desktopViewport.width,
      args.height ?? desktopViewport.height,
      orientation
    );
    nextState = {
      enabled: false,
      preset: "Desktop",
      width: dimensions.width,
      height: dimensions.height,
      screenWidth: dimensions.width,
      screenHeight: dimensions.height,
      deviceScaleFactor: 1,
      hasTouch: false,
      userAgent: originalDeviceIdentity.userAgent,
      orientation,
      implementation: config.browserName === "chromium" ? "cdp" : "playwright-viewport"
    };
  } else if (!args.device && deviceEmulationState.enabled) {
    const dimensions = orientDimensions(
      args.width ?? deviceEmulationState.width,
      args.height ?? deviceEmulationState.height,
      args.orientation ?? deviceEmulationState.orientation
    );
    nextState = {
      ...deviceEmulationState,
      width: dimensions.width,
      height: dimensions.height,
      screenWidth: args.width || args.height ? dimensions.width : deviceEmulationState.screenWidth,
      screenHeight: args.width || args.height ? dimensions.height : deviceEmulationState.screenHeight,
      deviceScaleFactor: args.deviceScaleFactor ?? deviceEmulationState.deviceScaleFactor,
      hasTouch: args.hasTouch ?? deviceEmulationState.hasTouch,
      userAgent: args.userAgent ?? deviceEmulationState.userAgent,
      orientation: args.orientation ?? deviceEmulationState.orientation
    };
  } else {
    const resolved = resolveDeviceDescriptor(args.device ?? "Pixel 7");
    const orientation = args.orientation ?? (resolved.descriptor.viewport.width <= resolved.descriptor.viewport.height ? "portrait" : "landscape");
    const viewport = orientDimensions(
      args.width ?? resolved.descriptor.viewport.width,
      args.height ?? resolved.descriptor.viewport.height,
      orientation
    );
    const descriptorScreen = resolved.descriptor.screen ?? resolved.descriptor.viewport;
    const screen = args.width || args.height ? viewport : orientDimensions(descriptorScreen.width, descriptorScreen.height, orientation);
    nextState = {
      enabled: true,
      preset: resolved.name,
      width: viewport.width,
      height: viewport.height,
      screenWidth: screen.width,
      screenHeight: screen.height,
      deviceScaleFactor: args.deviceScaleFactor ?? resolved.descriptor.deviceScaleFactor,
      hasTouch: args.hasTouch ?? resolved.descriptor.hasTouch,
      userAgent: args.userAgent ?? resolved.descriptor.userAgent,
      orientation,
      implementation: config.browserName === "chromium" ? "cdp" : "playwright-viewport"
    };
  }

  const warnings: string[] = [];
  if (config.browserName === "chromium") {
    const session = await getDeviceCdpSession(p);
    if (nextState.enabled) {
      await p.setViewportSize({ width: nextState.width, height: nextState.height });
      await session.send("Emulation.setDeviceMetricsOverride", {
        mobile: true,
        width: nextState.width,
        height: nextState.height,
        screenWidth: nextState.screenWidth,
        screenHeight: nextState.screenHeight,
        deviceScaleFactor: nextState.deviceScaleFactor,
        screenOrientation: {
          type: nextState.orientation === "portrait" ? "portraitPrimary" : "landscapePrimary",
          angle: nextState.orientation === "portrait" ? 0 : 90
        }
      });
      await session.send("Emulation.setTouchEmulationEnabled", {
        enabled: nextState.hasTouch,
        maxTouchPoints: nextState.hasTouch ? 5 : 1
      });
      await session.send("Emulation.setUserAgentOverride", {
        userAgent: nextState.userAgent,
        platform: platformForUserAgent(nextState.userAgent, originalDeviceIdentity.platform),
        acceptLanguage: originalDeviceIdentity.acceptLanguage
      });
      await setRbiFrameViewport(p, { width: nextState.width, height: nextState.height });
    } else {
      await session.send("Emulation.clearDeviceMetricsOverride");
      await session.send("Emulation.setTouchEmulationEnabled", { enabled: false });
      await session.send("Emulation.setUserAgentOverride", {
        userAgent: originalDeviceIdentity.userAgent,
        platform: originalDeviceIdentity.platform,
        acceptLanguage: originalDeviceIdentity.acceptLanguage
      });
      await p.setViewportSize({ width: nextState.width, height: nextState.height });
      await setRbiFrameViewport(p);
    }
  } else {
    await p.setViewportSize({ width: nextState.width, height: nextState.height });
    await setRbiFrameViewport(p, nextState.enabled ? { width: nextState.width, height: nextState.height } : undefined);
    warnings.push(`${config.browserName} does not support Chromium CDP; only viewport size was changed. User agent, touch, device scale factor, and isMobile were not dynamically overridden.`);
  }

  deviceEmulationState = nextState;
  const observed = await p.evaluate(() => ({
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    devicePixelRatio: window.devicePixelRatio,
    userAgent: navigator.userAgent,
    platform: navigator.platform,
    maxTouchPoints: navigator.maxTouchPoints,
    touchEvent: "ontouchstart" in window
  }));
  const targetFrame = await getRequiredRbiFrame(p);
  const targetObserved = await targetFrame.evaluate(() => ({
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    devicePixelRatio: window.devicePixelRatio,
    userAgent: navigator.userAgent,
    platform: navigator.platform,
    maxTouchPoints: navigator.maxTouchPoints,
    touchEvent: "ontouchstart" in window
  }));
  if (!nextState.enabled) desktopViewportBeforeEmulation = undefined;
  browserLogger.info("Device emulation updated", { state: nextState, observed, targetObserved, warnings });
  return { state: nextState, observed, targetObserved, warnings };
}

async function performScroll(
  rootFrame: Frame,
  locator: Locator | undefined,
  options: {
    mode: "by" | "to" | "intoView";
    direction?: "up" | "down" | "left" | "right" | "top" | "bottom";
    amount: number;
    x?: number;
    y?: number;
    behavior: "auto" | "smooth";
    block: "start" | "center" | "end" | "nearest";
    inline: "start" | "center" | "end" | "nearest";
  }
): Promise<Record<string, unknown>> {
  const target = locator ?? rootFrame.locator("html").first();
  return target.evaluate(
    async (element, args) => {
      const document = element.ownerDocument;
      const view = document.defaultView;
      if (!view) throw new Error("Scroll target has no window.");
      const scrollTarget = (args.root ? document.scrollingElement : element) as HTMLElement | null;
      if (!scrollTarget) throw new Error("Unable to resolve a scrollable target.");

      const position = () => ({ x: scrollTarget.scrollLeft, y: scrollTarget.scrollTop });
      const maximum = () => ({
        x: Math.max(0, scrollTarget.scrollWidth - scrollTarget.clientWidth),
        y: Math.max(0, scrollTarget.scrollHeight - scrollTarget.clientHeight)
      });
      const rect = () => {
        const box = element.getBoundingClientRect();
        return { top: box.top, left: box.left, width: box.width, height: box.height, bottom: box.bottom, right: box.right };
      };
      const before = position();
      let effectiveMode = args.mode;
      let x = args.x;
      let y = args.y;

      if (args.direction === "top") {
        effectiveMode = "to";
        y = 0;
      } else if (args.direction === "bottom") {
        effectiveMode = "to";
        y = scrollTarget.scrollHeight;
      } else if (args.direction === "up") {
        y = -args.amount;
      } else if (args.direction === "down") {
        y = args.amount;
      } else if (args.direction === "left") {
        x = -args.amount;
      } else if (args.direction === "right") {
        x = args.amount;
      } else if (effectiveMode === "by" && x === undefined && y === undefined) {
        y = args.amount;
      }

      if (effectiveMode === "intoView") {
        element.scrollIntoView({ behavior: args.behavior, block: args.block, inline: args.inline });
      } else if (effectiveMode === "to") {
        scrollTarget.scrollTo({
          left: x ?? scrollTarget.scrollLeft,
          top: y ?? scrollTarget.scrollTop,
          behavior: args.behavior
        });
      } else {
        scrollTarget.scrollBy({ left: x ?? 0, top: y ?? 0, behavior: args.behavior });
      }

      await new Promise<void>((resolve) => {
        let previous = "";
        let stableFrames = 0;
        const startedAt = view.performance.now();
        const tick = () => {
          const currentPosition = position();
          const currentRect = rect();
          const current = `${currentPosition.x}:${currentPosition.y}:${currentRect.top}:${currentRect.left}`;
          stableFrames = current === previous ? stableFrames + 1 : 0;
          previous = current;
          if (stableFrames >= 2 || view.performance.now() - startedAt > (args.behavior === "smooth" ? 1_500 : 250)) resolve();
          else view.requestAnimationFrame(tick);
        };
        view.requestAnimationFrame(tick);
      });

      return {
        mode: effectiveMode,
        direction: args.direction ?? null,
        before,
        after: position(),
        max: maximum(),
        targetRect: rect()
      };
    },
    { ...options, root: locator === undefined }
  );
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function mimeTypeForPath(path: string): string {
  const extension = extname(path).toLowerCase();
  const types: Record<string, string> = {
    ".avif": "image/avif",
    ".bmp": "image/bmp",
    ".gif": "image/gif",
    ".heic": "image/heic",
    ".jpeg": "image/jpeg",
    ".jpg": "image/jpeg",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".webp": "image/webp",
    ".pdf": "application/pdf",
    ".rtf": "text/rtf",
    ".txt": "text/plain",
    ".html": "text/html",
    ".htm": "text/html",
    ".json": "application/json",
    ".csv": "text/csv",
    ".zip": "application/zip"
  };
  return types[extension] ?? "application/octet-stream";
}

async function loadClipboardFiles(paths: string[]): Promise<ClipboardFilePayload[]> {
  return Promise.all(
    paths.map(async (path) => {
      const data = await readFile(path);
      return {
        name: basename(path),
        mimeType: mimeTypeForPath(path),
        base64: data.toString("base64")
      };
    })
  );
}

async function dispatchPaste(locator: Locator, payload: ClipboardPayload): Promise<Record<string, unknown>> {
  return locator.evaluate(async (element, clipboard) => {
    const document = element.ownerDocument;
    const view = document.defaultView;
    if (!view) throw new Error("Paste target has no window.");

    const dataTransfer = new DataTransfer();
    if (clipboard.text !== undefined) dataTransfer.setData("text/plain", clipboard.text);
    if (clipboard.html !== undefined) dataTransfer.setData("text/html", clipboard.html);
    if (clipboard.rtf !== undefined) dataTransfer.setData("text/rtf", clipboard.rtf);

    for (const item of clipboard.files) {
      const binary = atob(item.base64);
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
      dataTransfer.items.add(new File([bytes], item.name, { type: item.mimeType }));
    }

    const editableState = () => {
      if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) return element.value;
      if ((element as HTMLElement).isContentEditable) return element.innerHTML;
      return undefined;
    };
    const waitForUpdate = () => new Promise<void>((resolve) => view.requestAnimationFrame(() => view.requestAnimationFrame(() => resolve())));
    const before = editableState();
    const pasteEvent = new ClipboardEvent("paste", {
      bubbles: true,
      cancelable: true,
      composed: true,
      clipboardData: dataTransfer
    });
    if (!pasteEvent.clipboardData) Object.defineProperty(pasteEvent, "clipboardData", { value: dataTransfer });
    element.dispatchEvent(pasteEvent);
    await waitForUpdate();

    const afterHandler = editableState();
    const handlerChangedTarget = before !== undefined && afterHandler !== before;
    const handled = pasteEvent.defaultPrevented || handlerChangedTarget;
    let fallbackApplied = false;

    const htmlToText = (html: string): string => {
      const template = document.createElement("template");
      template.innerHTML = html;
      return template.content.textContent ?? "";
    };
    const rtfToText = (rtf: string): string =>
      rtf
        .replace(/\\par[d]?\b/gi, "\n")
        .replace(/\\'([0-9a-f]{2})/gi, (_match, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
        .replace(/\\[a-z]+-?\d* ?/gi, "")
        .replace(/[{}]/g, "")
        .replace(/\\\\/g, "\\")
        .trim();
    const plainText = clipboard.text ?? (clipboard.html !== undefined ? htmlToText(clipboard.html) : clipboard.rtf !== undefined ? rtfToText(clipboard.rtf) : undefined);

    if (!handled && plainText !== undefined) {
      if (element instanceof HTMLTextAreaElement || (element instanceof HTMLInputElement && !["button", "checkbox", "file", "hidden", "image", "radio", "reset", "submit"].includes(element.type))) {
        const start = element.selectionStart ?? element.value.length;
        const end = element.selectionEnd ?? start;
        element.setRangeText(plainText, start, end, "end");
        element.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, data: plainText, inputType: "insertFromPaste" }));
        fallbackApplied = true;
      } else if ((element as HTMLElement).isContentEditable) {
        const html = clipboard.html ?? (() => {
          const container = document.createElement("div");
          const lines = plainText.split("\n");
          for (let index = 0; index < lines.length; index += 1) {
            if (index > 0) container.append(document.createElement("br"));
            container.append(document.createTextNode(lines[index]));
          }
          return container.innerHTML;
        })();
        (element as HTMLElement).focus();
        fallbackApplied = document.execCommand("insertHTML", false, html);
        if (fallbackApplied) {
          element.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, data: plainText, inputType: "insertFromPaste" }));
        }
      }
    }

    if (fallbackApplied) await waitForUpdate();
    return {
      mode: "clipboard-event",
      types: Array.from(dataTransfer.types),
      fileCount: dataTransfer.files.length,
      defaultPrevented: pasteEvent.defaultPrevented,
      handlerChangedTarget,
      fallbackApplied
    };
  }, payload);
}

function normalizeMultilineText(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/\\r\\n|\\n|\\r/g, "\n");
}

async function findFocusedEditableInFrameTree(rootFrame: Frame): Promise<Locator | undefined> {
  const focused = rootFrame.locator("textarea:focus, input:focus, [contenteditable]:focus, [aria-multiline='true']:focus").first();
  if ((await focused.count().catch(() => 0)) > 0) return focused;
  for (const child of rootFrame.childFrames()) {
    const found = await findFocusedEditableInFrameTree(child);
    if (found) return found;
  }
  return undefined;
}

async function focusContentEditableAtEnd(locator: Locator): Promise<void> {
  await locator.evaluate((element) => {
    const htmlElement = element as HTMLElement;
    htmlElement.focus();
    const selection = element.ownerDocument.getSelection();
    if (!selection || (selection.rangeCount > 0 && element.contains(selection.anchorNode))) return;
    const range = element.ownerDocument.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
  });
}

async function waitForContentEditableUpdate(locator: Locator): Promise<void> {
  await locator.evaluate(
    (element) =>
      new Promise<void>((resolve) => {
        const view = element.ownerDocument.defaultView;
        if (!view) {
          resolve();
          return;
        }
        view.requestAnimationFrame(() => view.requestAnimationFrame(() => resolve()));
      })
  );
}

async function insertTextIntoContentEditable(p: Page, locator: Locator, text: string, append: boolean): Promise<void> {
  await focusContentEditableAtEnd(locator);

  const wid = await locator.evaluate((element) => {
     const htmlElement = element as HTMLElement;
     return (htmlElement.ownerDocument as any).defaultView.__reg__.wid
  });

  const requestId = crypto.randomUUID();
  browserLogger.info(`insertText:${text}`)
  await p.evaluate(({ requestId, text,wid,append }) => {
    window.dispatchEvent(new CustomEvent('rbi-insert-text', {
      detail: { requestId, text,wid,append }
    }));
  }, {
    requestId,
    text,
    wid,
    append
  });
  await waitRbiAck(p, requestId,text.length*1000+5000);

  // if (!append) {
    // await locator.press("ControlOrMeta+A", { timeout: config.actionTimeoutMs });
    // await locator.press("Backspace", { timeout: config.actionTimeoutMs });
    // await waitForContentEditableUpdate(locator);
  // }
  // const lines = text.split("\n");
  // for (let index = 0; index < lines.length; index += 1) {

  //   if (lines[index]) {
  //     browserLogger.info("Inserting contenteditable segment:"+lines[index]);
      
  //     // await p.keyboard.insertText(lines[index]);
  //     const requestId = crypto.randomUUID();
  //     await waitRbiAck(p, requestId);
  //     await p.evaluate(({ requestId, text,wid }) => {
  //       window.dispatchEvent(new CustomEvent('rbi-insert-text', {
  //         detail: { requestId, text,wid }
  //       }));
  //     }, {
  //       requestId,
  //       text,
  //       wid
  //     });
  //     await waitForContentEditableUpdate(locator);
  //   }
  //   if (index < lines.length - 1) {
  //     browserLogger.info("Inserting contenteditable line break", { index });
  //     await focusContentEditableAtEnd(locator);
  //     await p.keyboard.press("Shift+Enter");
  //     await waitForContentEditableUpdate(locator);
  //   }
  // }
}
const pendingAcks = new Map<string, {
  resolve: () => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}>();

let ackExposed = false;

async function ensureAckExposed(page:Page) {
  if (ackExposed) return;

  await page.exposeFunction('__rbiInputAck', (ack: any) => {
    const requestId = ack?.requestId;
    if (!requestId) return;

    const pending = pendingAcks.get(requestId);
    if (!pending) return;

    clearTimeout(pending.timer);
    pendingAcks.delete(requestId);

    if (ack.ok === false) {
      pending.reject(new Error(ack.error || 'RBI input failed'));
    } else {
      pending.resolve();
    }
  });

  ackExposed = true;
}

async function waitRbiAck(page:Page, requestId: string, timeout = 5000) {
  await ensureAckExposed(page);

  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingAcks.delete(requestId);
      reject(new Error(`RBI input ack timeout: ${requestId}`));
    }, timeout);

    pendingAcks.set(requestId, { resolve, reject, timer });
  });
}

async function typeIntoLocator(p: Page, locator: Locator, rawText: string, append: boolean): Promise<void> {
  const targetKind = await locator.evaluate((element) => {
    const htmlElement = element as HTMLElement;
    if (element.tagName.toLowerCase() === "textarea") return "textarea";
    if (htmlElement.isContentEditable) return "contenteditable";
    if (element.getAttribute("aria-multiline") === "true") return "multiline";
    return "singleline";
  });
  if (targetKind === "singleline") {
    if (append) await locator.type(rawText, { timeout: config.actionTimeoutMs });
    else await locator.fill(rawText, { timeout: config.actionTimeoutMs });
    return;
  }

  const text = normalizeMultilineText(rawText);
  if (targetKind === "textarea") {
    const value = append ? `${await locator.inputValue({ timeout: config.actionTimeoutMs })}${text}` : text;
    await locator.fill(value, { timeout: config.actionTimeoutMs });
    return;
  }

  if (targetKind === "contenteditable") {
    await insertTextIntoContentEditable(p, locator, text, append);
    return;
  }

  if (append && "inputValue" in locator) {
    const currentValue = await locator.inputValue({ timeout: config.actionTimeoutMs }).catch(() => "");
    await locator.fill(`${currentValue}${text}`, { timeout: config.actionTimeoutMs });
  } else {
    await locator.fill(text, { timeout: config.actionTimeoutMs });
  }
}

async function clickToolbarButton(p: Page, selector: string | string[]): Promise<void> {
  const selectors = Array.isArray(selector) ? selector : [selector];
  actionLogger.debug("Clicking toolbar button", { selectors });
  const locator = p.locator(selectors.join(", ")).first();
  await locator.waitFor({ state: "attached", timeout: config.actionTimeoutMs });
  const disabled = await locator.evaluate((element) => {
    const htmlElement = element as HTMLElement & { disabled?: boolean };
    return Boolean(htmlElement.disabled || htmlElement.getAttribute("aria-disabled") === "true");
  });
  if (disabled) {
    actionLogger.warn("Toolbar button is disabled", { selectors });
    throw new Error(`Toolbar button ${selectors.join(" or ")} is disabled.`);
  }
  await locator.click({ timeout: config.actionTimeoutMs });
  await p.waitForLoadState("domcontentloaded", { timeout: config.navigationTimeoutMs }).catch(() => undefined);
}

async function runActionWithDialog(p: Page, action: () => Promise<unknown>, successText: string,timeOutMs:number=config.actionTimeoutMs): Promise<string> {
  if (pendingDialog) return dialogOpenedText("Dialog already open.", pendingDialog);

  const startedAt = Date.now();
  actionLogger.debug("Browser action started", { action: successText });
  let settled = false;
  let thrown: unknown;
  Promise.resolve()
    .then(action)
    .then(
      () => {
        settled = true;
      },
      (error) => {
        settled = true;
        thrown = error;
      }
    );

  const deadline = Date.now() + timeOutMs;
  while (!settled && Date.now() < deadline) {
    if (pendingDialog) return dialogOpenedText(`${successText} Dialog opened.`, pendingDialog);
    await p.waitForTimeout(50);
  }

  if (pendingDialog) return dialogOpenedText(`${successText} Dialog opened.`, pendingDialog);
  if (thrown) {
    actionLogger.error("Browser action failed", { action: successText, durationMs: Date.now() - startedAt, error: thrown });
    throw thrown;
  }
  if (!settled) {
    actionLogger.error("Browser action timed out", { action: successText, durationMs: Date.now() - startedAt });
    throw new Error(`Timed out waiting for action to finish after ${config.actionTimeoutMs}ms.`);
  }
  actionLogger.debug("Browser action completed", { action: successText, durationMs: Date.now() - startedAt });
  return successText;
}

function dialogOpenedText(prefix: string, dialog: Dialog): string {
  return `${prefix} Call browser_handle_dialog to accept or dismiss it. Dialog: ${dialog.type()} "${dialog.message()}"`;
}

async function waitForDialog(p: Page, timeoutMs: number): Promise<Dialog> {
  if (pendingDialog) return pendingDialog;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      p.off("dialog", onDialog);
      reject(new Error(`Timed out waiting ${timeoutMs}ms for a dialog.`));
    }, timeoutMs);
    const onDialog = (dialog: Dialog) => {
      clearTimeout(timer);
      pendingDialog = dialog;
      resolve(dialog);
    };
    p.once("dialog", onDialog);
  });
}

async function waitForUrlIncludes(p: Page, context: Frame, urlIncludes: string): Promise<void> {
  const deadline = Date.now() + config.navigationTimeoutMs;
  while (Date.now() < deadline) {
    const frameUrls = collectFrameUrls(context);
    if (p.url().includes(urlIncludes) || frameUrls.some((url) => url.includes(urlIncludes))) return;
    await p.waitForTimeout(250);
  }
  throw new Error(`Timed out waiting for URL to include "${urlIncludes}".`);
}

function collectFrameUrls(frame: Frame): string[] {
  return [frame.url(), ...frame.childFrames().flatMap((child) => collectFrameUrls(child))];
}

function textResult(text: string) {
  return { content: [{ type: "text" as const, text: redactLoginSecrets(text) }] };
}

function jsonResult(value: unknown) {
  return textResult(JSON.stringify(value, null, 2));
}

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  return ["1", "true", "yes", "on"].includes(value.toLowerCase());
}

function parseLogLevel(value: string | undefined): LogLevel {
  const normalized = value?.trim().toLowerCase();
  if (normalized && normalized in LOG_LEVEL_PRIORITY) return normalized as LogLevel;
  return "info";
}

function parseInteger(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseBrowserName(value: string): BrowserName {
  if (value === "firefox" || value === "webkit" || value === "chromium") return value;
  return "chromium";
}

function inferBaseUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" || url.protocol === "http:") return url.origin;
  } catch {
    return undefined;
  }
}

// Tool discovery works without a site. Only browser operations require one.
function requireBaseUrl(): string {
  if (!config.rbiOrigin || !config.adminOrigin) {
    throw new Error("Configure SA2_BASE_URL or SA2_LOGIN_URL with a valid HTTP(S) URL.");
  }
  return config.rbiOrigin;
}

function limitText(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength)}\n...[truncated ${text.length - maxLength} chars]`;
}

logger.info("Starting MCP server", {
  version: "0.1.0",
  browser: config.browserName,
  headless: config.headless,
  logLevel: logSettings.level,
  logFile: logSettings.file ?? null,
  stderr: logSettings.stderr
});
try {
  await server.connect(new HandoffTaskTransport(
    new StdioServerTransport(),
    new HandoffTasks(chatClient, async () => readHandoffBrowserContext(await ensurePage()), () => lastRefs.clear())
  ));
  logger.info("MCP stdio transport connected");
} catch (error) {
  logger.fatal("MCP stdio transport failed", error);
  throw error;
}
