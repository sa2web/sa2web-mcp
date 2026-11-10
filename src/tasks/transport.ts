import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { Transport, TransportSendOptions } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage, JSONRPCRequest, MessageExtraInfo, RequestId } from "@modelcontextprotocol/sdk/types.js";
import { SUPPORTED_PROTOCOL_VERSIONS } from "@modelcontextprotocol/sdk/types.js";
import { HandoffTasks, type HandoffState, type HandoffTask } from "./handoff-tasks.js";

const protocolVersion = "2026-07-28";
const tasksExtension = "io.modelcontextprotocol/tasks";
const subscriptionIdKey = "io.modelcontextprotocol/subscriptionId";
const taskIdSchema = z.string().uuid();
const taskParamsSchema = z.object({ taskId: taskIdSchema });
const listenParamsSchema = z.object({
  notifications: z.object({ taskIds: z.array(taskIdSchema).max(32).default([]) })
});

type PendingRequest = { method: string; modern: boolean };
type Subscription = { id: RequestId; taskIds: string[]; abort: AbortController };

class TaskProtocolError extends Error {
  constructor(readonly code: number, message: string, readonly data?: Record<string, unknown>) {
    super(message);
  }
}

/**
 * Stdio compatibility boundary for the 2026 Tasks extension and 2025 experimental Tasks.
 * The installed SDK handles normal tools; this adapter owns only task lifecycle messages.
 * No SDK private members, message rewriting of tool arguments, or volatile task storage.
 */
export class HandoffTaskTransport implements Transport {
  onclose?: Transport["onclose"];
  onerror?: Transport["onerror"];
  onmessage?: Transport["onmessage"];

  private closed = false;
  private readonly forwarded = new Map<RequestId, PendingRequest>();
  private readonly subscriptions = new Map<RequestId, Subscription>();
  private readonly legacyWatches = new Map<string, AbortController>();
  private readonly resultWaits = new Map<RequestId, AbortController>();

  constructor(private readonly transport: Transport, private readonly tasks: HandoffTasks) {}

  async start(): Promise<void> {
    this.transport.onmessage = (message, extra) => {
      void this.receive(message, extra).catch(() => {
        this.onerror?.(new Error("Human assistance protocol transport failed."));
      });
    };
    this.transport.onerror = error => this.onerror?.(error);
    this.transport.onclose = () => {
      this.stop();
      this.onclose?.();
    };
    await this.transport.start();
  }

  async send(message: JSONRPCMessage, options?: TransportSendOptions): Promise<void> {
    if ("id" in message && message.id !== undefined && !("method" in message)) {
      const request = this.forwarded.get(message.id);
      this.forwarded.delete(message.id);
      if (request && "result" in message) {
        const result = message.result as Record<string, unknown>;
        if (request.method === "initialize") {
          result.capabilities = {
            ...(result.capabilities as object),
            tasks: { requests: { tools: { call: {} } }, cancel: {} }
          };
        }
        if (request.method === "tools/list" && !request.modern) {
          const tools = result.tools as Array<{ name: string; execution?: unknown }>;
          for (const tool of tools) {
            if (tool.name === "sa2_request_handoff") tool.execution = { taskSupport: "optional" };
          }
        }
        if (request.modern) {
          result.resultType = "complete";
          if (request.method === "tools/list") {
            result.ttlMs = 0;
            result.cacheScope = "private";
          }
        }
      }
    }
    await this.transport.send(message, options);
  }

  async close(): Promise<void> {
    for (const subscription of [...this.subscriptions.values()]) {
      await this.endSubscription(subscription);
    }
    this.stop();
    await this.transport.close();
  }

  private stop(): void {
    this.closed = true;
    for (const subscription of this.subscriptions.values()) subscription.abort.abort();
    for (const abort of this.legacyWatches.values()) abort.abort();
    for (const abort of this.resultWaits.values()) abort.abort();
    this.subscriptions.clear();
    this.legacyWatches.clear();
    this.resultWaits.clear();
    this.forwarded.clear();
  }

  private isModern(request: JSONRPCRequest): boolean {
    return request.params?._meta?.["io.modelcontextprotocol/protocolVersion"] === protocolVersion;
  }

  private hasTasksCapability(request: JSONRPCRequest): boolean {
    const capabilities = request.params?._meta?.["io.modelcontextprotocol/clientCapabilities"];
    if (!capabilities || typeof capabilities !== "object") return false;
    const extensions = (capabilities as { extensions?: Record<string, unknown> }).extensions;
    const settings = extensions?.[tasksExtension];
    return !!settings && typeof settings === "object" && !Array.isArray(settings);
  }

  private requireTasksCapability(request: JSONRPCRequest): void {
    if (!this.hasTasksCapability(request)) {
      throw new TaskProtocolError(-32021, "Missing required client capability", {
        requiredCapabilities: { extensions: { [tasksExtension]: {} } }
      });
    }
  }

