#!/usr/bin/env node
import { writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { fileURLToPath } from "node:url";
import { webAgentTools } from "./tools/web-agent-catalog.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

type CliOptions = Record<string, string | boolean | string[]>;

type ParsedCli = {
  command: string;
  positional: string[];
  options: CliOptions;
};

type ToolContent = { type: string; text?: string; data?: string; mimeType?: string };

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const serverPath = resolve(rootDir, "dist/server.js");
let pageOpened = false;

const parsed = parseArgs(process.argv.slice(2));

if (parsed.command === "help" || parsed.options.help || parsed.options.h) {
  printHelp();
  process.exit(0);
}

const client = new Client({ name: "sa2-cli", version: "0.1.0" });
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [serverPath],
  cwd: rootDir,
  env: {
    ...process.env,
    SA2_HEADLESS: String(parsed.options.headless ?? process.env.SA2_HEADLESS ?? "false")
  }
});

try {
  await client.connect(transport);
  if (parsed.command === "shell" || parsed.command === "repl") {
    await runShell();
  } else {
    const output = await runCommand(parsed);
    writeOutput(output);
  }
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`sa2: ${message}\n`);
  process.exitCode = 1;
} finally {
  await client.close().catch(() => undefined);
}

async function runCommand({ command, positional, options }: ParsedCli): Promise<string | undefined> {
  if (command === "sleep") {
    const args = options.json === undefined
      ? { milliseconds: numberOption(options, "ms") }
      : parseJsonObject(stringOption(options, "json") ?? "{}");
    return callText("sleep", args);
  }
  if (options.json !== undefined && command !== "screenshot" && webAgentTools.some(tool => tool.name === command)) {
    await maybeOpen([], options);
    return callText(command, parseJsonObject(stringOption(options, "json") ?? "{}"));
  }
  switch (command) {
    case "open":
      pageOpened = true;
      return callText("sa2_open_target", openArgs(positional, options));
    case "workspace":
    case "saas":
    case "inner":
      pageOpened = true;
      return callText("sa2_open_target", openArgs([command, ...positional], options));
    case "targets":
      return callText("sa2_list_available_targets");
    case "snapshot":
      await maybeOpen(positional, options);
      return callText("snapshot", { filter: stringOption(options, "filter") });
    case "text":
      await maybeOpen(positional, options);
      return callText("page_read", {
        scopeSelector: stringOption(options, "selector"),
        scopeRef: stringOption(options, "ref")
      });
    case "overview":
      await maybeOpen(positional, options);
      return callText("page_overview", {
        scopeRef: stringOption(options, "ref"),
        scopeSelector: stringOption(options, "selector")
      });
    case "find":
      await maybeOpen([], options);
      return callText("page_find", {
        query: stringOption(options, "query") ?? positional[0],
        role: stringOption(options, "role"),
        selector: stringOption(options, "selector")
      });
    case "click":
      await maybeOpen(positional, options);
      return callText("click", {
        ref: await webTargetRef(positional, { ...options, query: options.query ?? options.text }),
        expectedName: stringOption(options, "expected-name") ?? stringOption(options, "name")
      });
    case "type": {
      await maybeOpen(positional, options);
      const ref = await webTargetRef([], options);
      const result = await callText("input", {
        ref,
        expectedName: stringOption(options, "expected-name") ?? stringOption(options, "name"),
        text: requiredValue(options, "text", "type requires --text"),
        replace: !booleanOption(options, "append")
      });
      if (booleanOption(options, "press-enter")) return callText("press_key", { ref, key: "Enter" });
      return result;
    }
    case "paste": {
      await maybeOpen(positional, options);
      const paths = [...stringArrayOption(options, "path"), ...stringArrayOption(options, "paths")];
      if (!paths.length && options.html === undefined && options.rtf === undefined) {
        return callText("paste", {
          ref: await webTargetRef([], options),
          text: stringOption(options, "text") ?? positional[0],
          expectedName: stringOption(options, "expected-name") ?? stringOption(options, "name")
        });
      }
      // Rich clipboard formats and file paste remain explicit legacy operations.
      if (options.ref) {
        throw new Error("Rich/file paste requires --selector. For legacy refs use the explicit browser_paste tool with its own browser_snapshot refs.");
      }
      return callText("browser_paste", {
        ref: stringOption(options, "ref"),
        selector: stringOption(options, "selector"),
        role: stringOption(options, "role"),
        name: stringOption(options, "name"),
        text: stringOption(options, "text") ?? positional[0],
        html: stringOption(options, "html"),
        rtf: stringOption(options, "rtf"),
        paths: paths.length ? paths : undefined
      });
    }
    case "press":
      await maybeOpen(positional, options);
      return callText("press_key", {
        ref: await webTargetRef([], options),
        key: positional[0] ?? requiredValue(options, "key", "press requires a key")
      });
    case "wait":
      await maybeOpen(positional, options);
      return callText("browser_wait", {
        ms: numberOption(options, "ms"),
        text: stringOption(options, "text"),
        selector: stringOption(options, "selector"),
        urlIncludes: stringOption(options, "url-includes")
      });
    case "scroll": {
      await maybeOpen([], options);
      const direction = stringOption(options, "direction") ?? positional[0] ?? "down";
      if (!["up", "down", "left", "right"].includes(direction) || ["to", "top", "bottom"].includes(String(options.mode))) {
        throw new Error("scroll moves relatively. Use up/down/left/right or --x/--y; absolute top/bottom/to modes require the legacy browser_scroll tool.");
      }
      const amount = numberOption(options, "amount") ?? 600;
      const intoView = options.mode === "intoView";
      return callText("scroll", {
        ref: options.ref || options.selector ? await webTargetRef([], options) : undefined,
        intoView,
        x: numberOption(options, "x") ?? (direction === "left" ? -amount : direction === "right" ? amount : 0),
        y: numberOption(options, "y") ?? (intoView ? 0 : direction === "up" ? -amount : direction === "down" ? amount : 0)
      });
    }
    case "device":
    case "toggle-device":
      if (["list", "ls"].includes(positional[0]?.toLowerCase())) {
        return callText("browser_list_devices");
      }
      await maybeOpen([], options);
      return callText("browser_toggle_device", {
        enabled: optionalBooleanOption(options, "enabled"),
        device: stringOption(options, "device") ?? stringOption(options, "preset") ?? positional[0],
        width: numberOption(options, "width"),
        height: numberOption(options, "height"),
        deviceScaleFactor: numberOption(options, "device-scale-factor"),
        hasTouch: optionalBooleanOption(options, "has-touch"),
        userAgent: stringOption(options, "user-agent"),
        orientation: stringOption(options, "orientation"),
        reload: booleanOption(options, "reload")
      });
    case "screenshot": {
      if (options.json !== undefined && (options.ref !== undefined || options.selector !== undefined)) {
        throw new Error("Specify the screenshot target in --json or with --ref or --selector.");
      }
      await maybeOpen(positional, options);
      const args = options.json === undefined
        ? dropUndefined({ ref: stringOption(options, "ref"), selector: stringOption(options, "selector") })
        : parseJsonObject(stringOption(options, "json") ?? "{}");
      const fullPage = booleanOption(options, "full-page");
      if (fullPage && Object.keys(args).length) throw new Error("--full-page cannot be combined with a screenshot crop.");
      const result = await client.callTool({
        name: fullPage ? "browser_screenshot" : "screenshot",
        arguments: fullPage ? { fullPage: true } : args
      });
      if (result.isError) throw new Error(toolContent(result).find(item => item.type === "text")?.text ?? "Screenshot failed.");
      const image = toolContent(result).find((item) => item.type === "image");
      if (!image?.data) throw new Error("Screenshot did not return an image.");
      const out = stringOption(options, "output") ?? "screenshot.png";
      await writeFile(out, Buffer.from(image.data, "base64"));
      return `Saved screenshot to ${out}`;
    }
    case "back":
    case "forward":
    case "reload":
      return callText(command);
    case "close":
      pageOpened = false;
      return callText("browser_close");
    case "tool": {
      const toolName = positional[0];
      if (!toolName) throw new Error("tool requires a tool name.");
      return callText(toolName, parseJsonObject(stringOption(options, "json") ?? "{}"));
    }
    default:
      if (webAgentTools.some(tool => tool.name === command)) {
        await maybeOpen([], options);
        return callText(command, parseJsonObject(stringOption(options, "json") ?? "{}"));
      }
      throw new Error(`Unknown command "${command}". Run "sa2 help".`);
  }
}

