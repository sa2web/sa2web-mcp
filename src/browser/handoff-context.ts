import type { Page } from "playwright";

export type HandoffBrowserContext = { windowId: string; ownerProof: string };

/** Reuses the trusted RBI ↔ Chat bridge without navigating either page or exposing credentials. */
export async function readHandoffBrowserContext(page: Page): Promise<HandoffBrowserContext> {
  const element = await page.waitForSelector("#sa-chat-frame", { state: "attached", timeout: 5000 });
  const chatFrame = await element?.contentFrame();
  if (!chatFrame) throw new Error("Open an RBI target with Chat enabled before requesting human assistance.");

  return chatFrame.evaluate(() => new Promise<HandoffBrowserContext>((resolve, reject) => {
    const parentOrigin = new URL(location.href).searchParams.get("parentOrigin") || location.origin;
    const timer = setTimeout(() => {
      window.removeEventListener("message", receive);
      reject(new Error("RBI browser context is unavailable. Reconnect the browser and retry with the same requestKey."));
    }, 5000);

    function receive(event: MessageEvent) {
      if (event.source !== window.parent || event.origin !== parentOrigin) return;
      const data = event.data;
      if (data?.type !== "sa.chat.shared-context") return;
      clearTimeout(timer);
      window.removeEventListener("message", receive);
      if (!data.connected || data.shared || !/^[0-9a-f]{32}$/i.test(data.winId || "") || !data.ownerProof) {
        reject(new Error("Human assistance must be requested from the connected original RBI window."));
        return;
      }
      resolve({ windowId: data.winId, ownerProof: data.ownerProof });
    }

    window.addEventListener("message", receive);
    window.parent.postMessage({ type: "sa.chat.ready" }, parentOrigin);
  }));
}
