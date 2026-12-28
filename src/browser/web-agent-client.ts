import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import type { ElementHandle, Frame, Page } from "playwright";
import type { WebAgentToolDefinition } from "../tools/web-agent-schema.js";
import type { PageRuntime } from "./page-runtime.js";
import { captureWebScreenshot } from "./web-screenshot.js";
import { readPageUrl } from "./web-page-url.js";

type ToolResult = {
  content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }>;
  isError?: boolean;
};

let readerSource: Promise<string> | undefined;

function validateArguments(name: string, args: Record<string, unknown>): void {
  if (typeof args.scopeSelector === "string" && !args.scopeSelector.trim()) throw new Error("AGENT_INVALID_ARGUMENT");
  if (name === "page_rank" && !args.ref && !args.scopeSelector) throw new Error("AGENT_MISSING_ARGUMENT");
  if (name === "screenshot") {
    if (args.ref !== undefined && args.selector !== undefined ||
        args.selector !== undefined && !String(args.selector).trim() ||
        args.ref !== undefined && !/^[a-z0-9]+(?:_[a-z0-9]+)?$/.test(String(args.ref))) {
      throw new Error("AGENT_INVALID_ARGUMENT");
    }
  }
  if (args.visualTarget !== undefined &&
      (!Number.isInteger(args.visualTarget) || args.ocrBlock !== undefined || String(args.ref).startsWith("visual:"))) {
    throw new Error("AGENT_INVALID_ARGUMENT");
  }
  // Never turn an unverified region click into a click on the whole image.
  if (args.ocrBlock !== undefined) throw new Error("AGENT_OCR_EVIDENCE_REQUIRED");
  if (args.visualTarget !== undefined || [args.ref, args.toRef].some(ref => String(ref).startsWith("visual:"))) {
    throw new Error("AGENT_VISUAL_EVIDENCE_REQUIRED");
  }
}

function navigationUrl(input: unknown): string {
  if (typeof input !== "string" || /[\u0000-\u001f\u007f]/.test(input) || !URL.canParse(input)) {
    throw new Error("AGENT_INVALID_ARGUMENT");
  }
  const url = new URL(input);
  if (!["http:", "https:"].includes(url.protocol) || !url.hostname || url.username || url.password) {
    throw new Error("AGENT_INVALID_ARGUMENT");
  }
  return url.href;
}

/** Independent MCP implementation over the filtered Web DOM and ordinary browser input. */
export class WebAgentClient {
  constructor(
    private readonly getPage: () => Promise<Page>,
    private readonly origin: string,
    private readonly frameSelector = "#rbi-frame",
    private readonly timeoutMs = 15_000
  ) {}

