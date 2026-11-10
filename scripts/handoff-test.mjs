import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import http from "node:http";
import { chromium } from "playwright";
import { registerHandoffTools } from "../dist/tools/handoff.js";
import { executeToolWithHandoffWait, waitForHandoff } from "../dist/runner/handoff.js";
import { readHandoffBrowserContext } from "../dist/browser/handoff-context.js";

const requestId = "12345678-1234-4234-8234-123456789abc";
const result = (status, extra = {}) => ({ content: [{ type: "text", text: JSON.stringify({ requestId, status, ...extra }) }] });

test("RBI bridge reads the connected original window without navigating and rejects shared viewers", async () => {
  let shared = false;
  const server = http.createServer((request, response) => {
    response.setHeader("Content-Type", "text/html");
    if (request.url === "/chat") {
      response.end("<html><body>Chat frame</body></html>");
      return;
    }
    response.end(`<html><body><iframe id="sa-chat-frame" src="/chat"></iframe><script>
      window.addEventListener('message', event => {
        if (event.source !== document.getElementById('sa-chat-frame').contentWindow) return;
        if (event.data?.type === 'sa.chat.ready') event.source.postMessage({
          type:'sa.chat.shared-context', connected:true, shared:${shared},
          winId:'${"a".repeat(32)}', ownerProof:'signed-owner-proof'
        }, location.origin);
      });
    </script></body></html>`);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const url = `http://127.0.0.1:${server.address().port}/`;
    await page.goto(url);
    assert.deepEqual(await readHandoffBrowserContext(page), { windowId: "a".repeat(32), ownerProof: "signed-owner-proof" });
    assert.equal(page.url(), url);
    shared = true;
    await page.reload();
    await assert.rejects(readHandoffBrowserContext(page), /connected original RBI window/);
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});

test("handoff tools bind the real browser context and bound waiting", async () => {
  const tools = new Map();
  const calls = [];
  let invalidations = 0;
  registerHandoffTools(
    { tool: (name, description, schema, handler) => tools.set(name, { description, schema: z.object(schema), handler }) },
    { call: async (...args) => { calls.push(args); return { requestId, status: "completed" }; } },
    async () => ({ windowId: "a".repeat(32), ownerProof: "trusted-owner-proof" }),
    () => { invalidations++; }
  );
  const create = tools.get("sa2_request_handoff");
  const args = create.schema.parse({ requestKey: "captcha-help-123", reason: "CAPTCHA" });
  await create.handler(args);
  assert.equal(calls[0][0], "requests/handoff");
  assert.equal(calls[0][1].ownerProof, "trusted-owner-proof");
  assert.equal(calls[0][1].windowId, "a".repeat(32));
  assert.equal(calls[0][1].timeoutSeconds, 600);
  const wait = tools.get("sa2_request_wait");
  assert.equal(wait.schema.safeParse({ requestId, seconds: 26 }).success, false);
  await wait.handler(wait.schema.parse({ requestId, seconds: 20 }));
  assert.equal(calls[1][0], `requests/${requestId}/wait?seconds=20`);
  assert.equal(calls[1][2], 30000);
  assert.equal(invalidations, 2);
});

test("Runner persists the request before waiting and returns completion to the original tool executor", async () => {
  const order = [];
  let waits = 0;
  const client = {
    async callTool(call) {
      order.push(call.name);
      if (call.name === "sa2_request_handoff") return result("pending");
      assert.equal(call.arguments.requestId, requestId);
      return result(++waits === 1 ? "pending" : "completed", { note: "CAPTCHA solved" });
    }
  };
  const response = await executeToolWithHandoffWait(client, { name: "sa2_request_handoff", arguments: {} }, {
    persistCheckpoint: async request => { order.push(`persist:${request.status}`); }
  });
  assert.deepEqual(order, ["sa2_request_handoff", "persist:pending", "sa2_request_wait", "persist:pending", "sa2_request_wait", "persist:completed"]);
  assert.equal(response.isError, false);
  assert.equal(JSON.parse(response.content[0].text).note, "CAPTCHA solved");
});

test("Runner does not treat cancellation expiry mismatched responses or tool errors as completion", async () => {
  for (const status of ["cancelled", "expired"]) {
    const response = await executeToolWithHandoffWait({ callTool: async () => result(status) }, { name: "sa2_request_handoff" });
    assert.equal(response.isError, true);
  }
  await assert.rejects(waitForHandoff({ callTool: async () => result("completed", { requestId: "other" }) }, requestId), /did not match/);
  await assert.rejects(waitForHandoff({ callTool: async () => ({ isError: true }) }, requestId), /Keep the task paused/);
  const signal = AbortSignal.abort(new Error("Runner stopped"));
  await assert.rejects(waitForHandoff({ callTool: async () => assert.fail("must not wait") }, requestId, { signal }), /Runner stopped/);
});

test("ordinary tools pass through the Runner unchanged", async () => {
  const response = result("pending");
  assert.equal(await executeToolWithHandoffWait({ callTool: async () => response }, { name: "browser_snapshot" }), response);
});