  private async receive(message: JSONRPCMessage, extra?: MessageExtraInfo): Promise<void> {
    if (!("method" in message)) {
      this.onmessage?.(message, extra);
      return;
    }
    if (!("id" in message)) {
      if (message.method === "notifications/cancelled") {
        const id = message.params?.requestId as RequestId;
        const subscription = this.subscriptions.get(id);
        if (subscription) {
          await this.endSubscription(subscription);
          return;
        }
        this.resultWaits.get(id)?.abort();
      }
      this.onmessage?.(message, extra);
      return;
    }
    try {
      const requestedVersion = message.params?._meta?.["io.modelcontextprotocol/protocolVersion"];
      if (requestedVersion && requestedVersion !== protocolVersion && !SUPPORTED_PROTOCOL_VERSIONS.includes(String(requestedVersion))) {
        throw new TaskProtocolError(-32602, "Unsupported MCP protocol version.");
      }
      const modern = this.isModern(message);
      if (message.method === "server/discover") {
        await this.reply(message.id, {
          resultType: "complete",
          ttlMs: 0,
          cacheScope: "private",
          _meta: { "io.modelcontextprotocol/serverInfo": { name: "sa2web-mcp", version: "0.1.0" } },
          supportedVersions: [protocolVersion, ...SUPPORTED_PROTOCOL_VERSIONS],
          capabilities: { tools: {}, extensions: { [tasksExtension]: {} } },
          instructions: "Human assistance supports durable Tasks. Subscribe to task IDs and return the final tool result to the original model session."
        });
        return;
      }
      if (message.method === "subscriptions/listen") {
        if (!modern) throw new TaskProtocolError(-32602, "subscriptions/listen requires protocol version 2026-07-28.");
        this.requireTasksCapability(message);
        await this.subscribe(message);
        return;
      }
      if (message.method.startsWith("tasks/")) {
        if (modern) this.requireTasksCapability(message);
        await this.handleTaskRequest(message, modern);
        return;
      }
      const toolCall = message.method === "tools/call";
      const taskRequested = toolCall && (modern ? this.hasTasksCapability(message) : !!message.params?.task);
      if (toolCall && message.params?.name === "sa2_request_handoff" && taskRequested) {
        if (!modern) z.object({ ttl: z.number().int().nonnegative().nullable().optional() }).parse(message.params?.task);
        const state = await this.tasks.create(message.params?.arguments);
        const task = this.tasks.describe(state);
        if (modern) {
          const { result: _result, ...seed } = task;
          await this.reply(message.id, { resultType: "task", ...seed });
        } else {
          await this.reply(message.id, { task: this.legacyTask(task) });
          this.watchLegacy(state.requestId);
        }
        return;
      }
      if (toolCall && !modern && message.params?.task) {
        throw new TaskProtocolError(-32602, "Task augmentation is supported only for sa2_request_handoff.");
      }
      this.forwarded.set(message.id, { method: message.method, modern });
      this.onmessage?.(message, extra);
    } catch (error) {
      await this.replyError(message.id, error);
    }
  }

  private async handleTaskRequest(request: JSONRPCRequest, modern: boolean): Promise<void> {
    const supportedMethods = modern
      ? ["tasks/get", "tasks/cancel", "tasks/update"]
      : ["tasks/get", "tasks/cancel", "tasks/result"];
    if (!supportedMethods.includes(request.method)) {
      throw new TaskProtocolError(-32601, "Method not supported by this Tasks revision.");
    }
    const { taskId } = taskParamsSchema.parse(request.params);
    switch (request.method) {
      case "tasks/get": {
        const task = this.tasks.describe(await this.tasks.get(taskId));
        await this.reply(request.id, modern ? { resultType: "complete", ...task } : this.legacyTask(task));
        return;
      }
      case "tasks/cancel": {
        const task = this.tasks.describe(await this.tasks.cancel(taskId));
        await this.reply(request.id, modern ? { resultType: "complete" } : this.legacyTask(task));
        return;
      }
      case "tasks/update":
        if (!modern) break;
        z.object({ inputResponses: z.record(z.unknown()) }).parse(request.params);
        await this.tasks.get(taskId);
        // No client inputRequests are issued. Unknown/satisfied inputResponses are ignored per spec.
        // In particular, this endpoint can never complete a human-only Chat card.
        await this.reply(request.id, { resultType: "complete" });
        return;
      case "tasks/result":
        if (modern) break;
        await this.waitForLegacyResult(request.id, taskId);
        return;
    }
    throw new TaskProtocolError(-32601, "Method not supported by this Tasks revision.");
  }

