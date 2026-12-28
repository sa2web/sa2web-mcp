import type { Page } from "playwright";

/** The toolbar only advertises a policy bit. The URL itself must come from
 * the Engine after authorization, never from a draft or a navigation parameter. */
export async function readPageUrl(page: Page, origin: string, timeoutMs: number, signal?: AbortSignal): Promise<string> {
  const controller = await page.evaluateHandle(() => new AbortController());
  const cancel = () => {
    // Navigation can destroy the context while cancellation is in flight.
    void controller.evaluate(value => value.abort()).catch(() => undefined);
  };
  try {
    signal?.throwIfAborted();
    signal?.addEventListener("abort", cancel, { once: true });
    const result = await controller.evaluate(async (controller, { origin, timeoutMs }) => {
      const input = document.querySelector<HTMLInputElement>("#url-bar");
      if (location.origin !== origin || input?.dataset.saPageUrl !== "available") {
        throw new Error("AGENT_PAGE_URL_UNAVAILABLE");
      }
      const detail: { signal: AbortSignal; result?: Promise<{ url: string }> } = { signal: controller.signal };
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        input.dispatchEvent(new CustomEvent("sa-read-page-url", { detail }));
        if (!detail.result) throw new Error("AGENT_PAGE_URL_UNAVAILABLE");
        const aborted = new Promise<never>((_, reject) => {
          const timedOut = () => reject(new Error("AGENT_REQUEST_TIMEOUT"));
          if (controller.signal.aborted) timedOut();
          else controller.signal.addEventListener("abort", timedOut, { once: true });
        });
        const value = await Promise.race([detail.result, aborted]);
        if (!input.isConnected || input.dataset.saPageUrl !== "available" || typeof value?.url !== "string") {
          throw new Error("AGENT_PAGE_URL_UNAVAILABLE");
        }
        return value.url;
      } finally {
        clearTimeout(timer);
        controller.abort();
      }
    }, { origin, timeoutMs });
    signal?.throwIfAborted();
    if (!URL.canParse(result)) throw new Error("AGENT_PAGE_URL_UNAVAILABLE");
    const url = new URL(result);
    if (!["https:", "http:"].includes(url.protocol) || url.hostname === "__encrypt__.com") {
      throw new Error("AGENT_PAGE_URL_UNAVAILABLE");
    }
    url.username = "";
    url.password = "";
    return url.href;
  } finally {
    signal?.removeEventListener("abort", cancel);
    await controller.dispose();
  }
}

/** Refresh MCP discovery on a policy switch without launching a browser at tools/list. */
export async function watchPageUrlPolicy(page: Page, origin: string, update: (available: boolean) => void): Promise<void> {
  let revision = 0;
  const refresh = async () => {
    const current = ++revision;
    const available = await page.evaluate(origin => {
      if (location.origin !== origin) return false;
      return document.querySelector<HTMLElement>("#url-bar")?.dataset.saPageUrl === "available";
    }, origin).catch(() => false);
    if (current === revision) update(available);
  };
  await page.exposeBinding("__sa2PageUrlPolicyChanged", ({ frame }) => {
    if (frame === page.mainFrame() && new URL(frame.url()).origin === origin) return refresh();
  });
  const listen = (origin: string) => {
    if (window !== window.top || location.origin !== origin) return;
    const shell = window as Window & { __sa2PageUrlPolicyChanged?: () => Promise<void> };
    window.addEventListener("sa-page-url-policy", () => void shell.__sa2PageUrlPolicyChanged?.());
  };
  await page.addInitScript(listen, origin);
  await page.evaluate(listen, origin);
  page.on("domcontentloaded", refresh);
  page.once("close", () => {
    revision++;
    page.off("domcontentloaded", refresh);
    update(true);
  });
  if (page.url() !== "about:blank") await refresh();
}
