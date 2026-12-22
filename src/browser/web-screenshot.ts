import { setTimeout as delay } from "node:timers/promises";
import type { Frame, Page } from "playwright";
import type { PageRuntime } from "./page-runtime.js";

const maxPngBytes = 5 * 1024 * 1024;
const pngHeader = Buffer.from("89504e470d0a1a0a", "hex");
const activeCaptures = new WeakSet<Page>();

/** Use the ordinary screenshot menu. Web and Engine check ownership, screenshot
 * permission and DLP independently of the built-in Agent. Never capture the shell. */
async function capturePreview(page: Page, selector: string, timeoutMs: number, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  await page.evaluate(() => {
    if (document.getElementById("screenshot-dialog")) throw new Error("AGENT_TOOL_BUSY");
    const button = document.querySelector<HTMLButtonElement>("#browser-screenshot");
    if (!button || button.hidden || button.disabled) throw new Error("AGENT_SCREENSHOT_SHARE_DENIED");
    button.click();
  });
  const dialog = await page.waitForSelector("dialog#screenshot-dialog[open]", { timeout: timeoutMs });
  try {
    signal?.throwIfAborted();
    await dialog.evaluate((dialog, selector) => {
      const input = dialog.querySelector<HTMLInputElement>("#screenshot-selector");
      const submit = dialog.querySelector<HTMLButtonElement>("button[type=submit]");
      if (!input || !submit || input.value || submit.disabled) throw new Error("AGENT_TOOL_BUSY");
      input.value = selector;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      submit.click();
    }, selector);

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      signal?.throwIfAborted();
      const preview = await dialog.evaluate((dialog, selector) => {
        if (!dialog.matches("[open]") || dialog.querySelector<HTMLInputElement>("#screenshot-selector")?.value !== selector) {
          throw new Error("AGENT_SCREENSHOT_CHANGED");
        }
        if (dialog.querySelector("button[type=submit]:disabled")) return null;
        const link = dialog.querySelector<HTMLAnchorElement>("a[download]:not([hidden])");
        if (!link?.href.startsWith("data:image/png;base64,")) {
          const status = dialog.querySelector("[role=status]")?.textContent ?? "";
          throw new Error(status.match(/\b(?:AGENT|DLP)_[A-Z_]+\b/)?.[0] ?? "AGENT_SCREENSHOT_FAILED");
        }
        return link.href.slice("data:image/png;base64,".length);
      }, selector);
      if (preview !== null) {
        const bytes = Buffer.from(preview, "base64");
        if (bytes.length > maxPngBytes || !bytes.subarray(0, pngHeader.length).equals(pngHeader)) {
          throw new Error("AGENT_FILTERED_IMAGE_REQUIRED");
        }
        return preview;
      }
      await delay(75, undefined, { signal });
    }
    throw new Error("AGENT_SCREENSHOT_TIMEOUT");
  } finally {
    // Web cancels its pending Engine request from the dialog's close handler.
    try {
      await dialog.evaluate(dialog => { if (dialog instanceof HTMLDialogElement && dialog.open) dialog.close(); });
    } finally {
      await dialog.dispose();
    }
  }
}

export async function captureWebScreenshot(
  page: Page, frame: Frame, args: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal
): Promise<string> {
  if (activeCaptures.has(page)) throw new Error("AGENT_TOOL_BUSY");
  activeCaptures.add(page);
  try {
    const target = await frame.evaluateHandle(args => {
      const runtime = (window as unknown as Record<symbol, PageRuntime>)[Symbol.for("@sa2web/mcp/page-runtime")];
      return runtime.screenshotTarget(args);
    }, args);
    try {
      const ref = await target.getAttribute("ref");
      const crop = args.ref !== undefined || args.selector !== undefined;
      if (!ref || (crop && !/^[a-z0-9]+(?:_[a-z0-9]+)?$/.test(ref))) throw new Error("AGENT_INVALID_ARGUMENT");
      // As in AgentConnection, the fresh shared viewer starts at document prefix zero.
      const selector = crop ? '[ref="' + ref.split("_").pop() + '"]' : "";
      const data = await capturePreview(page, selector, timeoutMs, signal);
      signal?.throwIfAborted();
      await frame.evaluate(({ target, args, ref }) => {
        const runtime = (window as unknown as Record<symbol, PageRuntime>)[Symbol.for("@sa2web/mcp/page-runtime")];
        if (!target.isConnected || target.getAttribute("ref") !== ref || runtime.screenshotTarget(args) !== target) {
          throw new Error("AGENT_SCREENSHOT_CHANGED");
        }
      }, { target, args, ref });
      return data;
    } finally {
      await target.dispose();
    }
  } finally {
    activeCaptures.delete(page);
  }
}