  private async subscribe(request: JSONRPCRequest): Promise<void> {
    const { notifications } = listenParamsSchema.parse(request.params);
    const taskIds = [...new Set(notifications.taskIds)];
    if (this.subscriptions.size >= 8 || this.activeWaits() + taskIds.length > 64 || this.subscriptions.has(request.id)) {
      throw new TaskProtocolError(-32600, "Too many active task subscriptions.");
    }
    const subscription: Subscription = { id: request.id, taskIds, abort: new AbortController() };
    // Reserve capacity before asynchronous authorization so concurrent listens cannot exceed the limit.
    this.subscriptions.set(request.id, subscription);
    try {
      // Authorize the entire set before acknowledging. Never echo inaccessible task IDs.
      for (const taskId of taskIds) await this.tasks.get(taskId);
      if (subscription.abort.signal.aborted || this.closed) return;
      await this.notify("notifications/subscriptions/acknowledged", {
        notifications: { taskIds }, _meta: { [subscriptionIdKey]: request.id }
      });
      for (const taskId of taskIds) void this.watchSubscription(subscription, taskId);
      // Keep this JSON-RPC request open until cancellation/disconnection, even after a terminal event.
    } catch (error) {
      subscription.abort.abort();
      this.subscriptions.delete(request.id);
      throw error;
    }
  }

  private async watchSubscription(subscription: Subscription, taskId: string): Promise<void> {
    try {
      await this.observe(taskId, subscription.abort.signal, async state => {
        await this.notify("notifications/tasks", {
          ...this.tasks.describe(state), _meta: { [subscriptionIdKey]: subscription.id }
        });
      });
    } catch (error) {
      if (subscription.abort.signal.aborted || this.closed) return;
      // Authorization or transport failures close the stream. Never push a cached completion.
      subscription.abort.abort();
      this.subscriptions.delete(subscription.id);
      await this.replyError(subscription.id, error).catch(() => undefined);
    }
  }

  private async endSubscription(subscription: Subscription): Promise<void> {
    subscription.abort.abort();
    this.subscriptions.delete(subscription.id);
    await this.reply(subscription.id, {
      resultType: "complete", _meta: { [subscriptionIdKey]: subscription.id }
    });
  }

  private watchLegacy(taskId: string): void {
    if (this.legacyWatches.has(taskId) || this.activeWaits() >= 64 || this.closed) return;
    const abort = new AbortController();
    this.legacyWatches.set(taskId, abort);
    void this.observe(taskId, abort.signal, async state => {
      await this.notify("notifications/tasks/status", this.legacyTask(this.tasks.describe(state)));
    }).catch(() => {
      // The legacy notification is advisory. On failure the client must use an authorized tasks/get.
    }).finally(() => {
      this.legacyWatches.delete(taskId);
    });
  }

  private async observe(
    taskId: string,
    signal: AbortSignal,
    publish: (state: HandoffState) => Promise<void>
  ): Promise<void> {
    let state = await this.tasks.get(taskId);
    let previousStatus: string | undefined;
    for (;;) {
      if (signal.aborted || this.closed) return;
      if (state.status !== previousStatus) await publish(state);
      previousStatus = state.status;
      if (state.status !== "pending") return;
      // The MCP client receives push. The server uses the existing bounded, authorized Chat wait API.
      await delay(250, undefined, { signal });
      state = await this.tasks.wait(taskId);
    }
  }

  private async waitForLegacyResult(id: RequestId, taskId: string): Promise<void> {
    if (this.resultWaits.size >= 32 || this.activeWaits() >= 64) {
      throw new TaskProtocolError(-32600, "Too many active task result waits.");
    }
    const abort = new AbortController();
    this.resultWaits.set(id, abort);
    try {
      let state = await this.tasks.get(taskId);
      while (state.status === "pending") {
        await delay(250, undefined, { signal: abort.signal });
        state = await this.tasks.wait(taskId);
        if (abort.signal.aborted || this.closed) return;
      }
      if (state.status === "cancelled") throw new TaskProtocolError(-32600, "Task was cancelled.");
      await this.reply(id, {
        ...this.tasks.toolResult(state), _meta: { "io.modelcontextprotocol/related-task": { taskId } }
      });
    } finally {
      this.resultWaits.delete(id);
    }
  }

  private legacyTask(task: HandoffTask): Record<string, unknown> {
    const { result: _result, ttlMs, pollIntervalMs, ...metadata } = task;
    return { ...metadata, ttl: ttlMs, pollInterval: pollIntervalMs };
  }

  private activeWaits(): number {
    return this.legacyWatches.size + this.resultWaits.size +
      [...this.subscriptions.values()].reduce((total, item) => total + item.taskIds.length, 0);
  }

  private async reply(id: RequestId, result: Record<string, unknown>): Promise<void> {
    if (!this.closed) await this.transport.send({ jsonrpc: "2.0", id, result });
  }

  private async notify(method: string, params: Record<string, unknown>): Promise<void> {
    if (!this.closed) await this.transport.send({ jsonrpc: "2.0", method, params });
  }

  private async replyError(id: RequestId, error: unknown): Promise<void> {
    const details = error instanceof TaskProtocolError ? error : new TaskProtocolError(
      error instanceof z.ZodError ? -32602 : -32603,
      error instanceof z.ZodError ? "Invalid task parameters or backend task state." : "Human assistance task is unavailable. Keep the browser task paused."
    );
    if (!this.closed) await this.transport.send({
      jsonrpc: "2.0", id,
      error: { code: details.code, message: details.message, ...(details.data ? { data: details.data } : {}) }
    });
  }
}
