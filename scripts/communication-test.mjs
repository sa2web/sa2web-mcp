import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { request } from "playwright";
import { Sa2ChatClient } from "../dist/api/sa2-chat-client.js";

async function fixture(handler, run) {
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const api = await request.newContext({ storageState: { cookies: [{ name: "JWT", value: "test-agent", domain: "127.0.0.1", path: "/", expires: -1, httpOnly: true, secure: false, sameSite: "Lax" }], origins: [] } });
  try { await run(origin, api); }
  finally { await api.dispose(); await new Promise(resolve => server.close(resolve)); }
}

test("uses context cookies and trusted origin, preserving the message idempotency key", async () => {
  let observed;
  await fixture(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    observed = { cookie: req.headers.cookie, origin: req.headers.origin, body: JSON.parse(body) };
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ id: 42 }));
  }, async (origin, api) => {
    const client = new Sa2ChatClient(origin, async () => api, async () => assert.fail("unnecessary login"));
    const message = { content: "Hello", clientMessageId: "stable-message-123" };
    assert.deepEqual(await client.call("messages", message), { id: 42 });
    assert.equal(observed.origin, origin);
    assert.equal(observed.cookie, "JWT=test-agent");
    assert.deepEqual(observed.body, message);
  });
});

test("recovers an explicit 401 once and reuses the original payload", async () => {
  let calls = 0, recovered = 0;
  const bodies = [];
  await fixture(async (req, res) => {
    let body = ""; for await (const chunk of req) body += chunk;
    bodies.push(body);
    res.statusCode = ++calls === 1 ? 401 : 200;
    res.end(JSON.stringify({ id: 42 }));
  }, async (origin, api) => {
    const client = new Sa2ChatClient(origin, async () => api, async () => { recovered++; });
    await client.call("messages", { content: "Hello", clientMessageId: "stable-message-123" });
    assert.equal(recovered, 1); assert.equal(calls, 2); assert.equal(bodies[0], bodies[1]);
  });
});

test("permission rejection and ambiguous server failure are never retried", async () => {
  for (const status of [403, 500]) {
    let calls = 0;
    await fixture((_req, res) => {
      calls++; res.statusCode = status; res.end(JSON.stringify({ message: "AGENT_COMMUNICATION_DENIED" }));
    }, async (origin, api) => {
      const client = new Sa2ChatClient(origin, async () => api, async () => assert.fail("must not log in"));
      await assert.rejects(client.call("messages", { content: "Hello", clientMessageId: "stable-message-123" }), /AGENT_COMMUNICATION_DENIED/);
      assert.equal(calls, 1);
    });
  }
});

test("does not follow login redirects or expose server response contents", async () => {
  let calls = 0;
  await fixture((_req, res) => {
    calls++; res.statusCode = 302; res.setHeader("Location", "/secret"); res.end("sensitive response");
  }, async (origin, api) => {
    const client = new Sa2ChatClient(origin, async () => api, async () => assert.fail("must not recover a redirect"));
    await assert.rejects(client.call("targets"), { message: "SA2 Chat HTTP 302" });
    assert.equal(calls, 1);
  });
});

test("transport errors redact Playwright call logs and are not retried", async () => {
  let calls = 0;
  const client = new Sa2ChatClient("https://example.test", async () => ({
    fetch: async () => { calls++; throw new Error("Cookie: JWT=private-token; body=private-message"); }
  }), async () => assert.fail("must not retry an uncertain delivery"));
  await assert.rejects(client.call("messages", { content: "private-message", clientMessageId: "stable-message-123" }), error => {
    assert.match(error.message, /delivery may be unknown/);
    assert.doesNotMatch(error.message, /private-token|private-message/);
    return true;
  });
  assert.equal(calls, 1);
});
