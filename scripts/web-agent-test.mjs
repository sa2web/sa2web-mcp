import { test } from "node:test";
import assert from "node:assert/strict";
import { startMirror } from "./web-mirror-fixture.mjs";
import { chromium } from "playwright";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { WebAgentClient } from "../dist/browser/web-agent-client.js";
import { watchPageUrlPolicy } from "../dist/browser/web-page-url.js";
import { registerWebAgentTools } from "../dist/tools/web-agent.js";
import { webAgentTools } from "../dist/tools/web-agent-catalog.js";

async function fixture(t) {
  const { server, origin } = await startMirror();
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1200, height: 1100 } });
  await page.goto(origin);
  const mirror = page.frame({ url: `${origin}/mirror` });
  await mirror.locator('[ref="child-frame"]').waitFor();
  const bridge = new WebAgentClient(async () => page, origin, "#rbi-frame", 1000);
  const mcp = new McpServer({ name: "independent-web-test", version: "1" });
  const updateTool = registerWebAgentTools(mcp, bridge);
  await watchPageUrlPolicy(page, origin, updateTool);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "1" });
  await mcp.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(async () => {
    await client.close(); await mcp.close(); await browser.close();
    await new Promise(resolve => server.close(resolve));
  });
  const call = (name, args = {}) => client.callTool({ name, arguments: args });
  const read = async (name, args = {}) => {
    const result = await call(name, args);
    assert.notEqual(result.isError, true, result.content[0]?.text);
    return JSON.parse(result.content[0].text);
  };
  return { page, mirror, client, bridge, call, read };
}

test("all tools keep their contracts and reject invalid parameters before touching the page", async t => {
  const { client, call, mirror } = await fixture(t);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name), webAgentTools.map(tool => tool.name));
  for (const tool of tools) {
    const source = webAgentTools.find(item => item.name === tool.name);
    assert.equal(tool.description, source.description);
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.deepEqual(tool.inputSchema.required ?? [], source.inputSchema.required);
  }
  for (const [name, args] of [
    ["click", {}], ["page_overview", { tokenBudget: 123 }],
    ["page_find", { query: "x".repeat(301) }], ["select_option", { ref: "select", optionIndex: -1 }],
    ["press_key", { ref: "query", key: "Control+A" }], ["dom", { script: "alert(1)" }]
  ]) assert.equal((await call(name, args)).isError, true);
  assert.equal(await mirror.evaluate(() => window.saved), undefined);
});

test("standalone observations use existing refs with no built-in MCP and redact private/editor values", async t => {
  const { read, mirror } = await fixture(t);
  for (const name of ["page_overview", "page_read", "page_snapshot", "snapshot", "dom"]) {
    const result = JSON.stringify(await read(name));
    assert.match(result, /Products/);
    assert.doesNotMatch(result, /OUTSIDE_SECRET|VALUE_SECRET|PASSWORD_SECRET|EDITOR_SECRET|PRIVATE_SECRET|HIDDEN_SECRET/);
  }
  const found = await read("page_find", { query: "Save", role: "button" });
  assert.equal(found.total, 1);
  assert.match(found.outline, /\[ref=save\]/);
  const retrieved = await read("page_retrieve", { query: "standard delivery" });
  assert.match(retrieved.outline, /delivery/i);
  assert.equal(await mirror.locator("button").first().getAttribute("ref"), "submit");
});

test("native actions consume page refs, verify names and handle text, forms, keys and controls", async t => {
  const { read, call, mirror } = await fixture(t);
  await read("click", { ref: "save", expectedName: "Save" });
  assert.equal(await mirror.evaluate(() => window.saved), 1);
  assert.equal((await call("click", { ref: "save", expectedName: "Delete" })).isError, true);
  assert.equal(await mirror.evaluate(() => window.saved), 1);
  await read("input", { ref: "query", text: "laptops", replace: true, expectedName: "Search" });
  assert.equal(await mirror.locator('[ref="query"]').inputValue(), "laptops");
  await read("paste", { ref: "query", text: " today" });
  assert.equal(await mirror.locator('[ref="query"]').inputValue(), "laptops today");
  await read("search", { ref: "query", submitRef: "submit", text: "new query" });
  assert.equal(await mirror.evaluate(() => window.submissions), 1);
  await read("press_key", { ref: "query", key: "Enter" });
  assert.equal(await mirror.evaluate(() => window.submissions), 2);
  await read("set_checked", { ref: "choice", checked: true });
  await read("set_checked", { ref: "choice", checked: true });
  assert.equal(await mirror.locator('[ref="choice"]').isChecked(), true);
  await read("select_option", { ref: "select", optionIndex: 1 });
  assert.equal(await mirror.locator('[ref="select"]').inputValue(), "Express");
  await read("input", { ref: "editor", text: "replacement", replace: true });
  assert.equal(await mirror.locator('[ref="editor"]').textContent(), "replacement");
});