/** Resolve one observed Web ref; an ambiguous lookup never selects an arbitrary target. */
async function webTargetRef(positional: string[], options: CliOptions): Promise<string> {
  const ref = stringOption(options, "ref");
  if (ref) return ref;
  const selector = stringOption(options, "selector");
  const query = stringOption(options, "query") ?? stringOption(options, "name") ?? positional[0];
  const role = stringOption(options, "role");
  if (!selector && !query && !role) {
    throw new Error("Provide --ref from page_overview, or a selector/name/role that identifies exactly one target.");
  }
  const response = JSON.parse(await callText("page_find", { selector, query, role, limit: 2 })) as {
    total?: number;
    outline?: string;
  };
  const foundRef = response.outline?.match(/\[ref=([^\]]+)\]/)?.[1];
  if (response.total !== 1 || !foundRef) {
    throw new Error("Target lookup must match exactly one element. Run page_find and select an observed --ref.");
  }
  return foundRef;
}

async function maybeOpen(positional: string[], options: CliOptions): Promise<void> {
  if (options.url || options["target-id"] || options.targetId || options.type || isOpenTargetType(positional[0])) {
    await callText("sa2_open_target", openArgs(positional, options));
    pageOpened = true;
  } else if (!pageOpened) {
    await callText("browser_open_login");
    pageOpened = true;
  }
}

