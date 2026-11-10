import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CallToolResultSchema, CreateTaskResultSchema, TaskStatusNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { HandoffTasks } from "../dist/tasks/handoff-tasks.js";
import { HandoffTaskTransport } from "../dist/tasks/transport.js";
import { registerHandoffTools } from "../dist/tools/handoff.js";

const taskId = "12345678-1234-4234-8234-123456789abc";
const extension = "io.modelcontextprotocol/tasks";
const subscriptionId = "io.modelcontextprotocol/subscriptionId";
const meta = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientCapabilities": { extensions: { [extension]: {} } }
};
const toolArgs = { requestKey: "captcha-task-123", reason: "Please solve the CAPTCHA" };

function backend() {
  let state = {
    requestId: taskId, status: "pending", createdAtMs: 1792195200000,
    updatedAtMs: 1792195200000, note: null
  };
  let allowed = true;
  const waiting = [];
  const calls = [];
  const client = {
    async call(path, body) {
      calls.push({ path, body });
      if (!allowed) throw new Error("SA2 Chat HTTP 403 CHAT_FORBIDDEN");
      if (path.endsWith("/cancel")) finish("cancelled");
      if (path.includes("/wait?") && state.status === "pending") {
        await new Promise(resolve => waiting.push(resolve));
        if (!allowed) throw new Error("SA2 Chat HTTP 403 CHAT_FORBIDDEN");
      }
      return { ...state };
    }
  };
  function finish(status = "completed") {
    state = { ...state, status, updatedAtMs: state.createdAtMs + 10000, note: "Human solved the CAPTCHA" };
    waiting.splice(0).forEach(resolve => resolve());
  }
  return { client, calls, finish, revoke() { allowed = false; waiting.splice(0).forEach(resolve => resolve()); } };
}

async function fixture(t, stored = backend()) {
  const server = new McpServer({ name: "tasks-test", version: "1" });
  const context = async () => ({ windowId: "a".repeat(32), ownerProof: "trusted-owner-proof" });
  let invalidations = 0;
  registerHandoffTools(server, stored.client, context, () => invalidations++);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const adapter = new HandoffTaskTransport(
    serverTransport, new HandoffTasks(stored.client, context, () => invalidations++)
  );
  await server.connect(adapter);
  const messages = [];
  const events = new EventEmitter();
  clientTransport.onmessage = message => { messages.push(message); events.emit("message"); };
  await clientTransport.start();
  t.after(async () => { await server.close(); stored.finish(); });
  const send = (id, method, params = {}, modern = true) => clientTransport.send({
    jsonrpc: "2.0", id, method, params: modern ? { ...params, _meta: meta } : params
  });
  async function until(predicate) {
    const found = messages.find(predicate);
    if (found) return found;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { events.off("message", check); reject(new Error("Expected protocol message missing")); }, 2500);
      function check() {
        const message = messages.find(predicate);
        if (message) { clearTimeout(timer); events.off("message", check); resolve(message); }
      }
      events.on("message", check);
    });
  }
  return {
    ...stored, server, adapter, clientTransport, messages, send, until,
    response: id => until(message => message.id === id),
    notification: (status, id = "listen") => until(message => message.method === "notifications/tasks" &&
      message.params.status === status && message.params._meta[subscriptionId] === id),
    invalidations: () => invalidations
  };
}

test("2026 discovery, durable creation, subscription acknowledgement and completion with inline result", async t => {
  const f = await fixture(t);
  await f.send(1, "server/discover");
  const discovery = (await f.response(1)).result;
  assert.ok(discovery.supportedVersions.includes("2026-07-28"));
  assert.deepEqual(discovery.capabilities.extensions, { [extension]: {} });
  await f.send(2, "tools/list");
  assert.equal((await f.response(2)).result.resultType, "complete");
  await f.send(3, "tools/call", { name: "sa2_request_handoff", arguments: toolArgs });
  const created = (await f.response(3)).result;
  assert.equal(created.resultType, "task");
  assert.equal(created.taskId, taskId);
  assert.equal(created.status, "working");
  assert.equal(created.createdAt, "2026-10-17T00:00:00.000Z");
  assert.equal(f.calls[0].body.ownerProof, "trusted-owner-proof");
  assert.equal(f.messages.some(message => message.method === "notifications/tasks"), false);

  await f.send("listen", "subscriptions/listen", { notifications: { taskIds: [taskId, taskId] } });
  await f.notification("working");
  const streamMessages = f.messages.filter(message => message.params?._meta?.[subscriptionId] === "listen");
  assert.equal(streamMessages[0].method, "notifications/subscriptions/acknowledged");
  assert.deepEqual(streamMessages[0].params.notifications.taskIds, [taskId]);
  assert.equal(f.messages.some(message => message.id === "listen"), false);
  f.finish();
  const completed = (await f.notification("completed")).params;
  assert.equal(completed.result.isError, false);
  assert.equal(JSON.parse(completed.result.content[0].text).note, "Human solved the CAPTCHA");
  assert.ok(f.invalidations() > 0);
  await f.send(4, "tasks/get", { taskId });
  const { resultType, ...fetched } = (await f.response(4)).result;
  const { _meta, ...notified } = completed;
  assert.deepEqual(fetched, notified);
  assert.equal(resultType, "complete");
  await f.clientTransport.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: "listen" } });
  assert.equal((await f.response("listen")).result._meta[subscriptionId], "listen");
});

