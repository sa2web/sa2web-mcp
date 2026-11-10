import type { APIRequestContext } from "playwright";

type ChatPath = "targets" | "messages" | "requests/handoff" | `requests/${string}`;

/** Uses the browser context's cookie jar without navigating the RBI page. */
export class Sa2ChatClient {
  constructor(
    private readonly origin: string,
    private readonly getRequest: () => Promise<APIRequestContext>,
    private readonly recoverLogin: () => Promise<void>,
    private readonly timeoutMs = 15_000
  ) {}

  async call(path: ChatPath, body?: unknown, timeoutMs = this.timeoutMs): Promise<unknown> {
    const request = await this.getRequest();
    const url = new URL(`/api/v1/chat/agent/${path}`, this.origin).toString();
    const send = async () => {
      const response = await request
        .fetch(url, {
          method: body === undefined ? "GET" : "POST",
          data: body,
          headers: { Origin: new URL(this.origin).origin },
          timeout: timeoutMs,
          maxRedirects: 0
        })
        .catch(() => {
          // Playwright errors can include request headers. Do not expose them to the caller.
          if (path === "requests/handoff") {
            throw new Error("SA2 human assistance transport failed. Retry only with the same requestKey and arguments.");
          }
          if (path.startsWith("requests/")) {
            throw new Error("SA2 human assistance transport failed. Keep the browser task paused and query the request again.");
          }
          throw new Error(
            "SA2 Chat transport failed; delivery may be unknown. " +
              "Retry only with the same clientMessageId and payload."
          );
        });
      try {
        const status = response.status();
        const data: unknown = await response.json().catch(() => undefined);
        return { status, data };
      } finally {
        await response.dispose();
      }
    };
    let result = await send();
    // Only retry an explicit authentication rejection, never an ambiguous write failure.
    if (result.status === 401) {
      await this.recoverLogin();
      result = await send();
    }
    if (result.status < 200 || result.status >= 300 || result.data === undefined) {
      const message =
        result.data && typeof result.data === "object" && "message" in result.data
          ? String(result.data.message)
          : "";
      const code = /^(AGENT|CHAT)_[A-Z_]+$/.test(message) ? ` ${message}` : "";
      throw new Error(`SA2 Chat HTTP ${result.status}${code}`);
    }
    return result.data;
  }
}
