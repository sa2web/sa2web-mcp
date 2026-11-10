import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Sa2ChatClient } from "../api/sa2-chat-client.js";
import type { HandoffBrowserContext } from "../browser/handoff-context.js";
import { communicationTargetSchema } from "./communication.js";

export const handoffInputShape = {
  requestKey: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/).describe("Stable idempotency key for this request, e.g. a UUID."),
  reason: z.string().min(1).refine(value => [...value].length <= 2000, "Maximum 2000 Unicode code points."),
  target: communicationTargetSchema.optional().describe("An allowed human USER or GROUP. Omit to use the default assistance route."),
  timeoutSeconds: z.number().int().min(30).max(86400).default(600)
};

export const handoffInputSchema = z.object(handoffInputShape);

export function registerHandoffTools(
  server: McpServer,
  client: Sa2ChatClient,
  readBrowserContext: () => Promise<HandoffBrowserContext>,
  invalidateBrowserRefs: () => void
): void {
  function result(data: unknown) {
    if (data && typeof data === "object" && "status" in data && data.status === "completed") {
      invalidateBrowserRefs();
    }
    return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
  }

  server.tool(
    "sa2_request_handoff",
    "Request human help in the current RBI browser, for example to solve a CAPTCHA. " +
      "Creates a Chat card with a shared browser entry and a human-only completion button. " +
      "Pause this browser task while status is pending. This does not lock browser control or approve sensitive actions. " +
      "Reuse requestKey and the same arguments on retries. Do not infer completion from ordinary chat messages. With negotiated Tasks support, receive a task handle and observe its final result through the host.",
    handoffInputShape,
    async args => {
      const browserContext = await readBrowserContext();
      return result(await client.call("requests/handoff", { ...args, ...browserContext }));
    }
  );

  const requestId = z.string().uuid().describe("requestId returned by sa2_request_handoff.");
  server.tool(
    "sa2_request_get",
    "Get a human assistance request. Only status=completed allows resuming this task. " +
      "Read a fresh browser snapshot and verify the page before continuing; human completion is not an operation approval.",
    { requestId },
    async args => result(await client.call(`requests/${args.requestId}`))
  );

  server.tool(
    "sa2_request_wait",
    "Wait up to 25 seconds for a human assistance request to leave pending. " +
      "Returns the latest authorized state; pending is not completion. A Runner may repeat this bounded wait " +
      "without invoking the model. Re-read the browser after completed; never resume automatically after expired or cancelled.",
    { requestId, seconds: z.number().int().min(1).max(25).default(20) },
    async args => result(await client.call(`requests/${args.requestId}/wait?seconds=${args.seconds}`, undefined, (args.seconds + 10) * 1000))
  );

  server.tool(
    "sa2_request_cancel",
    "Cancel your pending human assistance request. Cancelling does not close or lock the shared browser.",
    { requestId },
    async args => result(await client.call(`requests/${args.requestId}/cancel`, {}))
  );
}
