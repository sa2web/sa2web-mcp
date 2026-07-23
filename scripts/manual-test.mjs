import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const targetUrl = process.argv[2] ?? "https://example.com";
const keepOpen = process.argv.includes("--keep-open");

const env = {
  ...process.env,
  SA2_HEADLESS: process.env.SA2_HEADLESS ?? "false",
  SA2_LOGIN_URL:
    process.env.SA2_LOGIN_URL ??
    "https://www.test7878.com/agent/login?clientId=954d7b53e19344cebfc92a86b3dacb33&clientSecret=b381b99ad85249799add250cf829468fcba03ce0ece648efa803964b94eff63f",
  SA2_AUTO_LOGIN_BEFORE_NAVIGATE: process.env.SA2_AUTO_LOGIN_BEFORE_NAVIGATE ?? "true",
  SA2_LOGIN_SETTLE_MS: process.env.SA2_LOGIN_SETTLE_MS ?? "1500",
  SA2_LOGIN_REDIRECT_PATH: process.env.SA2_LOGIN_REDIRECT_PATH ?? "/app/login",
  SA2_LOGIN_REDIRECT_WAIT_MS: process.env.SA2_LOGIN_REDIRECT_WAIT_MS ?? "8000",
  SA2_RBI_FRAME_SELECTOR: process.env.SA2_RBI_FRAME_SELECTOR ?? "#rbi-frame",
  SA2_RBI_FRAME_WAIT_MS: process.env.SA2_RBI_FRAME_WAIT_MS ?? "5000",
  SA2_RBI_FRAME_CONTENT_WAIT_MS: process.env.SA2_RBI_FRAME_CONTENT_WAIT_MS ?? "15000"
};

const transport = new StdioClientTransport({
  command: process.execPath,
  args: ["dist/server.js"],
  cwd: process.cwd(),
  env
});

const client = new Client({ name: "sa2-manual-test", version: "0.1.0" });

function firstText(result) {
  return result?.content?.find((item) => item.type === "text")?.text ?? "";
}

function parseToolJson(toolName, text) {
  try {
    return JSON.parse(text);
  } catch (error) {
    const preview = text.split("\n").slice(0, 8).join("\n");
    throw new Error(`[manual-test] ${toolName} did not return JSON.\n${preview}`, { cause: error });
  }
}

async function callText(name, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  return firstText(result);
}

try {
  console.log(`[manual-test] connecting MCP server...`);
  await client.connect(transport);

  console.log("\n[manual-test] sa2_help");
  console.log(await callText("sa2_help"));

  console.log("\n[manual-test] sa2_list_available_targets");
  const targetsText = await callText("sa2_list_available_targets");
  console.log(targetsText.slice(0, 4000));

  const targetsPayload = parseToolJson("sa2_list_available_targets", targetsText);
  const firstSavedTarget = targetsPayload.targets?.[0];
  if (firstSavedTarget?.targetId) {
    console.log(`\n[manual-test] sa2_open_target saved -> ${firstSavedTarget.targetId}`);
    console.log(await callText("sa2_open_target", { targetId: firstSavedTarget.targetId }));
  }

  console.log(`\n[manual-test] sa2_open_target cloud direct -> ${targetUrl}`);
  console.log(await callText("sa2_open_target", { type: "cloud", url: targetUrl }));

  console.log(`\n[manual-test] sa2_open_target cloud invalid surf fallback -> ${targetUrl}`);
  console.log(await callText("sa2_open_target", { type: "cloud", url: targetUrl, surf: "definitely-not-a-proxy" }));

  console.log("\n[manual-test] browser_list_proxies");
  console.log((await callText("browser_list_proxies")).slice(0, 2000));

  console.log("\n[manual-test] browser_list_saas_sites");
  console.log((await callText("browser_list_saas_sites")).slice(0, 2000));

  console.log("\n[manual-test] browser_list_workspaces");
  const workspacesText = await callText("browser_list_workspaces");
  console.log(workspacesText.slice(0, 2000));

  console.log("\n[manual-test] browser_list_inner_sites");
  console.log((await callText("browser_list_inner_sites")).slice(0, 2000));

  console.log(`\n[manual-test] browser_navigate compatibility direct -> ${targetUrl}`);
  console.log(await callText("browser_navigate", { url: targetUrl }));

  // await client.callTool({ name: "browser_wait", arguments: { ms: 3000 } });

  console.log("\n[manual-test] browser_snapshot");
  const snapshotResult = await client.callTool({ name: "browser_snapshot", arguments: {} });
  const snapshotText = firstText(snapshotResult);
  console.log(snapshotText);

  if (!snapshotText.includes("PAGE ") || !snapshotText.includes("FRAME name=\"root\"")) {
    console.log("[manual-test] WARNING: snapshot did not report semantic PAGE/FRAME lines.");
  }
  const refCount = (snapshotText.match(/\bref=e\d+\b/g) ?? []).length;
  console.log(`\n[manual-test] snapshot refs=${refCount}`);

  const snapshotFilter = process.env.SA2_TEST_SNAPSHOT_FILTER;
  if (snapshotFilter) {
    console.log(`\n[manual-test] browser_snapshot filter=${snapshotFilter}`);
    const filteredResult = await client.callTool({ name: "browser_snapshot", arguments: { filter: snapshotFilter } });
    const filteredText = firstText(filteredResult);
    console.log(filteredText);
    if (!filteredText.includes(`FILTER selector="${snapshotFilter}"`)) {
      console.log("[manual-test] WARNING: filtered snapshot did not report its FILTER line.");
    }
  }

  console.log("\n[manual-test] browser_extract_text");
  const extractResult = await client.callTool({ name: "browser_extract_text", arguments: {} });
  console.log(firstText(extractResult).slice(0, 4000));
} finally {
  if (keepOpen) {
    console.log("\n[manual-test] --keep-open set; browser session remains open until this process exits.");
  } else {
    await client.callTool({ name: "browser_close", arguments: {} }).catch(() => undefined);
  }
  await client.close();
}