async function runShell(): Promise<void> {
  const rl = createInterface({ input, output, prompt: "sa2> " });
  process.stdout.write(`SA2 shell. Type "help" for commands, "exit" to quit.\n`);
  promptShell(rl);

  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) {
      promptShell(rl);
      continue;
    }

    if (trimmed === "exit" || trimmed === "quit") {
      break;
    }

    try {
      const shellParsed = parseArgs(splitCommandLine(trimmed));
      if (shellParsed.command === "help" || shellParsed.options.help || shellParsed.options.h) {
        printHelp();
      } else {
        writeOutput(await runCommand(shellParsed));
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`sa2: ${message}\n`);
    }

    promptShell(rl);
  }

  rl.close();
}

function promptShell(rl: ReturnType<typeof createInterface>): void {
  if (input.isTTY) rl.prompt();
}

function openArgs(positional: string[], options: CliOptions): Record<string, unknown> {
  const targetId = stringOption(options, "target-id") ?? stringOption(options, "targetId");
  if (targetId) return { targetId, waitUntil: waitUntilOption(options) };

  const positionalType = isOpenTargetType(positional[0]) ? positional[0] : undefined;
  const type = stringOption(options, "type") ?? positionalType;
  const firstValue = positionalType ? positional[1] : positional[0];

  if (type && type !== "cloud") {
    const id = numberOption(options, "id") ?? numericValue(firstValue);
    const name = stringOption(options, "name") ?? (id === undefined ? firstValue : undefined);
    return {
      type,
      id,
      name,
      waitUntil: waitUntilOption(options)
    };
  }

  const url = stringOption(options, "url") ?? firstValue;
  if (!url) throw new Error("Provide a URL, --url, --target-id, or a saved target selector.");
  return {
    type: "cloud",
    url,
    surf: stringOption(options, "surf"),
    waitUntil: waitUntilOption(options)
  };
}

