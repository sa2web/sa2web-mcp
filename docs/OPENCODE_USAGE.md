# opencode Integration Guide

Languages: English | [中文](OPENCODE_USAGE.zh.md) | [日本語](OPENCODE_USAGE.ja.md) | [Français](OPENCODE_USAGE.fr.md) | [Español](OPENCODE_USAGE.es.md) | [Русский](OPENCODE_USAGE.ru.md)

## Local OpenCode setup

Run `npm run build` in this checkout and ensure Playwright Chromium is installed. Merge the following into `opencode.json` with your absolute path. If the updated command is on PATH, you can use `["sa2-mcp"]`.

```json
{
  "mcp": {
    "sa2": {
      "type": "local",
      "command": ["node", "/absolute/path/to/redom_mcp/bin/sa2-mcp.js"],
      "environment": {
        "SA2_LOGIN_URL": "{env:SA2_LOGIN_URL}",
        "SA2_HEADLESS": "true",
        "SA2_IGNORE_HTTPS_ERRORS": "false"
      }
    }
  }
}
```

Provide `SA2_LOGIN_URL` through a protected environment variable before starting OpenCode. Keep the entire `/agent/login#grant=…` fragment. In an environment file, quote the complete URL and load it into the launching process. Existing Client ID and Client Secret URLs still work. Reconnect the MCP server after changing the URL.

## Choosing a link

- ONCE supports multiple tools within the same login. Closing the browser or restarting the MCP server ends the session.
- TIMED allows repeated sign-ins until the original deadline.
- DEVICE requires the same browser type, OS account and private device folder across restarts. Use separate links for different assistants. Set `SA2_DEVICE_DIR` to override `~/.sa2-mcp/devices`. Keep this directory private and local.

Call `sa2_list_available_targets` to sign in automatically and list authorized targets. Pass a returned `targetId` to `sa2_open_target`. Explicit `browser_open_login` checks the Agent API response, session cookie and redirect to the home page. Custom login pages still use `SA2_LOGIN_SETTLE_MS`.

For `SA2_GRANT_REJECTED`, check whether the link is spent, expired, revoked or bound elsewhere. For `SA2_DEVICE_STATE`, check the folder permissions and original binding. Revoke and replace the link if the binding is lost.

## Instructions For opencode Models

Put this in project instructions or agent rules:

```text
When web access is needed, use the sa2 MCP server.

For public websites, call sa2_open_target with { "type": "cloud", "url": "https://example.com" }.
For SaaS, workspace, or inner-site targets, call sa2_list_available_targets first, then call sa2_open_target with the selected targetId.
After opening a page, call browser_snapshot or browser_extract_text.
Clicking and typing should prefer refs returned by browser_snapshot.
Before publishing, submitting, deleting, purchasing, authorizing, or sending messages, ask the user for explicit confirmation.
```

## Local tests

With OpenCode installed, run these commands in the project root.

```bash
npm run build
node --test scripts/agent-login-test.mjs scripts/opencode-test.mjs
```

The tests run the installed OpenCode client, MCP server and Chromium against a local model fixture, mock admin API and test business page. Set `SA2_TEST_ADMIN_DIST` to a local admin frontend build directory to exercise its login page. All accounts and credentials used in the tests are synthetic.
