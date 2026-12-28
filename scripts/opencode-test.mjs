import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { webAgentTools } from "../dist/tools/web-agent-catalog.js";
import { startMirror } from "./web-mirror-fixture.mjs";
import { startUploadMirror } from "./upload-fixture.mjs";

const webSteps = [
  ["browser_open_login", {}],
  ["get_page_url", {}],
  ["page_overview", {}],
  ["page_find", { selector: "li span:nth(3):p" }],
  ["page_read", { scopeRef: "prices" }],
  ["page_rank", { ref: "prices", fieldPath: "1", prefix: "$", suffix: "" }],
  ["page_snapshot", { scopeRef: "prices" }],
  ["page_retrieve", { query: "delivery" }],
  ["snapshot", {}],
  ["dom", {}],
  ["screenshot", { ref: "m_title" }],
  ["screenshot", {}],
  ["canvas_capture", { ref: "chart" }],
  ["click", { ref: "chart" }],
  ["press_key", { ref: "chart", key: "ArrowLeft" }],
  ["scroll", { ref: "long", y: 125 }],
  ["input", { ref: "query", text: "fixture" }],
  ["paste", { ref: "query", text: " text" }],
  ["search", { ref: "query", submitRef: "submit" }],
  ["set_checked", { ref: "choice", checked: true }],
  ["select_option", { ref: "select", optionIndex: 1 }],
  ["move_mouse", { ref: "save" }],
  ["drag", { ref: "source", toRef: "destination" }],
  ["sleep", { milliseconds: 100 }],
  ["go_url", { url: "https://protected.example.test/" }],
  ["sleep", { milliseconds: 150 }],
  ["go_url", { url: "https://example.test/fixture" }],
  ["sleep", { milliseconds: 150 }],
  ["get_page_url", {}],
  ["back", {}],
  ["forward", {}],
  ["reload", {}]
];