function isOpenTargetType(value: string | undefined): value is "cloud" | "saas" | "workspace" | "inner" {
  return value === "cloud" || value === "saas" || value === "workspace" || value === "inner";
}

function locatorArgs(positional: string[], options: CliOptions): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  const ref = stringOption(options, "ref");
  const selector = stringOption(options, "selector");
  const role = stringOption(options, "role");
  const name = stringOption(options, "name");
  const text = stringOption(options, "text") ?? (options.ref || options.selector || options.role ? undefined : positional[0]);
  const x = numberOption(options, "x");
  const y = numberOption(options, "y");

  if (ref) args.ref = ref;
  if (selector) args.selector = selector;
  if (role) args.role = role;
  if (name) args.name = name;
  if (text) args.text = text;
  if (x !== undefined) args.x = x;
  if (y !== undefined) args.y = y;
  return args;
}

async function callText(name: string, args: Record<string, unknown> = {}): Promise<string> {
  // Keep the SDK's normal deadline for all other tools.
  const waitMs = args.milliseconds;
  const options = name === "sleep" && typeof waitMs === "number" && waitMs > 50_000
    ? { timeout: waitMs + 10_000 }
    : undefined;
  const result = await client.callTool({ name, arguments: dropUndefined(args) }, undefined, options);
  const text = toolContent(result).find((item) => item.type === "text")?.text ?? "";
  if ((result as { isError?: boolean }).isError) throw new Error(text || `${name} failed.`);
  return text;
}

function toolContent(result: unknown): ToolContent[] {
  const content = (result as { content?: unknown }).content;
  return Array.isArray(content) ? (content as ToolContent[]) : [];
}

function parseArgs(argv: string[]): ParsedCli {
  const [command = "help", ...rest] = argv;
  const positional: string[] = [];
  const options: CliOptions = {};

  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    if (!token.startsWith("--")) {
      positional.push(token);
      continue;
    }

    const raw = token.slice(2);
    if (raw.startsWith("no-")) {
      options[raw.slice(3)] = false;
      continue;
    }

    const equalIndex = raw.indexOf("=");
    const key = equalIndex === -1 ? raw : raw.slice(0, equalIndex);
    const inlineValue = equalIndex === -1 ? undefined : raw.slice(equalIndex + 1);
    const next = rest[index + 1];
    const value = inlineValue ?? (next && !next.startsWith("--") ? rest[++index] : true);

    if (options[key] === undefined) options[key] = value;
    else if (Array.isArray(options[key])) (options[key] as string[]).push(String(value));
    else options[key] = [String(options[key]), String(value)];
  }

  return { command, positional, options };
}

function splitCommandLine(line: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: "'" | "\"" | undefined;
  let escaping = false;

  for (const char of line) {
    if (escaping) {
      current += char;
      escaping = false;
      continue;
    }

    if (char === "\\") {
      escaping = true;
      continue;
    }

    if (quote) {
      if (char === quote) quote = undefined;
      else current += char;
      continue;
    }

    if (char === "'" || char === "\"") {
      quote = char;
      continue;
    }

    if (/\s/.test(char)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
      continue;
    }

    current += char;
  }

  if (escaping) current += "\\";
  if (quote) throw new Error(`Unclosed ${quote} quote.`);
  if (current) tokens.push(current);
  return tokens;
}

function requiredValue(options: CliOptions, key: string, message: string): string {
  const value = stringOption(options, key);
  if (!value) throw new Error(message);
  return value;
}

function stringOption(options: CliOptions, key: string): string | undefined {
  const value = options[key];
  if (value === undefined || value === false) return undefined;
  if (Array.isArray(value)) return value[value.length - 1];
  return String(value);
}

function stringArrayOption(options: CliOptions, key: string): string[] {
  const value = options[key];
  if (value === undefined || value === false || value === true) return [];
  return Array.isArray(value) ? value.map(String) : [String(value)];
}

