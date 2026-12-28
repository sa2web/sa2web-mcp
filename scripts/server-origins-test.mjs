import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

async function listen(t, handler) {
  const server = createServer(handler);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

test("SaaS and Chat use the admin API while the remote browser opens on the RBI origin", async t => {
  const target = "https://__encrypt__.com/fixture_sa_encrypt_";
  const adminRequests = [];
  const admin = await listen(t, (req, res) => {
    adminRequests.push(req.url);
    if (req.url === "/api/v1/home/saas") {
      res.end(JSON.stringify([{ saasList: [{ id: 7, saas: "basic", url: target }] }]));
    } else if (req.url === "/api/v1/home/multis") {
      const site = { id: 30, name: "Upload", accounts: [{ id: 14, username: "bob", url: target }] };
      const otherSite = { id: 31, accounts: [{ id: 15, username: "alice", url: target }] };
      res.end(JSON.stringify([{ id: 5, workspaceList: [site] }, { id: 6, workspaceList: [otherSite] }]));
    } else if (req.url === "/api/v1/chat/agent/targets") {
      res.end(JSON.stringify({ users: [] }));
    } else {
      res.setHeader("Content-Type", "text/html");
      res.end("<body>Admin</body>");
    }
  });
  const browserRequests = [];
  const rbi = await listen(t, (req, res) => {
    browserRequests.push(req.url);
    if (req.url.startsWith("/api/")) return res.writeHead(404).end();
    res.setHeader("Content-Type", "text/html");
    res.end('<iframe id="rbi-frame" page-load="true"></iframe>');
  });
  const client = new Client({ name: "origin-test", version: "1" });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL("../dist/server.js", import.meta.url))],
    env: {
      SA2_LOGIN_URL: admin + "/agent/login", SA2_BASE_URL: rbi,
      SA2_HEADLESS: "true", SA2_LOG_LEVEL: "off", SA2_IGNORE_HTTPS_ERRORS: "false",
      // Node treats an unquoted #rbi-frame in .env as a comment.
      SA2_RBI_FRAME_SELECTOR: "", SA2_LOGIN_REDIRECT_WAIT_MS: "0", SA2_RBI_FRAME_WAIT_MS: "100"
    }
  }));
  t.after(() => client.close());
  const opened = await client.callTool({ name: "sa2_open_target", arguments: { targetId: "saas:7" } });
  assert.ok(!opened.isError, opened.content[0].text);
  const { remoteUrl, frameLoaded } = JSON.parse(opened.content[0].text);
  const path = "/?saas=basic&_d=" + encodeURIComponent(target);
  assert.equal(remoteUrl, rbi + path);
  assert.equal(frameLoaded, true);
  const chat = await client.callTool({ name: "sa2_list_communication_targets", arguments: {} });
  assert.ok(!chat.isError, chat.content[0].text);
  assert.ok(adminRequests.includes("/app/index"));
  assert.ok(adminRequests.includes("/api/v1/home/saas"));
  assert.ok(adminRequests.includes("/api/v1/chat/agent/targets"));
  assert.ok(browserRequests.includes(path));
  const listed = await client.callTool({ name: "browser_list_workspaces", arguments: {} });
  const { accounts } = JSON.parse(listed.content[0].text);
  assert.deepEqual(accounts.map(a => [a.id, a.siteId, a.username]), [[14, 30, "bob"], [15, 31, "alice"]]);
  const workspace = await client.callTool({ name: "sa2_open_target", arguments: { targetId: "workspace:14" } });
  assert.ok(!workspace.isError, workspace.content[0].text);
  assert.equal(JSON.parse(workspace.content[0].text).remoteUrl, rbi + "/?multi=14&_d=" + encodeURIComponent(target));
  assert.ok(!browserRequests.some(url => url.startsWith("/api/") || url.startsWith("/app/")));
});