test("ordinary calls stay compatible and capability consent is checked on every request", async t => {
  const f = await fixture(t);
  await f.send(1, "tools/call", { name: "sa2_request_handoff", arguments: toolArgs }, false);
  assert.equal(JSON.parse((await f.response(1)).result.content[0].text).status, "pending");
  await f.send(2, "tools/call", { name: "sa2_request_handoff", arguments: toolArgs });
  assert.equal((await f.response(2)).result.resultType, "task");
  await f.send(3, "tools/call", { name: "sa2_request_handoff", arguments: toolArgs,
    _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } }, false);
  assert.equal((await f.response(3)).result.resultType, "complete");
  assert.ok((await f.response(3)).result.content);
  await f.send(4, "subscriptions/listen", {
    notifications: { taskIds: [taskId] }, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" }
  }, false);
  assert.equal((await f.response(4)).error.code, -32021);
  assert.deepEqual((await f.response(4)).error.data.requiredCapabilities.extensions, { [extension]: {} });
  assert.equal(f.messages.some(message => message.method === "notifications/tasks"), false);
});

test("reconnection reads durable state without an in-memory task registration", async t => {
  const stored = backend();
  const original = await fixture(t, stored);
  await original.send(1, "tools/call", { name: "sa2_request_handoff", arguments: toolArgs });
  const created = (await original.response(1)).result;
  await original.server.close();
  stored.finish();
  const reconnected = await fixture(t, stored);
  await reconnected.send(2, "tasks/get", { taskId: created.taskId });
  const task = (await reconnected.response(2)).result;
  assert.equal(task.status, "completed");
  assert.equal(task.createdAt, created.createdAt);
  await reconnected.send("listen", "subscriptions/listen", { notifications: { taskIds: [taskId] } });
  assert.equal((await reconnected.notification("completed")).params.result.isError, false);
});

test("revocation closes subscriptions and never publishes a cached human result", async t => {
  const f = await fixture(t);
  await f.send("listen", "subscriptions/listen", { notifications: { taskIds: [taskId] } });
  await f.notification("working");
  f.revoke();
  f.finish();
  assert.equal((await f.response("listen")).error.code, -32603);
  assert.equal(f.messages.some(message => message.params?.status === "completed"), false);
  await f.send(2, "tasks/get", { taskId });
  assert.ok((await f.response(2)).error);
  await f.send("denied", "subscriptions/listen", { notifications: { taskIds: [taskId] } });
  assert.ok((await f.response("denied")).error);
  assert.equal(f.messages.some(message => message.params?._meta?.[subscriptionId] === "denied"), false);
});

test("tasks/update cannot confirm a human card; expiry is a tool error and cancellation stays cancelled", async t => {
  const f = await fixture(t);
  await f.send(1, "tasks/update", { taskId, inputResponses: { solved: { result: { action: "accept" } } } });
  assert.equal((await f.response(1)).result.resultType, "complete");
  await f.send(2, "tasks/get", { taskId });
  assert.equal((await f.response(2)).result.status, "working");
  assert.equal(f.calls.some(call => call.path.endsWith("/complete")), false);
  f.finish("expired");
  await f.send(3, "tasks/get", { taskId });
  const expired = (await f.response(3)).result;
  assert.equal(expired.status, "completed");
  assert.equal(expired.result.isError, true);
  assert.equal(JSON.parse(expired.result.content[0].text).status, "expired");
  await f.send(4, "tasks/result", { taskId });
  assert.equal((await f.response(4)).error.code, -32601);

  const cancel = await fixture(t);
  await cancel.send("listen", "subscriptions/listen", { notifications: { taskIds: [taskId] } });
  await cancel.notification("working");
  await cancel.send(5, "tasks/cancel", { taskId });
  assert.equal((await cancel.response(5)).result.resultType, "complete");
  const cancelled = (await cancel.notification("cancelled")).params;
  assert.equal(cancelled.result, undefined);
});