test("numeric ranking, canvas, hover, scroll and native drag work independently", async t => {
  const { read, call, mirror } = await fixture(t);
  const ranked = await read("page_rank", { ref: "prices", fieldPath: "1", prefix: "$", suffix: "", direction: "desc", limit: 2 });
  assert.match(JSON.stringify(ranked), /Beta/);
  const image = await call("canvas_capture", { ref: "chart" });
  assert.equal(image.content[0].type, "image");
  assert.equal(image.content[0].mimeType, "image/png");
  await read("move_mouse", { ref: "save", expectedName: "Save" });
  await read("move_mouse", { x: 15, y: 15 });
  await read("scroll", { ref: "scroller", y: 200 });
  assert.ok(await mirror.locator('[ref="scroller"]').evaluate(element => element.scrollTop) > 0);
  await read("drag", { ref: "source", toRef: "destination", expectedName: "Source", toExpectedName: "Destination" });
  assert.equal(await mirror.evaluate(() => window.mouseDown), false);
});

test("duplicate, hidden and stale refs never redirect to another target; same-origin child/shadow refs work", async t => {
  const { read, call, mirror, page } = await fixture(t);
  await read("click", { ref: "shadow-button" });
  await read("click", { ref: "child-button" });
  assert.equal(await page.frame({ url: /\/child$/ }).evaluate(() => window.clicked), true);
  assert.equal((await call("click", { ref: "hidden" })).isError, true);
  await mirror.locator('[ref="save"]').evaluate(element => element.remove());
  assert.match((await call("click", { ref: "save" })).content[0].text, /STALE_REF/);
  await mirror.locator("main").evaluate(element => element.insertAdjacentHTML("beforeend", '<button ref="duplicate">A</button><button ref="duplicate">B</button>'));
  assert.match((await call("click", { ref: "duplicate" })).content[0].text, /AMBIGUOUS_REF/);
});

test("invalid composite actions and CAPTCHA drags fail before mutation", async t => {
  const { call, mirror } = await fixture(t);
  const original = await mirror.locator('[ref="query"]').inputValue();
  assert.equal((await call("search", { ref: "query", submitRef: "save", text: "must not be typed" })).isError, true);
  assert.equal(await mirror.locator('[ref="query"]').inputValue(), original);
  assert.equal((await call("drag", { ref: "source", toRef: "destination", dx: 2 })).isError, true);
  await mirror.locator('[ref="source"]').evaluate(element => element.className = "captcha-slider");
  assert.match((await call("drag", { ref: "source", dx: 20 })).content[0].text, /HUMAN_VERIFICATION_REQUIRED/);
  assert.equal(await mirror.evaluate(() => window.mouseDown), undefined);
});

test("cancellation during drag releases the mouse and pre-cancelled calls never mutate", async t => {
  const { bridge, mirror } = await fixture(t);
  const definition = name => webAgentTools.find(tool => tool.name === name);
  const abort = new AbortController();
  const pending = bridge.call(definition("drag"), { ref: "source", dx: 20, holdMs: 2000 }, abort.signal);
  await mirror.waitForFunction(() => window.mouseDown);
  abort.abort();
  assert.equal((await pending).isError, true);
  assert.equal(await mirror.evaluate(() => window.mouseDown), false);
  const skipped = await bridge.call(definition("click"), { ref: "save" }, abort.signal);
  assert.equal(skipped.isError, true);
  assert.equal(await mirror.evaluate(() => window.saved), undefined);
});

test("filtered screenshot resolves viewport, prefixed ref, CSS and XPath without a shell fallback", async t => {
  const { call, page, read } = await fixture(t);
  const found = await read("page_find", { selector: "li span:nth(3):p" });
  assert.match(found.outline, /ref=beta/);
  for (const args of [{}, { ref: "m_title" }, { selector: "li span:nth(3):p" }, { selector: "xpath://h1" }]) {
    const result = await call("screenshot", args);
    assert.equal(result.content[0].type, "image", result.content[0].text);
    assert.equal(result.content[0].mimeType, "image/png");
    const png = Buffer.from(result.content[0].data, "base64");
    assert.equal(png.readUInt32BE(16), Object.keys(args).length ? 38 : 160);
  }
  assert.deepEqual(await page.evaluate(() => captures), ["", '[ref="title"]', '[ref="beta"]', '[ref="title"]']);
  for (const args of [{ selector: "li" }, { selector: " " }, { selector: "#missing" }, { selector: "input[value]" },
    { ref: "hidden" }, { ref: "private" }, { ref: "save", selector: "button" }, { ref: "malformed!" }]) {
    assert.equal((await call("screenshot", args)).isError, true);
  }
  assert.equal(await page.evaluate(() => captures.length), 4);
  await page.evaluate(() => document.querySelector("#browser-screenshot").click());
  assert.match((await call("screenshot")).content[0].text, /AGENT_TOOL_BUSY/);
  assert.equal(await page.locator("#screenshot-dialog[open]").count(), 1);
});