// A deterministic local completion stream drives the installed OpenCode client.
// Only the model decisions and remote Web service are simulated.
async function startModel(steps) {
  let index = 0;
  const observations = { tools: new Set(), receivedPng: false, protectedOffer: undefined };
  const server = createServer(async (request, response) => {
    let raw = "";
    request.setEncoding("utf8");
    for await (const chunk of request) raw += chunk;
    const { tools = [] } = JSON.parse(raw);
    for (const tool of tools) observations.tools.add(tool.function.name);
    observations.receivedPng ||= raw.includes("data:image/png;base64,iVBOR");
    const step = tools.length ? steps[index++] : undefined;
    if (step?.[1].url === "https://example.test/fixture") {
      observations.protectedOffer = tools.some(tool => tool.function.name === "sa2_get_page_url");
    }
    const delta = step ? {
      role: "assistant",
      tool_calls: [{
        index: 0, id: "call_" + index, type: "function",
        function: { name: "sa2_" + step[0], arguments: JSON.stringify(step[1]) }
      }]
    } : { role: "assistant", content: "Local test complete." };
    const frame = (delta, finish_reason = null) => "data: " + JSON.stringify({
      id: "chatcmpl-local", object: "chat.completion.chunk", created: Math.trunc(Date.now() / 1000),
      model: "fixture", choices: [{ index: 0, delta, finish_reason }]
    }) + "\n\n";
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(frame(delta) + frame({}, step ? "tool_calls" : "stop") + "data: [DONE]\n\n");
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return { server, observations, baseURL: "http://127.0.0.1:" + server.address().port + "/v1" };
}

function localConfig(origin, baseURL) {
  return {
    mcp: {
      sa2: {
        type: "local",
        command: [process.execPath, fileURLToPath(new URL("../dist/server.js", import.meta.url))],
        environment: {
          SA2_LOGIN_URL: origin, SA2_LOGIN_SETTLE_MS: "100",
          SA2_HEADLESS: "true", SA2_IGNORE_HTTPS_ERRORS: "false", SA2_LOG_LEVEL: "off"
        }
      }
    },
    enabled_providers: ["fixture"],
    model: "fixture/fixture",
    small_model: "fixture/fixture",
    provider: {
      fixture: {
        npm: "@ai-sdk/openai-compatible", name: "Local fixture",
        options: { baseURL, apiKey: "local-placeholder" },
        models: {
          fixture: {
            name: "fixture", tool_call: true, attachment: true,
            modalities: { input: ["text", "image"], output: ["text"] },
            limit: { context: 128000, output: 4096 }
          }
        }
      }
    },
    share: "disabled", autoupdate: false
  };
}

async function runOpenCode(t, dir, origin, steps) {
  const model = await startModel(steps);
  t.after(() => model.server.close());
  await writeFile(join(dir, "opencode.json"), JSON.stringify(localConfig(origin, model.baseURL)));
  const run = promisify(execFile);
  const result = run("opencode", [
    "run", "--pure", "--format", "json", "--model", "fixture/fixture",
    "--title", "Sa2web local test", "Test the local RBI mirror."
  ], {
    cwd: dir, timeout: 90000, maxBuffer: 8 * 1024 * 1024,
    env: {
      PATH: process.env.PATH, HOME: dir, XDG_DATA_HOME: join(dir, "data"), XDG_CONFIG_HOME: join(dir, "config"),
      PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(process.env.HOME, ".cache/ms-playwright"),
      OPENCODE_DISABLE_MODELS_FETCH: "true", OPENCODE_DISABLE_AUTOUPDATE: "true"
    }
  });
  result.child.stdin.end();
  const { stdout } = await result;
  const events = stdout.trim().split("\n").map(line => JSON.parse(line));
  const calls = events.filter(event => event.type === "tool_use").map(event => event.part);
  assert.deepEqual(calls.map(call => call.tool), steps.map(([name]) => "sa2_" + name));
  return { calls, observations: model.observations };
}

test("OpenCode discovers and calls each Web tool over stdio and receives PNGs", async t => {
  const dir = await mkdtemp(join(tmpdir(), "sa2-opencode-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const mirror = await startMirror();
  t.after(() => mirror.server.close());
  const { calls, observations } = await runOpenCode(t, dir, mirror.origin, webSteps);
  for (const { name } of webAgentTools) assert.ok(observations.tools.has("sa2_" + name), name);
  for (const { tool, state } of calls) {
    assert.equal(state.status, "completed", tool);
    if (tool === "sa2_screenshot" || tool === "sa2_canvas_capture") {
      assert.equal(state.attachments?.[0]?.mime, "image/png");
    } else if (tool !== "sa2_browser_open_login") {
      const value = JSON.parse(state.output);
      assert.equal(value.error, undefined, tool);
      if (tool === "sa2_scroll") assert.equal(value.scroll.after.y, 125);
      if (tool === "sa2_page_find") assert.match(value.outline, /ref=beta/);
      if (tool === "sa2_press_key") assert.equal(value.keyDispatched, true);
    }
  }
  assert.equal(observations.receivedPng, true);
  const addresses = calls.filter(call => call.tool === "sa2_get_page_url").map(call => JSON.parse(call.state.output).url);
  assert.deepEqual(addresses, ["https://shop.example.test/products?id=2#details", "https://example.test/fixture"]);
  assert.equal(observations.protectedOffer, false);
  t.diagnostic(webAgentTools.length + " Web tools, " + calls.length + " MCP calls");
});

test("OpenCode without locale variables uploads UTF-8 paths and reports Engine denials", async t => {
  const dir = await mkdtemp(join(tmpdir(), "sa2-opencode-upload-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const mirror = await startUploadMirror();
  t.after(() => mirror.server.close());
  const name = "测试文件.txt";
  const path = join(dir, name);
  const data = Buffer.from("上传测试\n");
  await writeFile(path, data);
  const { calls } = await runOpenCode(t, dir, mirror.origin, [
    ["browser_open_login", {}],
    ["browser_file_upload", { selector: "#allowed", path }],
    ["browser_file_upload", { selector: "#blocked", path }],
    ["browser_paste", { selector: "#blocked", paths: [path] }]
  ]);
  assert.equal(calls[1].state.status, "completed");
  assert.equal(calls[1].state.output, "Uploaded 1 file.");
  for (const { state } of calls.slice(2)) {
    assert.equal(state.status, "error");
    assert.match(state.error, /RBI_UPLOAD_BLOCKED/);
  }
  assert.deepEqual(mirror.accepted, [{ name, data }]);
});