  async call(definition: WebAgentToolDefinition, args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult> {
    try {
      signal?.throwIfAborted();
      const name = definition.name;
      validateArguments(name, args);
      if (name === "sleep") {
        const requestedMs = Number(args.milliseconds ?? 1000);
        const started = performance.now();
        await delay(requestedMs, undefined, { signal });
        return this.text({
          action: name, requestedMs, elapsedMs: Math.round(performance.now() - started),
          nextInstruction: "Observe the current page again; waiting alone does not prove any change."
        });
      }
      const page = await this.getPage();
      if (new URL(page.url()).origin !== new URL(this.origin).origin) {
        throw new Error("SA2_WEB_SHELL_REQUIRED");
      }
      const frame = await this.frame(page);
      signal?.throwIfAborted();
      if (name === "get_page_url") {
        const url = await readPageUrl(page, new URL(this.origin).origin, this.timeoutMs, signal);
        if (frame.isDetached()) throw new Error("AGENT_PAGE_CHANGED");
        return this.text({ url });
      }
      if (name === "screenshot") {
        const data = await captureWebScreenshot(page, frame, args, this.timeoutMs, signal);
        return { content: [{ type: "image", data, mimeType: "image/png" }] };
      }
      if (name.startsWith("page_") || ["snapshot", "dom"].includes(name)) {
        const value = await frame.evaluate(({ name, args }) => {
          const runtime = (window as unknown as Record<symbol, PageRuntime>)[Symbol.for("@sa2web/mcp/page-runtime")];
          return runtime.read(name, args);
        }, { name, args });
        signal?.throwIfAborted();
        return this.text(value, !!value && typeof value === "object" && "error" in value);
      }
      if (name !== "press_key" && name !== "canvas_capture") {
        await frame.evaluate(() => {
          const runtime = (window as unknown as Record<symbol, PageRuntime>)[Symbol.for("@sa2web/mcp/page-runtime")];
          runtime.resetKeyboardTarget();
        });
      }
      return await this.act(page, frame, name, args, signal);
    } catch (cause) {
      // Playwright errors may contain field values. Return only known codes, never the call log.
      const message = cause instanceof Error ? cause.message : "";
      const code = signal?.aborted ? "AGENT_CANCELLED" : message.match(/\b(?:AGENT|SA2|DLP)_[A-Z_]+\b/)?.[0] ?? "SA2_WEB_TOOL_INTERRUPTED";
      if (definition.name === "get_page_url") {
        return this.text({ error: code, instruction: "No URL was returned. Do not infer or reconstruct a protected address." }, true);
      }
      if (code === "AGENT_SEARCH_REQUIRES_ENTER") {
        return this.text({
          error: code, execution: "not-dispatched", fieldRef: args.ref,
          instruction: "This single-field form has no submit button. Verify or fill the intended query with input, then use press_key Enter on the same field for an authorized search."
        }, true);
      }
      return this.text({
        error: code,
        instruction: "Observe the current page before retrying. An input or action may already have been dispatched; never replay an unconfirmed submission."
      }, true);
    }
  }

  private async frame(page: Page): Promise<Frame> {
    // Navigation can replace the whole iframe while its previous document is still visible.
    const ready = page.locator(':not([data-sa-main-loading="true"], [aria-busy="true"], .rbi-document-obsolete)');
    const element = await page.locator(this.frameSelector).and(ready).elementHandle({ timeout: this.timeoutMs });
    if (!element) throw new Error("AGENT_WEB_PAGE_NOT_READY");
    let frame: Frame | null;
    try { frame = await element.contentFrame(); } finally { await element.dispose(); }
    if (!frame) throw new Error("AGENT_WEB_PAGE_NOT_READY");
    const installed = await frame.evaluate(() => !!(window as unknown as Record<symbol, unknown>)[Symbol.for("@sa2web/mcp/page-runtime")]);
    if (!installed) {
      readerSource ??= readFile(new URL("./page-runtime.bundle.js", import.meta.url), "utf8");
      await frame.evaluate(await readerSource);
    }
    return frame;
  }

  private async target(frame: Frame, name: string, args: Record<string, unknown>): Promise<ElementHandle<Element>> {
    const handle = await frame.evaluateHandle(({ name, args }) => {
      const runtime = (window as unknown as Record<symbol, PageRuntime>)[Symbol.for("@sa2web/mcp/page-runtime")];
      return runtime.prepare(name, args);
    }, { name, args });
    const element = handle.asElement();
    if (!element) { await handle.dispose(); throw new Error("AGENT_STALE_REF_TAKE_SNAPSHOT"); }
    const owner = await element.ownerFrame();
    if (owner && owner !== frame) {
      // Native input must use the element's execution context, not its parent mirror's context.
      const ref = await element.getAttribute("ref");
      if (!ref) {
        await element.dispose();
        throw new Error("AGENT_STALE_REF_TAKE_SNAPSHOT");
      }
      const adopted = await owner.evaluateHandle(ref => {
        const scopes: Array<Document | ShadowRoot> = [document];
        for (const scope of scopes) {
          const element = scope.querySelector(`[ref="${CSS.escape(ref)}"]`);
          if (element) return element;
          for (const candidate of scope.querySelectorAll("*")) if (candidate.shadowRoot) scopes.push(candidate.shadowRoot);
        }
        throw new Error("AGENT_STALE_REF_TAKE_SNAPSHOT");
      }, ref).finally(() => element.dispose());
      const target = adopted.asElement();
      if (!target) { await adopted.dispose(); throw new Error("AGENT_STALE_REF_TAKE_SNAPSHOT"); }
      return target;
    }
    return element;
  }

  private async act(page: Page, frame: Frame, name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult> {
    const check = () => signal?.throwIfAborted();
    check();
    if (name === "go_url") {
      const url = navigationUrl(args.url);
      const address = page.locator("#url-bar");
      if (!await address.isEditable({ timeout: this.timeoutMs })) throw new Error("AGENT_NAVIGATION_UNAVAILABLE");
      check();
      await address.fill(url, { timeout: this.timeoutMs });
      check();
      if (await address.inputValue() !== url) throw new Error("AGENT_NAVIGATION_CHANGED");
      await address.press("Enter", { timeout: this.timeoutMs });
      return this.receipt(name);
    }
    if (["back", "forward", "reload"].includes(name)) {
      const button = page.locator("#btn-" + name);
      if (!await button.isEnabled({ timeout: this.timeoutMs })) throw new Error("AGENT_NAVIGATION_UNAVAILABLE");
      check();
      await button.click({ timeout: this.timeoutMs });
      return this.receipt(name);
    }
    if (name === "move_mouse" && args.ref === undefined) {
      if (typeof args.x !== "number" || typeof args.y !== "number") throw new Error("AGENT_INVALID_ARGUMENT");
      const handle = await frame.evaluateHandle(({ x, y }) => {
        const element = document.elementFromPoint(x, y);
        const runtime = (window as unknown as Record<symbol, PageRuntime>)[Symbol.for("@sa2web/mcp/page-runtime")];
        if (!element || runtime.excluded(element)) throw new Error("AGENT_ELEMENT_NOT_VISIBLE");
        return element;
      }, { x: args.x, y: args.y });
      const element = handle.asElement();
      try {
        if (!element) throw new Error("AGENT_ELEMENT_NOT_VISIBLE");
        // Convert frame CSS coordinates into Playwright's main-page coordinate space.
        const box = await element.boundingBox();
        const local = await element.evaluate(element => {
          const rect = element.getBoundingClientRect();
          return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
        });
        if (!box || !local.width || !local.height) throw new Error("AGENT_ELEMENT_NOT_VISIBLE");
        check();
        await page.mouse.move(box.x + (args.x - local.x) * box.width / local.width, box.y + (args.y - local.y) * box.height / local.height);
        return this.receipt(name);
      } finally { await handle.dispose(); }
    }
    const element = await this.target(frame, name, args);
    try {
      check();
      switch (name) {
        case "canvas_capture": {
          const image = await element.evaluate(element => {
            if (element.tagName !== "CANVAS") throw new Error("AGENT_CANVAS_REQUIRED");
            const canvas = element as HTMLCanvasElement;
            if (!canvas.width || !canvas.height || canvas.width * canvas.height > 16_000_000) throw new Error("AGENT_CANVAS_SIZE_INVALID");
            return canvas.toDataURL("image/png").split(",")[1];
          });
          return { content: [{ type: "image", data: image, mimeType: "image/png" }] };
        }
        case "click": {
          const canvas = await element.evaluate(node => node.tagName === "CANVAS");
          check();
          await element.click({ timeout: this.timeoutMs });
          if (canvas) {
            await frame.evaluate(node => {
              const runtime = (window as unknown as Record<symbol, PageRuntime>)[Symbol.for("@sa2web/mcp/page-runtime")];
              runtime.rememberCanvas(node);
            }, element);
          }
          break;
        }
        case "input":
        case "paste":
          await this.input(element, String(args.text), name === "input" && args.replace !== false, signal);
          await frame.evaluate(node => {
            const runtime = (window as unknown as Record<symbol, PageRuntime>)[Symbol.for("@sa2web/mcp/page-runtime")];
            runtime.rememberEdit(node);
          }, element);
          break;
        case "press_key":
          if (await element.evaluate(node => node.tagName === "CANVAS")) {
            check();
            await frame.evaluate(({ element, key }) => {
              const runtime = (window as unknown as Record<symbol, PageRuntime>)[Symbol.for("@sa2web/mcp/page-runtime")];
              runtime.pressCanvasKey(element, key);
            }, { element, key: String(args.key) });
            return this.text({
              action: name, targetRole: "canvas", targetRef: args.ref, key: args.key,
              status: "dispatched", keyDispatched: true, verification: "reobserve-page"
            });
          }
          check();
          await element.press(String(args.key), { timeout: this.timeoutMs });
          break;
        case "search": {
          // Validate both identities and their association before mutating either field.
          const submit = await this.target(frame, "click", { ref: args.submitRef });
          try {
            if (args.text !== undefined) await this.input(element, String(args.text), true, signal);
            check();
            await submit.click({ timeout: this.timeoutMs });
          } finally { await submit.dispose(); }
          break;
        }
        case "set_checked": {
          const state = await element.evaluate(element => ({
            role: element.getAttribute("role"), type: (element as HTMLInputElement).type,
            checked: element.matches("input[type=checkbox],input[type=radio]") ? (element as HTMLInputElement).checked : element.getAttribute("aria-checked")
          }));
          if (state.type === "radio" && args.checked === false) throw new Error("AGENT_RADIO_REQUIRES_SELECTION");
          if (["checkbox", "radio"].includes(state.type)) {
            await element.setChecked(Boolean(args.checked), { timeout: this.timeoutMs });
          } else {
            if (!["checkbox", "switch", "radio", "menuitemcheckbox", "menuitemradio"].includes(state.role ?? "")) throw new Error("AGENT_CHECKABLE_REQUIRED");
            if (["radio", "menuitemradio"].includes(state.role ?? "") && args.checked === false) throw new Error("AGENT_RADIO_REQUIRES_SELECTION");
            if (state.checked !== String(args.checked)) await element.click({ timeout: this.timeoutMs });
            const actual = await element.getAttribute("aria-checked");
            if (actual !== String(args.checked)) throw new Error("AGENT_CHECK_STATE_NOT_CONFIRMED");
          }
          break;
        }
        case "select_option":
          if (!Number.isInteger(args.optionIndex)) throw new Error("AGENT_INVALID_ARGUMENT");
          await element.selectOption({ index: Number(args.optionIndex) }, { timeout: this.timeoutMs });
          break;
        case "move_mouse":
          if (args.x !== undefined || args.y !== undefined) throw new Error("AGENT_INVALID_ARGUMENT");
          await element.hover({ timeout: this.timeoutMs });
          break;
        case "scroll":
          return await this.scroll(element, args, signal);
        case "drag":
          await this.drag(page, frame, element, args, signal);
          break;
        default:
          throw new Error("AGENT_UNKNOWN_TOOL");
      }
      check();
      return this.receipt(name);
    } finally { await element.dispose(); }
  }

  private async input(element: ElementHandle<Element>, text: string, replace: boolean, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const richEditor = await element.evaluate(element => (element as HTMLElement).isContentEditable);
    if (richEditor) {
      // Send the selection and keystrokes through the normal RBI event transport.
      // Replacing rich-editor DOM with fill() alone need not update the remote selection.
      await element.focus();
      if (replace) await element.press("ControlOrMeta+A", { timeout: this.timeoutMs });
      signal?.throwIfAborted();
      await element.type(text, { timeout: this.timeoutMs });
    } else if (replace) await element.fill(text, { timeout: this.timeoutMs });
    else {
      await element.focus();
      signal?.throwIfAborted();
      await element.type(text, { timeout: this.timeoutMs });
    }
    signal?.throwIfAborted();
  }

  private async scroll(element: ElementHandle<Element>, args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult> {
    signal?.throwIfAborted();
    if (args.intoView && args.ref) {
      await element.evaluate(node => node.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }));
      await delay(200, undefined, { signal });
      return this.text({ action: "scroll", intoView: true, verification: "reobserve-target" });
    }
    // Mirror AgentDomTools: send the wheel to the owning scrollport. If Web
    // consumes it, applying the default movement too would scroll twice.
    const scroll = await element.evaluate((node, { x, y }) => {
      const before = { x: node.scrollLeft, y: node.scrollTop };
      const wheel = new WheelEvent("wheel", {
        bubbles: true, cancelable: true, deltaX: x, deltaY: y, clientX: 100, clientY: 100
      });
      if (node.dispatchEvent(wheel)) node.scrollBy({ left: x, top: y, behavior: "instant" });
      const after = { x: node.scrollLeft, y: node.scrollTop };
      return { before, after };
    }, { x: Number(args.x ?? 0), y: Number(args.y) });
    const effectObserved = scroll.before.x !== scroll.after.x || scroll.before.y !== scroll.after.y;
    return this.text({ action: "scroll", scroll, effectObserved, verification: "scroll-position" });
  }

  private async drag(page: Page, frame: Frame, source: ElementHandle<Element>, args: Record<string, unknown>, signal?: AbortSignal): Promise<void> {
    const target = args.toRef ? await this.target(frame, "move_mouse", { ref: args.toRef, expectedName: args.toExpectedName }) : undefined;
    let pressed = false;
    try {
      // Inspect both endpoints before scrolling or pressing the mouse.
      const start = await source.boundingBox();
      const end = target ? await target.boundingBox() : undefined;
      if (!start || target && !end) throw new Error("AGENT_ELEMENT_NOT_VISIBLE");
      const x = start.x + start.width / 2, y = start.y + start.height / 2;
      signal?.throwIfAborted();
      await page.mouse.move(x, y);
      signal?.throwIfAborted();
      await page.mouse.down();
      pressed = true;
      if (args.holdMs) await delay(Number(args.holdMs), undefined, { signal });
      const finishX = end ? end.x + end.width / 2 : x + (Number(args.dx) || 0);
      const finishY = end ? end.y + end.height / 2 : y + (Number(args.dy) || 0);
      for (let step = 1; step <= 12; step++) {
        signal?.throwIfAborted();
        await page.mouse.move(x + (finishX - x) * step / 12, y + (finishY - y) * step / 12);
      }
    } finally {
      if (pressed) await page.mouse.up();
      await target?.dispose();
    }
  }

  private receipt(action: string): ToolResult {
    return this.text({ action, status: "dispatched", verification: "reobserve-page", instruction: "Read a fresh page observation and verify the result before claiming success." });
  }

  private text(value: unknown, isError = false): ToolResult {
    return { content: [{ type: "text", text: JSON.stringify(value) }], ...(isError ? { isError: true } : {}) };
  }
}
