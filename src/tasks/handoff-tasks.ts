import { z } from "zod";
import type { Sa2ChatClient } from "../api/sa2-chat-client.js";
import type { HandoffBrowserContext } from "../browser/handoff-context.js";
import { handoffInputSchema } from "../tools/handoff.js";

const handoffStateSchema = z.object({
  requestId: z.string().uuid(),
  status: z.enum(["pending", "completed", "cancelled", "expired"]),
  createdAtMs: z.number().int().nonnegative(),
  updatedAtMs: z.number().int().nonnegative()
}).passthrough();

export type HandoffState = z.infer<typeof handoffStateSchema>;
export type HandoffToolResult = {
  content: Array<{ type: "text"; text: string }>;
  isError: boolean;
};

export type HandoffTask = {
  taskId: string;
  status: "working" | "completed" | "cancelled";
  statusMessage: string;
  createdAt: string;
  lastUpdatedAt: string;
  ttlMs: null;
  pollIntervalMs: number;
  result?: HandoffToolResult & { resultType: "complete" };
};

/** The Chat request is the durable task store. Never authorize using an in-memory task ID list. */
export class HandoffTasks {
  constructor(
    private readonly client: Pick<Sa2ChatClient, "call">,
    private readonly readBrowserContext: () => Promise<HandoffBrowserContext>,
    private readonly invalidateBrowserRefs: () => void
  ) {}

  async create(input: unknown): Promise<HandoffState> {
    const args = handoffInputSchema.parse(input);
    const context = await this.readBrowserContext();
    return this.readState(await this.client.call("requests/handoff", { ...args, ...context }));
  }

  async get(taskId: string): Promise<HandoffState> {
    return this.readState(await this.client.call(`requests/${taskId}`), taskId);
  }

  async wait(taskId: string): Promise<HandoffState> {
    return this.readState(await this.client.call(`requests/${taskId}/wait?seconds=20`, undefined, 30_000), taskId);
  }

  async cancel(taskId: string): Promise<HandoffState> {
    const current = await this.get(taskId);
    // A completion racing cancellation remains a completion; the backend is authoritative.
    if (current.status !== "pending") return current;
    try {
      return this.readState(await this.client.call(`requests/${taskId}/cancel`, {}), taskId);
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("SA2 Chat HTTP 409")) return this.get(taskId);
      throw error;
    }
  }

  toolResult(state: HandoffState): HandoffToolResult {
    return {
      content: [{ type: "text", text: JSON.stringify(state, null, 2) }],
      isError: state.status !== "completed"
    };
  }

  describe(state: HandoffState): HandoffTask {
    const task: HandoffTask = {
      taskId: state.requestId,
      // Chat is an external human workflow, not a client elicitation/inputRequests exchange.
      status: state.status === "pending" ? "working" : state.status === "cancelled" ? "cancelled" : "completed",
      statusMessage: {
        pending: "Waiting for a human to complete the Chat assistance card. Keep this browser task paused.",
        completed: "Human assistance completed. Read a fresh browser snapshot before continuing.",
        cancelled: "Human assistance was cancelled. Do not continue this browser task.",
        expired: "Human assistance expired. Do not continue this browser task."
      }[state.status],
      createdAt: new Date(state.createdAtMs).toISOString(),
      lastUpdatedAt: new Date(state.updatedAtMs).toISOString(),
      // No additional task TTL. Chat message retention and current permissions still apply.
      ttlMs: null,
      pollIntervalMs: 5000
    };
    if (task.status === "completed") task.result = { resultType: "complete", ...this.toolResult(state) };
    return task;
  }

  private readState(value: unknown, expectedId?: string): HandoffState {
    const state = handoffStateSchema.parse(value);
    if (expectedId && state.requestId !== expectedId) throw new Error("Human assistance task ID mismatch.");
    if (state.status === "completed") this.invalidateBrowserRefs();
    return state;
  }
}