test("screenshot respects DLP, disabled permission, cancellation, and target replacement", async t => {
  const { call, bridge, page, mirror } = await fixture(t);
  await page.evaluate(() => window.captureError = "DLP_DOWNLOAD_DENIED");
  assert.match((await call("screenshot")).content[0].text, /DLP_DOWNLOAD_DENIED/);
  await page.evaluate(() => {
    window.captureError = "";
    window.captureDelay = 250;
  });
  const pending = call("screenshot", { ref: "save" });
  await page.waitForFunction(() => captures.length === 2);
  await mirror.locator('[ref="save"]').evaluate(node => node.replaceWith(node.cloneNode(true)));
  assert.match((await pending).content[0].text, /AGENT_SCREENSHOT_CHANGED/);

  const abort = new AbortController();
  const cancelled = bridge.call(webAgentTools.find(tool => tool.name === "screenshot"), {}, abort.signal);
  await page.waitForFunction(() => captures.length === 3);
  abort.abort();
  assert.match((await cancelled).content[0].text, /AGENT_CANCELLED/);
  await page.waitForSelector("#screenshot-dialog", { state: "detached" });
  await page.locator("#browser-screenshot").evaluate(button => button.disabled = true);
  assert.match((await call("screenshot")).content[0].text, /AGENT_SCREENSHOT_SHARE_DENIED/);
  assert.equal(await page.evaluate(() => captures.length), 3);
});

test("canvas keys require an actual click and live focus, visual clicks require evidence", async t => {
  const { call, read, mirror } = await fixture(t);
  await mirror.evaluate(() => {
    window.keys = [];
    window.clicks = 0;
    document.addEventListener("keydown", event => keys.push(event.key));
    document.querySelector("canvas").onclick = () => clicks++;
  });
  const press = key => call("press_key", { ref: "chart", key });
  assert.match((await press("a")).content[0].text, /AGENT_CANVAS_FOCUS_REQUIRED/);
  assert.equal((await call("press_key", { ref: "query", key: "a" })).isError, true);
  assert.match((await call("click", { ref: "chart", visualTarget: 0 })).content[0].text, /VISUAL_EVIDENCE_REQUIRED/);
  assert.equal((await call("click", { ref: "chart", visualTarget: 0, ocrBlock: 1 })).isError, true);
  await read("click", { ref: "chart" });
  await read("page_overview");
  for (const key of ["ArrowUp", "1", "a", "Space"]) {
    assert.equal((await read("press_key", { ref: "chart", key })).keyDispatched, true);
  }
  assert.equal((await press("Enter")).isError, true);
  await mirror.locator('[ref="query"]').focus();
  assert.match((await press("a")).content[0].text, /AGENT_CANVAS_FOCUS_REQUIRED/);
  assert.deepEqual(await mirror.evaluate(() => ({ keys, clicks })), { keys: ["ArrowUp", "1", "a", " "], clicks: 1 });
});

test("remote toolbar navigation, scoped scroll, bounded waits and ready frames", async t => {
  const { call, read, page } = await fixture(t);
  for (const url of ["file:///tmp/test", "javascript:void(0)", "https://user@example.test"]) {
    assert.equal((await call("go_url", { url })).isError, true);
  }
  await read("go_url", { url: "https://example.test/path" });
  assert.equal(await page.evaluate(() => window.navigated), "https://example.test/path");
  for (const name of ["back", "forward", "reload"]) await read(name);
  assert.deepEqual(await page.evaluate(() => actions), ["btn-back", "btn-forward", "btn-reload"]);
  assert.equal((await read("scroll", { ref: "long", y: 100 })).effectObserved, true);
  await page.frame({ url: /\/mirror$/ }).locator("#scroller").evaluate(node => {
    node.addEventListener("wheel", event => event.preventDefault(), { once: true, passive: false });
  });
  assert.equal((await read("scroll", { ref: "long", y: 100 })).effectObserved, false);
  assert.equal((await read("sleep", { milliseconds: 100 })).requestedMs, 100);
  assert.equal((await call("sleep", { milliseconds: 3600001 })).isError, true);
  await page.locator("#rbi-frame").evaluate(frame => {
    frame.setAttribute("data-sa-main-loading", "true");
    setTimeout(() => frame.removeAttribute("data-sa-main-loading"), 120);
  });
  await read("page_overview");
  assert.equal(await page.locator("#rbi-frame").getAttribute("data-sa-main-loading"), null);
});

