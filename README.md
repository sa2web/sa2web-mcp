# SA2WEB MCP

English | [中文](README.zh.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Français](README.fr.md) | [Español](README.es.md) | [Русский](README.ru.md)

Sa2web MCP lets AI agents use the Sa2web browser system through Playwright, open authorized workspaces, and request human assistance in Chat.

## Production setup

Install Node.js and npm on the machine that runs the MCP server. Install Chromium under the same operating system account that will run the server.

```bash
npm install -g @sa2web/mcp
npx playwright install chromium
```

For clients that use `mcpServers`, register `sa2-mcp` as a local stdio server. Replace the example domain and credentials with the Agent login URL issued by your Sa2web administrator.

```json
{
  "mcpServers": {
    "sa2": {
      "command": "sa2-mcp",
      "env": {
        "SA2_LOGIN_URL": "https://sa2web.example.com/agent/login?clientId=CLIENT_ID&clientSecret=CLIENT_SECRET",
        "SA2_HEADLESS": "true",
        "SA2_IGNORE_HTTPS_ERRORS": "false",
        "SA2_LOG_LEVEL": "warn"
      }
    }
  }
}
```

Supply `SA2_LOGIN_URL` through the client’s secret store or a protected environment file. Keep credentials out of source control. Keep TLS certificate checks enabled. Set `SA2_HEADLESS` to `false` for a visible browser on a desktop.

Reconnect the server after changing its configuration. Call `sa2_help` to verify tool discovery, then `sa2_list_available_targets` to check the Agent’s access. See [client templates](configs/README.md) and [OpenCode setup](docs/OPENCODE_USAGE.md).

## Agent login links

Set `SA2_LOGIN_URL` to the complete link from Agent management. The existing `clientId` / `clientSecret` URL still works. New links use `/agent/login#grant=…`. Quote the entire URL in a protected `.env` file so `#` is preserved. Supply a separate link for each assistant.

- **ONCE** works for one successful login within 15 minutes. Keep the MCP process and browser open for the task (up to one hour). Use `sa2 shell` for multiple CLI commands.
- **TIMED** supports repeated logins, including after a restart, until the administrator’s deadline.
- **DEVICE** binds the first browser within 15 minutes. Keep the same OS user, browser type, link and private device folder across restarts. The server can revoke access at any time.

The device folder defaults to `~/.sa2-mcp/devices`. Override it with `SA2_DEVICE_DIR` for a dedicated local folder (mode `0700` on Linux). Only the device ID, HttpOnly proof and its expiry are saved, isolated by origin, browser type and grant. Protect these files and never copy them to another assistant. Losing the binding requires a new grant. A new grant requires compatible Sa2web admin and Engine versions.

## CLI

The CLI reads the same environment variables. Replace `workspace:34` with an ID from `sa2 targets`. Use `sa2 shell` to keep the session open across commands.

```bash
sa2 targets
sa2 open --target-id workspace:34
sa2 shell
```

## Chat and human assistance

Agent messaging is available through `sa2_list_communication_targets` and
`sa2_chat_send_message`. Administrators configure allowed users/groups and default
notification, approval, and assistance routes in **Agent management → Communication**.
An empty allowlist denies all Agent chat sends. Group membership and mute rules still apply.
The approval and assistance options select message routes. They do not create interactive requests.

Human assistance is available separately through `sa2_request_handoff`,
`sa2_request_get`, `sa2_request_wait`, and `sa2_request_cancel` (backend V70).
The Chat card lets a person open the same browser and explicitly confirm completion.
The model-neutral Runner helper in `dist/runner/handoff.js` can wait in application code
without invoking the model. Tasks-aware hosts can also use standard push: the 2026 Tasks
extension supports `subscriptions/listen` → `notifications/tasks` with inline results;
2025 experimental Tasks supports `notifications/tasks/status` and `tasks/result`.
Ordinary tool calls remain compatible. See [human assistance and Runner integration](docs/HUMAN_HANDOFF.md).

```json
{"content":"Order review finished.","clientMessageId":"order-review-20261016-001","purpose":"notification"}
```

An explicit `target` may be `{"type":"USER","id":123}` or `{"type":"GROUP","id":456}`
from the discovery result. Omit it to use the default route. Retry with the same
`clientMessageId` and payload.

## Browser tools

The following tools use the same names and parameters as the Sa2web Web Agent.

- Read: `get_page_url`, `page_overview`, `page_read`, `page_rank`, `page_snapshot`, `page_retrieve`, `page_find`, `snapshot`, `dom`, `screenshot`, `canvas_capture`.
- Act: `click`, `press_key`, `search`, `input`, `paste`, `set_checked`, `select_option`, `scroll`, `move_mouse`, `drag`.
- Navigate and wait: `go_url`, `back`, `forward`, `reload`, `sleep`.

`get_page_url` reads the committed remote HTTP(S) address after Engine copy and DLP checks. It needs the Web toolbar and Engine with `browser/page-url` support. URL encryption hides the tool and blocks reads, including calls from clients with stale tool lists. No built-in AI Agent activation is required.

`screenshot` returns the shared viewport as a PNG. Pass either an observed `ref` or a CSS/XPath `selector` for a single element. This requires the Web screenshot menu and Engine permission. Failed crops never widen to a viewport or shell capture. Use `sa2 screenshot --selector "li:nth(2)" --output item.png` in the CLI.

