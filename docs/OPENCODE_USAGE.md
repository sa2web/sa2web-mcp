# opencode Integration Guide

Languages: English | [中文](OPENCODE_USAGE.zh.md) | [日本語](OPENCODE_USAGE.ja.md) | [Français](OPENCODE_USAGE.fr.md) | [Español](OPENCODE_USAGE.es.md) | [Русский](OPENCODE_USAGE.ru.md)

## Key Point

Some models in opencode may call `browser_navigate` or `sa2_open_target` before calling `browser_open_login`. This project handles that at the tool layer:

```text
sa2_open_target / browser_navigate
  -> derive the remote browser origin from SA2_LOGIN_URL
  -> open the target remote-browser URL
  -> if redirected to /app/login, open SA2_LOGIN_URL
  -> wait for SA2_LOGIN_SETTLE_MS
  -> retry the target URL
  -> wait until iframe#rbi-frame has page-load="true"
```

Target website content is inside `iframe#rbi-frame`. `browser_snapshot`, `browser_extract_text`, `browser_click`, `browser_type`, and `browser_wait` prefer this iframe.

## Recommended opencode Config

Make sure `sa2-mcp` is available on PATH before using the config. After npm publication, install globally with `npm install -g @sa2web/mcp` + `npx playwright install chromium --with-deps`. From a local checkout, run `npm install`, `npm run build`, then `npm install -g .` or `npm link`. Plain `npm install` does not expose this package's own commands globally.

Use [configs/opencode/opencode.json](../configs/opencode/opencode.json) as the template:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "sa2-remote-browser": {
      "type": "local",
      "command": ["sa2-mcp"],
      "enabled": true,
      "environment": {
        "SA2_LOGIN_URL": "https://www.test7878.com/agent/login?clientId=...&clientSecret=...",
        "SA2_LOGIN_REDIRECT_PATH": "/app/login",
        "SA2_RBI_FRAME_SELECTOR": "#rbi-frame",
        "SA2_RBI_FRAME_CONTENT_WAIT_MS": "15000",
        "SA2_IGNORE_HTTPS_ERRORS": "true"
      }
    }
  }
}
```

Update all templates with:

```bash
node scripts/update-configs.mjs -login-url "https://www.test7878.com/agent/login?clientId=xxx&clientSecret=yyy"
```

## Instructions For opencode Models

Put this in project instructions or agent rules:

```text
When web access is needed, use the sa2-remote-browser MCP server.

For public websites, call sa2_open_target with { "type": "cloud", "url": "https://example.com" }.
For SaaS, workspace, or inner-site targets, call sa2_list_available_targets first, then call sa2_open_target with the selected targetId.
After opening a page, call browser_snapshot or browser_extract_text.
Clicking and typing should prefer refs returned by browser_snapshot.
Before publishing, submitting, deleting, purchasing, authorizing, or sending messages, ask the user for explicit confirmation.
```

## Manual Test

```bash
cd E:\product
npm run build
npm run manual-test -- https://example.com
```

If the browser is slow:

```text
SA2_RBI_FRAME_CONTENT_WAIT_MS=30000
SA2_LOGIN_SETTLE_MS=3000
```

If tools do not appear, verify:

- `sa2-mcp` is available on PATH.
- Node.js is on PATH.
- `SA2_LOGIN_URL` is valid.
- `opencode.json` uses the `mcp` root field and `type: "local"`.
