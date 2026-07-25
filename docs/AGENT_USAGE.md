# Agent Integration And Usage Guide

Languages: English | [中文](AGENT_USAGE.zh.md) | [日本語](AGENT_USAGE.ja.md) | [Français](AGENT_USAGE.fr.md) | [Español](AGENT_USAGE.es.md) | [Русский](AGENT_USAGE.ru.md)

This guide explains how to expose the SA2 Playwright MCP wrapper to AI agents, and how agents should use it for browsing, extraction, clicking, typing, and publishing workflows.

## Architecture

```text
AI agent
  |
  | MCP tool call
  v
sa2web-mcp
  |
  | Playwright
  v
SA2 remote browser page
  |
  | iframe#rbi-frame
  v
target website
```

The agent does not control Playwright directly. It calls MCP tools. The MCP server translates those tool calls into Playwright actions.

## Short Agent Rules

Use the high-level `sa2_*` tools first:

```text
sa2_help
sa2_list_available_targets
sa2_open_target
```

For a public URL:

```json
{
  "type": "cloud",
  "url": "https://example.com"
}
```

For SaaS, workspace, or inner-site targets:

1. Call `sa2_list_available_targets`.
2. Pick a `targetId` from `targets`.
3. Call `sa2_open_target`:

```json
{
  "targetId": "workspace:123"
}
```

After a page opens, call `browser_snapshot` for a flat semantic page snapshot with refs like `ref=e3`, or `browser_extract_text` for visible text.

For interactions, prefer refs returned by `browser_snapshot`, then use `browser_click`, `browser_type`, `browser_press`, and `browser_wait`.

## Installation

```bash
cd E:\product
npm install
npx playwright install chromium --with-deps
npm run build
```

Development mode:

```bash
npm run dev
```

Production MCP command:

```bash
sa2-mcp
```

`sa2-mcp` is available only after a global install, such as `npm install -g @sa2web/mcp` + `npx playwright install chromium --with-deps` after npm publication, or after building a local checkout and running `npm install -g .` / `npm link`. Plain `npm install` in the checkout only installs dependencies; it does not put this package's own commands on PATH.

For local development, `npm start` still runs the same built server directly.

## Environment Variables

Core variables:

```text
SA2_LOGIN_URL=https://www.test7878.com/agent/login?clientId=...&clientSecret=...
SA2_LOGIN_REDIRECT_PATH=/app/login
SA2_RBI_FRAME_SELECTOR=#rbi-frame
SA2_RBI_FRAME_CONTENT_WAIT_MS=15000
SA2_AUTO_LOGIN_BEFORE_NAVIGATE=true
SA2_HEADLESS=false
SA2_IGNORE_HTTPS_ERRORS=true
SA2_LOG_LEVEL=info
SA2_LOG_STDERR=true
SA2_LOG_FILE=/tmp/sa2-browser.log
```

Server logs use stderr so they do not corrupt MCP stdio responses. `SA2_LOG_FILE` is optional; sensitive URL and
authentication values are redacted from both outputs.

The remote browser origin is inferred from `SA2_LOGIN_URL`; do not configure `SA2_REMOTE_BROWSER_PREFIX` or `SA2_REMOTE_BROWSER_BASE_URL`.
`SA2_IGNORE_HTTPS_ERRORS` controls HTTPS certificate validation for browser contexts and defaults to `true`; set it to `false` to require valid certificates.

## MCP Client Config

For platform-specific templates, see [configs/README.md](../configs/README.md).

The project `.mcp.json` is suitable for local development:

```json
{
  "mcpServers": {
    "sa2-remote-browser": {
      "command": "sa2-mcp",
      "args": [],
      "env": {
        "SA2_LOGIN_URL": "https://www.test7878.com/agent/login?clientId=...&clientSecret=...",
        "SA2_LOGIN_REDIRECT_PATH": "/app/login"
      }
    }
  }
}
```

## Tools

Recommended:

- `sa2_help`
- `sa2_list_available_targets`
- `sa2_open_target`

Inspection and interaction:

- `browser_snapshot`
- `browser_extract_text`
- `browser_click`
- `browser_type` (preserves multiline text in `textarea` and `contenteditable`; escaped `\\n` is normalized there)
- `browser_press` / `browser_press_key`
- `browser_wait`
- `browser_hover` / `browser_drag`
- `browser_fill_form` / `browser_select_option` / `browser_check` / `browser_uncheck`
- `browser_file_upload`
- `browser_paste`
- `browser_scroll`
- `browser_list_devices`
- `browser_toggle_device`
- `browser_handle_dialog`
- `browser_navigate_back` / `browser_navigate_forward` / `browser_reload`
- `browser_screenshot` / `browser_take_screenshot`
- `browser_resize`
- `browser_evaluate` / `browser_run_code`
- `browser_close`

Advanced compatibility:

- `browser_open_login`
- `browser_navigate`
- `browser_list_proxies`
- `browser_list_saas_sites` / `browser_enter_saas_site`
- `browser_list_workspaces` / `browser_enter_workspace`
- `browser_list_inner_sites` / `browser_enter_inner_site`

## iframe Behavior

Target websites are rendered inside `iframe#rbi-frame`. DOM tools operate inside this iframe tree automatically.
`browser_snapshot` always starts at `iframe#rbi-frame`, recursively includes same-origin descendant iframes, and returns
a flat semantic snapshot for models with refs such as `ref=e3`. Readable text is preserved as semantic lines such as
`PARAGRAPH`, `LIST_ITEM`, `QUOTE`, `TABLE_CELL`, `CAPTION`, `CODE`, or fallback `TEXT`.
Snapshot text intentionally omits raw URLs, `href`, `src`, and `srcset` values. Link and media elements still receive
refs and expose lightweight flags such as `hasUrl=true` or `hasSource=true`. Readable text lines include ids such as
`id=t3`, and interactive controls use compact references like `context=[t1,t3]` instead of repeating nearby text.
When choosing an element to operate on, resolve `context=[t1,t3]` by reading the matching text records in the same
snapshot, then pass the element's `ref=eN` to the interaction tool.
Do not treat `id=tN` as a DOM id, CSS selector, or actionable ref: never pass values like `t3`, `#t3`, or
`text[id='t3']` to `browser_extract_text`, `browser_click`, or `browser_type`.
The optional `filter` argument accepts a real CSS selector and limits output to matching subtrees in the root page and
each same-origin descendant iframe. Omit it for the default unfiltered snapshot. Filtered output includes a
`FILTER selector="..."` line.

`waitForRbiFrameContent` treats the page as loaded when the iframe has:

```html
page-load="true"
```

If remote browsing is slow, increase:

```text
SA2_RBI_FRAME_CONTENT_WAIT_MS=30000
SA2_LOGIN_SETTLE_MS=3000
```

If `iframe#rbi-frame` is not present, DOM snapshot and interaction tools report a clear error instead of falling back
to the outer toolbar shell.

## Safe Publishing Rules

Agents must ask the user for explicit confirmation before actions with external effects, including publishing, submitting, deleting, purchasing, authorizing, transferring money, or sending messages.

## Troubleshooting

If `browser_navigate` opens the wrong URL, verify `SA2_LOGIN_URL`. The wrapper derives the remote browser origin from it and builds URLs like:

```text
https://www.test7878.com/?surf=direct&_d=https%3A%2F%2Fexample.com
```

If only the toolbar is visible, call `browser_wait` or increase `SA2_RBI_FRAME_CONTENT_WAIT_MS`.

If login fails, verify `clientId` and `clientSecret`, then try `browser_open_login` once.