The package includes DOM readers,
and Playwright performs normal browser input on the filtered `iframe#rbi-frame` mirror.
They use the page elements' existing `ref` attributes. No built-in Web MCP or AI Agent
activation is required. `browser_*` page tools remain legacy compatibility interfaces;
their own numbered refs are separate from mirror refs. `canvas_capture` exports one canvas.
See [standalone tools and migration](docs/WEB_AGENT_TOOLS.md).

For agents, the recommended path is intentionally small:

```text
sa2_help
  -> sa2_list_available_targets   # only when opening saved SaaS/workspace/inner sites
  -> sa2_open_target
  -> page_overview
  -> page_read / page_snapshot / page_find / page_retrieve / page_rank
  -> click / input / press_key / search / set_checked / select_option / scroll / move_mouse / drag
```

Use `sa2_open_target` directly for arbitrary public websites:

```json
{
  "type": "cloud",
  "url": "https://example.com"
}
```

Use `sa2_list_available_targets` first for saved SaaS, workspace, and inner-site entries. It
returns stable `targetId` values such as `saas:12`, `workspace:34`, and `inner:56`; pass one of
those to `sa2_open_target`.

The lower-level `browser_*` list/enter/navigate tools are still available for compatibility and
advanced control, but normal agents should prefer the `sa2_*` tools above.

## Additional tools

Recommended high-level tools:

- `sa2_help`: return the intended agent workflow and examples.
- `sa2_list_available_targets`: list proxy options plus all saved SaaS, workspace, and inner-site targets with stable `targetId` values.
- `sa2_open_target`: open any target. Use `{ "type": "cloud", "url": "https://example.com" }` for public websites, or `{ "targetId": "workspace:34" }` for saved targets.

Page inspection and interaction tools:

- `browser_snapshot`: return a flat semantic snapshot for models with interactable refs, readable text ids, media elements, descendant iframes, hidden raw URLs, and compact `context=[t1,t2]` references for controls. Optional `filter` accepts a CSS selector; omit it for the default full snapshot. Use `ref=eN` values for actions. `id=tN` and `context=[tN]` are snapshot-only text references, not DOM ids, CSS selectors, or actionable refs.
- `browser_extract_text`: return visible page text from the iframe tree. Its optional `selector` must be a real CSS selector; do not pass snapshot text ids such as `t7`, `#t7`, or `text[id='t7']`.
- `browser_click`: click by snapshot ref, selector, role/name, text, or x/y coordinates.
- `browser_type`: type/fill by snapshot ref, selector, role/name, or currently focused element, preserving multiline textarea and contenteditable input.
- `browser_press` / `browser_press_key`: press a keyboard key.
- `browser_wait`: wait for milliseconds, text, selector, or URL substring.
- `browser_hover` / `browser_drag`: mouse hover and drag.
- `browser_fill_form` / `browser_select_option` / `browser_check` / `browser_uncheck`: form operations.
- `browser_file_upload` waits for the Engine to confirm the file selection. Verify the destination site's final submission separately. Policy blocks return `RBI_UPLOAD_BLOCKED`. On `RBI_UPLOAD_TIMEOUT`, check the page before retrying to avoid duplicates.
- `browser_paste` supports text, HTML, RTF, and local files. Pasting files into a file input uses the same Engine confirmation as `browser_file_upload`.
- `browser_scroll`: scroll the root page or an element by direction/distance, to coordinates or edges, or bring a ref/selector target into view.
- `browser_list_devices`: list every Playwright device preset accepted by device emulation.
- `browser_toggle_device`: toggle desktop/mobile emulation using Playwright device presets and Chromium CDP without recreating the browser context.
- `browser_handle_dialog`: accept or dismiss alert/confirm/prompt dialogs.
- `browser_navigate_back` / `browser_navigate_forward` / `browser_reload`: click the shell buttons `#btn-back`, `#btn-forward`, and `#btn-reload`.
- `browser_screenshot` / `browser_take_screenshot`: return a PNG screenshot.
- `browser_resize`: resize the viewport.
- `browser_evaluate` / `browser_run_code`: run debugging code against `iframe#rbi-frame`.
- `browser_close`: close the browser session.

Advanced compatibility tools:

- `browser_open_login` confirms Agent login or opens a custom login page.
- `browser_list_proxies`: list cloud browsing proxy options from `/api/v1/home/freebrowse`.
- `browser_navigate`: open a target URL through cloud browsing; optional `surf` is validated against `/api/v1/home/freebrowse`.
- `browser_list_saas_sites` / `browser_enter_saas_site`: list and enter SaaS sites.
- `browser_list_workspaces` / `browser_enter_workspace`: list workspace accounts and enter an account-level workspace.
- `browser_list_inner_sites` / `browser_enter_inner_site`: list and enter internal sites.

## Agent usage

See [docs/AGENT_USAGE.md](docs/AGENT_USAGE.md) for detailed instructions on connecting this MCP
server to an AI agent, recommended tool workflows, publishing safeguards, and troubleshooting.

For opencode-specific setup notes, see [docs/OPENCODE_USAGE.md](docs/OPENCODE_USAGE.md).