function booleanOption(options: CliOptions, key: string): boolean {
  const value = options[key];
  if (value === undefined) return false;
  if (typeof value === "boolean") return value;
  return !["0", "false", "no", "off"].includes(String(value).toLowerCase());
}

function optionalBooleanOption(options: CliOptions, key: string): boolean | undefined {
  return options[key] === undefined ? undefined : booleanOption(options, key);
}

function numberOption(options: CliOptions, key: string): number | undefined {
  const value = stringOption(options, key);
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new Error(`--${key} must be a number.`);
  return parsed;
}

function numericValue(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : undefined;
}

function waitUntilOption(options: CliOptions): string {
  return stringOption(options, "wait-until") ?? "domcontentloaded";
}

function parseJsonObject(value: string): Record<string, unknown> {
  const parsed = JSON.parse(value);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("--json must be a JSON object.");
  return parsed as Record<string, unknown>;
}

function dropUndefined(args: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined));
}

function writeOutput(value: string | undefined): void {
  if (value !== undefined) process.stdout.write(value.endsWith("\n") ? value : `${value}\n`);
}

function printHelp(): void {
  process.stdout.write(`SA2 remote browser CLI

Usage:
  sa2 shell
  sa2 open <url> [--surf direct] [--headless true]
  sa2 open workspace <account-id | name>
  sa2 open saas <id | name>
  sa2 open inner <id | name>
  sa2 workspace <account-id | name>
  sa2 saas <id | name>
  sa2 inner <id | name>
  sa2 open --target-id workspace:123
  sa2 overview [--ref <ref> | --selector <css>]
  sa2 find <literal-text> [--role <role>]
  sa2 get_page_url | page_overview | page_read | page_rank | page_snapshot | page_retrieve | page_find [--json <object>]
  sa2 sleep [--ms <milliseconds>]
  sa2 canvas_capture | dom | search | set_checked | select_option | move_mouse | drag [--json <object>]
  sa2 snapshot [--url <url> | --target-id <id>] [--filter <css>]
  sa2 text [--url <url>] [--selector <css>]
  sa2 click [--ref e1 | --selector <css> | --role button --name Save | <text>]
  sa2 type --text <value> [--ref e1 | --selector <css>] [--press-enter] [--append]
  sa2 paste [--text <value> | --html <html> | --rtf <rtf>] [--path <file> ...] [--ref e1 | --selector <css>]
  sa2 press <key> --ref <editable-or-clicked-canvas-ref>
  sa2 wait [--ms 1000 | --text Ready | --selector <css> | --url-includes path]
  sa2 scroll [up | down | left | right] [--amount 600] [--ref <ref> | --selector <css>] [--mode by | intoView]
  sa2 device list
  sa2 device [Pixel 7 | iPhone 13 | iPad Mini | Desktop] [--orientation portrait | landscape] [--reload]
  sa2 screenshot --output page.png [--url <url>] [--ref <ref> | --selector <css-or-xpath> | --full-page]
  sa2 targets
  sa2 back | forward | reload | close
  sa2 tool <tool-name> --json '{"key":"value"}'

Examples:
  sa2 shell
  sa2 open https://example.com
  sa2 targets
  sa2 open workspace 123
  sa2 saas GitHub
  sa2 inner 7
  sa2 snapshot --url https://example.com --headless true
  sa2 snapshot --filter 'main article'
  sa2 click --url https://example.com --ref e3
  sa2 type --url https://example.com --selector '#email' --text hello@example.com
  sa2 paste --selector '[contenteditable]' --html '<b>Hello</b>'
  sa2 paste --selector '.paste-zone' --path image.png
  sa2 scroll down --amount 800
  sa2 scroll --ref e8 --mode intoView
  sa2 device list
  sa2 device 'Pixel 7'
  sa2 device Desktop
`);
}
