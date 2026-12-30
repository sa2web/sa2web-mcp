import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { startAgentSite } from "./agent-login-fixture.mjs";

async function deviceDir(t) {
  const dir = await mkdtemp(join(tmpdir(), "sa2-devices-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function connect(t, site, dir) {
  const client = new Client({ name: "agent-login-test", version: "1" });
  const transport = new StdioClientTransport({
    command: process.execPath, args: [fileURLToPath(new URL("../dist/server.js", import.meta.url))],
    stderr: "pipe",
    env: {
      SA2_LOGIN_URL: site.url, SA2_DEVICE_DIR: dir, SA2_HEADLESS: "true",
      SA2_NAVIGATION_TIMEOUT_MS: "6000", SA2_LOG_LEVEL: "debug", SA2_IGNORE_HTTPS_ERRORS: "false"
    }
  });
  let logs = "";
  transport.stderr.on("data", chunk => { logs += chunk; });
  await client.connect(transport);
  t.after(async () => {
    await client.close();
    assert.equal(site.containsSecret(logs), false, "credential found in logs");
  });
  return async (name = "browser_open_login", args = {}, failure) => {
    const result = await client.callTool({ name, arguments: args });
    assert.equal(site.containsSecret(JSON.stringify(result)), false, "credential found in tool output");
    const text = result.content[0].text;
    assert.equal(Boolean(result.isError), Boolean(failure), text.slice(0, 140));
    if (failure) assert.match(text, failure);
    return text;
  };
}

test("ONCE shares a login, survives repeated calls in one session and cannot be replayed", async t => {
  const site = await startAgentSite(t, "ONCE");
  const dir = await deviceDir(t);
  const call = await connect(t, site, dir);
  await Promise.all([call(), call()]);
  await call();
  assert.match(await call("sa2_list_available_targets"), /saas:7/);
  assert.equal(site.attempts, 1);
  assert.deepEqual(await readdir(dir), []);
  await call("browser_close");
  await call("browser_open_login", {}, /SA2_GRANT_REJECTED/);
  assert.equal(site.successful, 1);
});

test("TIMED auto-login recovers after 401 but stops at expiry", async t => {
  const site = await startAgentSite(t, "TIMED");
  const dir = await deviceDir(t);
  const call = await connect(t, site, dir);
  assert.match(await call("sa2_list_available_targets"), /saas:7/);
  site.expireSession();
  await call("sa2_list_communication_targets");
  assert.equal(site.successful, 2);
  await call("browser_close");
  await call();
  assert.equal(site.successful, 3);
  site.denied = true;
  await call("sa2_list_available_targets", {}, /SA2_GRANT_REJECTED/);
  assert.deepEqual(await readdir(dir), []);
});

test("DEVICE restores only its proof and did, rejects another profile and respects revocation", async t => {
  const site = await startAgentSite(t, "DEVICE");
  const dir = await deviceDir(t);
  const call = await connect(t, site, dir);
  await call();
  const files = await readdir(dir);
  assert.equal(files.length, 1);
  const path = join(dir, files[0]);
  const saved = JSON.parse(await readFile(path, "utf8"));
  assert.deepEqual(Object.keys(saved).sort(), ["did", "expires", "proof"]);
  if (process.getuid) assert.equal((await stat(path)).mode & 0o777, 0o600);
  await call("browser_file_upload", { path }, /SA2_DEVICE_STATE/);
  await call("browser_paste", { path }, /SA2_DEVICE_STATE/);
  await call("browser_close");
  const restart = await connect(t, site, dir);
  assert.match(await restart("sa2_list_available_targets"), /saas:7/);
  assert.equal(site.successful, 2);
  const other = await connect(t, site, await deviceDir(t));
  await other("browser_open_login", {}, /SA2_GRANT_REJECTED/);
  site.denied = true;
  await restart("browser_open_login", {}, /SA2_GRANT_REJECTED/);
  await writeFile(path, "{}");
  await call("browser_open_login", {}, /SA2_DEVICE_STATE/);
  assert.equal(site.successful, 2);
});

test("legacy credentials still work and an HTTP denial, invalid body or missing cookie is not success", async t => {
  const site = await startAgentSite(t, "LEGACY");
  const dir = await deviceDir(t);
  const call = await connect(t, site, dir);
  site.denied = true;
  await call("browser_open_login", {}, /SA2_LOGIN_REJECTED/);
  site.denied = false;
  site.invalidBody = true;
  await call("browser_open_login", {}, /SA2_LOGIN_UNCONFIRMED/);
  site.invalidBody = false;
  site.omitJwt = true;
  await call("browser_open_login", {}, /SA2_LOGIN_UNCONFIRMED/);
  site.omitJwt = false;
  await call();
  assert.match(await call("sa2_list_available_targets"), /saas:7/);
  assert.deepEqual(await readdir(dir), []);
});

test("truncated and mixed Agent links fail without exchanging either credential", async t => {
  const site = await startAgentSite(t, "ONCE");
  const dir = await deviceDir(t);
  const url = new URL(site.url);
  const truncated = await connect(t, { ...site, url: url.origin + url.pathname }, dir);
  await truncated("browser_open_login", {}, /SA2_LOGIN_INVALID/);
  url.searchParams.set("clientId", "fixture");
  const mixed = await connect(t, { ...site, url: url.href }, dir);
  await mixed("browser_open_login", {}, /SA2_LOGIN_INVALID/);
  assert.equal(site.attempts, 0);
});

test("login URL parameters in plain, encoded and JSON values are masked", async () => {
  const { redactLoginSecrets } = await import("../dist/browser/agent-login.js");
  for (const key of ["grant", "clientSecret"]) {
    const sample = "test-value";
    const url = "https://example.test/agent/login#" + key + "=" + sample;
    const text = [url, encodeURIComponent(url), JSON.stringify({ [key]: sample })].join(" ");
    assert.equal(redactLoginSecrets(text).includes(sample), false);
  }
});