test("2025 SDK client negotiates optional task execution and receives standard status notifications", { timeout: 3000 }, async t => {
  const f = await fixture(t);
  const client = new Client({ name: "legacy-client", version: "1" });
  const notifications = [];
  let resolveCompletion;
  const pushedCompletion = new Promise(resolve => { resolveCompletion = resolve; });
  client.setNotificationHandler(TaskStatusNotificationSchema, message => {
    notifications.push(message.params);
    if (message.params.status === "completed") resolveCompletion(message.params);
  });
  await client.connect(f.clientTransport);
  t.after(() => client.close());
  assert.ok(client.getServerCapabilities().tasks.requests.tools.call);
  assert.equal(client.getServerCapabilities().tasks.list, undefined);
  const tools = await client.listTools();
  assert.equal(tools.tools.find(tool => tool.name === "sa2_request_handoff").execution.taskSupport, "optional");
  const created = await client.request({
    method: "tools/call", params: { name: "sa2_request_handoff", arguments: toolArgs, task: { ttl: 60000 } }
  }, CreateTaskResultSchema);
  assert.equal(created.task.taskId, taskId);
  assert.equal(created.task.ttl, null);
  assert.equal(created.task.ttlMs, undefined);
  f.finish();
  const final = await client.experimental.tasks.getTaskResult(taskId, CallToolResultSchema);
  assert.equal(final.isError, false);
  const current = await client.experimental.tasks.getTask(taskId);
  assert.equal(current.status, "completed");
  // Wait for the advisory push independently of tasks/result; the observer does not call tasks/get.
  await pushedCompletion;
  assert.equal(notifications.find(task => task.status === "completed").taskId, taskId);
});

test("subscription cancellation prevents later notifications and capacity is bounded", async t => {
  const f = await fixture(t);
  for (let i = 0; i < 8; i++) {
    await f.send(`listen-${i}`, "subscriptions/listen", { notifications: { taskIds: [taskId] } });
    await f.notification("working", `listen-${i}`);
  }
  await f.send("over-limit", "subscriptions/listen", { notifications: { taskIds: [taskId] } });
  assert.ok((await f.response("over-limit")).error);
  await f.clientTransport.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: "listen-0" } });
  await f.response("listen-0");
  f.finish();
  await f.notification("completed", "listen-1");
  assert.equal(f.messages.some(message => message.method === "notifications/tasks" &&
    message.params.status === "completed" && message.params._meta[subscriptionId] === "listen-0"), false);
});

test("SDK task stream accepts the task handle and delivers the final tool result", { timeout: 3000 }, async t => {
  const f = await fixture(t);
  const client = new Client({ name: "task-stream-client", version: "1" });
  await client.connect(f.clientTransport);
  t.after(() => client.close());
  await client.listTools();
  const stream = client.experimental.tasks.callToolStream({ name: "sa2_request_handoff", arguments: toolArgs });
  const created = await stream.next();
  assert.equal(created.value.type, "taskCreated");
  assert.equal(created.value.task.taskId, taskId);
  f.finish();
  const results = [];
  for await (const message of stream) results.push(message);
  assert.equal(results.at(-1).type, "result");
  assert.equal(results.at(-1).result.isError, false);
});

test("production stdio entrypoint exposes Tasks discovery and ordinary tool listing", { timeout: 5000 }, async t => {
  const child = spawn(process.execPath, [new URL("../dist/server.js", import.meta.url).pathname], {
    stdio: ["pipe", "pipe", "ignore"]
  });
  t.after(() => child.kill());
  const lines = createInterface({ input: child.stdout });
  t.after(() => lines.close());
  const responses = [];
  const done = new Promise((resolve, reject) => {
    child.on("error", reject);
    lines.on("line", line => {
      try {
        responses.push(JSON.parse(line));
        if (responses.some(message => message.id === 1) && responses.some(message => message.id === 2)) resolve();
      } catch (error) { reject(error); }
    });
  });
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "server/discover", params: { _meta: meta } }) + "\n");
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: { _meta: meta } }) + "\n");
  await done;
  assert.deepEqual(responses.find(message => message.id === 1).result.capabilities.extensions, { [extension]: {} });
  const tools = responses.find(message => message.id === 2).result;
  assert.equal(tools.resultType, "complete");
  assert.ok(tools.tools.some(tool => tool.name === "sa2_request_handoff"));
});