test("multi-field search requires prepared values, without overwriting the form", async t => {
  const { call, read, mirror } = await fixture(t);
  await mirror.locator("form").evaluate(form => form.insertAdjacentHTML("afterbegin", '<input ref="city">'));
  const args = { ref: "query", submitRef: "submit" };
  assert.match((await call("search", args)).content[0].text, /REQUIRES_PREPARED_FORM/);
  await read("input", { ref: "city", text: "Beijing" });
  assert.equal((await call("search", { ...args, text: "overwrite" })).isError, true);
  await read("search", args);
  assert.equal(await mirror.evaluate(() => window.submissions), 1);
});

test("get_page_url follows live policy and never reads the address bar or a cached address", { timeout: 10000 }, async t => {
  const { client, call, read, page, bridge } = await fixture(t);
  const listed = async () => (await client.listTools()).tools.some(tool => tool.name === "get_page_url");
  const definition = webAgentTools.find(tool => tool.name === "get_page_url");
  assert.equal(await listed(), true);
  assert.equal((await call("get_page_url", { url: "https://example.test" })).isError, true);
  assert.deepEqual(await read("get_page_url"), { url: "https://shop.example.test/products?id=2#details" });
  const hidden = new Promise(resolve => client.setNotificationHandler(ToolListChangedNotificationSchema, resolve));
  await page.evaluate(() => window.setProtected(true));
  await hidden;
  assert.equal(await listed(), false);
  assert.equal((await call("get_page_url")).isError, true);
  const denied = await bridge.call(definition, {});
  assert.match(denied.content[0].text, /AGENT_PAGE_URL_UNAVAILABLE/);
  assert.doesNotMatch(JSON.stringify(denied), /shop.example|draft.example/);
  assert.equal(await page.evaluate(() => window.urlReads), 1);
  const shown = new Promise(resolve => client.setNotificationHandler(ToolListChangedNotificationSchema, resolve));
  await page.evaluate(() => window.setProtected(false));
  await shown;
  assert.equal(await listed(), true);
  await page.evaluate(() => window.committedUrl = "https://reader:fixture@docs.example.test/path");
  assert.deepEqual(await read("get_page_url"), { url: "https://docs.example.test/path" });
  for (const address of ["file:///tmp/test", "https://__encrypt__.com/opaque"]) {
    await page.evaluate(address => window.committedUrl = address, address);
    const result = await call("get_page_url");
    assert.match(result.content[0].text, /AGENT_PAGE_URL_UNAVAILABLE/);
    assert.doesNotMatch(result.content[0].text, /opaque|tmp\/test/);
  }
  await page.evaluate(() => window.urlError = "DLP_BLOCKED");
  assert.match((await call("get_page_url")).content[0].text, /DLP_BLOCKED/);
});

test("withdrawn permission during URL read drops the in-flight response", async t => {
  const { call, page } = await fixture(t);
  await page.evaluate(() => window.urlDelay = 200);
  const pending = call("get_page_url");
  await page.waitForFunction(() => window.urlReads === 1);
  await page.evaluate(() => window.setProtected(true));
  const result = await pending;
  assert.match(result.content[0].text, /AGENT_PAGE_URL_UNAVAILABLE/);
  assert.doesNotMatch(JSON.stringify(result), /shop.example/);
});

test("buttonless search gives Enter guidance without writing or submitting", async t => {
  const { call, read, mirror } = await fixture(t);
  await mirror.locator('[ref="submit"]').evaluate(node => node.remove());
  const args = { ref: "query", submitRef: "stale", text: "do not insert" };
  const result = await call("search", args);
  const error = JSON.parse(result.content[0].text);
  assert.equal(error.error, "AGENT_SEARCH_REQUIRES_ENTER");
  assert.equal(error.execution, "not-dispatched");
  assert.equal(await mirror.locator('[ref="query"]').inputValue(), "VALUE_SECRET");
  assert.equal(await mirror.evaluate(() => window.submissions), undefined);
  await read("input", { ref: "query", text: "book" });
  await read("press_key", { ref: "query", key: "Enter" });
  assert.equal(await mirror.evaluate(() => window.submissions), 1);
});

test("one-hour sleep is accepted and can be cancelled immediately", async t => {
  const { client, bridge } = await fixture(t);
  const sleep = (await client.listTools()).tools.find(tool => tool.name === "sleep");
  assert.equal(sleep.inputSchema.properties.milliseconds.maximum, 3600000);
  const abort = new AbortController();
  const pending = bridge.call(sleep, { milliseconds: 3600000 }, abort.signal);
  abort.abort();
  assert.match((await pending).content[0].text, /AGENT_CANCELLED/);
});
