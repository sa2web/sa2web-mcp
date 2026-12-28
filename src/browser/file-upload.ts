import type { ElementHandle, Locator, Page, Request } from "playwright";

interface UploadTarget {
  wid: string;
  cid: string;
}

// ChangeEventProcessor uses the mirror registry for the last two path components.
// The visible ref and a browser_snapshot ref are both different from the wire IDs.
async function readUploadTarget(input: ElementHandle): Promise<UploadTarget> {
  return input.evaluate(element => {
    if (!(element instanceof HTMLInputElement) || element.type !== "file" || element.disabled) {
      throw new Error("An enabled file input is required.");
    }
    const view: (Window & {
      __reg__?: { getWidAndCid(node: Element): Partial<UploadTarget> };
    }) | null = element.ownerDocument.defaultView;
    const target = view?.__reg__?.getWidAndCid(element);
    if (!target?.wid || !target.cid) throw new Error("RBI file input is not registered.");
    return { wid: target.wid, cid: target.cid };
  });
}

function matchesUpload(request: Request, target: UploadTarget): boolean {
  if (request.method() !== "POST" || request.resourceType() !== "xhr") return false;
  const path = new URL(request.url()).pathname;
  const match = /\/upload\/[^/]+\/[^/]+\/([^/]+)\/([^/]+)$/.exec(path);
  return match?.[1] === target.wid && match[2] === target.cid;
}

async function checkEngineResponse(request: Request): Promise<void> {
  const response = await request.response();
  if (!response) throw new Error("RBI_UPLOAD_FAILED: No response from the Engine.");
  const body: unknown = await response.json().catch(() => null);
  const state = body && typeof body === "object" && "state" in body ? body.state : undefined;
  if (state === "blocked") throw new Error("RBI_UPLOAD_BLOCKED: Upload blocked by Engine policy.");
  if (!response.ok() || state !== "success") {
    // Engine errors can contain local paths. Never forward the raw response to the model.
    throw new Error(`RBI_UPLOAD_FAILED: Engine did not confirm upload (HTTP ${response.status()}).`);
  }
}

const pendingUploads = new WeakMap<Page, Set<string>>();

/** Observe the POST from this selection, including when a previous POST finishes late. */
export async function uploadFiles(locator: Locator, paths: string[], timeoutMs: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  const input = await locator.elementHandle({ timeout: timeoutMs });
  if (!input) throw new Error("RBI file input was not found.");
  try {
    const target = await readUploadTarget(input);
    const page = locator.page();
    const pending = pendingUploads.get(page) ?? new Set<string>();
    const key = JSON.stringify([target.wid, target.cid]);
    if (pending.has(key)) throw new Error("An upload to this input is already pending.");
    pendingUploads.set(page, pending);
    pending.add(key);
    try {
      // Chromium skips change when selecting the same path twice. Reset only
      // the local mirror value without sending a second change to the Engine.
      await input.evaluate(element => {
        if (element instanceof HTMLInputElement && element.type === "file") element.value = "";
      });
      await selectAndConfirm(page, input, target, paths, timeoutMs, signal);
    } finally {
      pending.delete(key);
    }
  } finally {
    await input.dispose();
  }
}

async function selectAndConfirm(
  page: Page, input: ElementHandle, target: UploadTarget, paths: string[], timeoutMs: number, signal: AbortSignal
): Promise<void> {
  signal.throwIfAborted();
  let cleanup: () => void;
  const confirmed = new Promise<void>((resolve, reject) => {
    const onRequest = (request: Request) => {
      if (!matchesUpload(request, target)) return;
      page.off("request", onRequest);
      checkEngineResponse(request).then(resolve, reject);
    };
    const cancel = () => reject(new Error("RBI_UPLOAD_CANCELLED"));
    const closed = () => reject(new Error("RBI_UPLOAD_FAILED: Browser page closed."));
    const dialog = () => reject(new Error("RBI upload unconfirmed. Call browser_handle_dialog to resolve the dialog."));
    const timer = setTimeout(() => reject(new Error("RBI_UPLOAD_TIMEOUT: Engine confirmation timed out.")), timeoutMs);
    page.on("request", onRequest);
    signal.addEventListener("abort", cancel, { once: true });
    page.once("close", closed);
    page.once("dialog", dialog);
    cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      page.off("close", closed);
      page.off("dialog", dialog);
      page.off("request", onRequest);
    };
  });
  await Promise.all([input.setInputFiles(paths, { timeout: timeoutMs }), confirmed]).finally(() => cleanup());
}
