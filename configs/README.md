# SA2 MCP Client Config Templates

Languages: English | [中文](README.zh.md) | [日本語](README.ja.md) | [Français](README.fr.md) | [Español](README.es.md) | [Русский](README.ru.md)

Different AI agents and IDEs use slightly different MCP configuration formats. This directory provides ready-to-copy templates for common clients.

All templates start the same local stdio MCP server:

```text
sa2-mcp
```

After the package is published to npm, normal users can install it globally so `sa2-mcp` is available on PATH:

```bash
npm install -g @sa2web/mcp
npx playwright install chromium --with-deps
```

If you are installing from a local checkout, build first and then install the current folder globally:

```bash
cd E:\product
npm install
npx playwright install chromium --with-deps
npm run build
npm install -g .
```

Plain `npm install` only installs dependencies for the current checkout; it does not put this package's own commands on your global PATH. Use `npm link` instead of `npm install -g .` for local development.

## Which Template To Use

1. Claude Code / Claude Desktop / Cursor / Windsurf / Cline / Roo Code: use an `mcpServers` template.
2. VS Code Copilot: use `configs/vscode/.vscode/mcp.json`; its root field is `servers`.
3. opencode: use `configs/opencode/opencode.json`; its root field is `mcp`.
4. Gemini CLI: use `configs/gemini-cli/settings.json`.
5. Zed: use `configs/zed/settings.json`; its root field is `context_servers`.
6. Hermes Agent: merge `configs/hermes-agent/config.yaml` into `~/.hermes/config.yaml` under `mcp_servers`.
7. OpenClaw: merge `configs/openclaw/openclaw.config.json5` into the OpenClaw Gateway config under `mcp.servers`.

## Files

| Client | Template |
| --- | --- |
| Claude Desktop | `configs/claude-desktop/claude_desktop_config.json` |
| Claude Code | `configs/claude-code/.mcp.json` |
| Claude Code CLI Windows | `configs/claude-code/add-sa2-mcp.ps1` |
| Claude Code CLI macOS/Linux | `configs/claude-code/add-sa2-mcp.sh` |
| Cursor | `configs/cursor/.cursor/mcp.json` |
| Windsurf / Cascade | `configs/windsurf/mcp_config.json` |
| VS Code Copilot Agent | `configs/vscode/.vscode/mcp.json` |
| Cline | `configs/cline/mcp.json` |
| Roo Code | `configs/roo-code/mcp.json` |
| opencode | `configs/opencode/opencode.json` |
| Gemini CLI | `configs/gemini-cli/settings.json` |
| Zed | `configs/zed/settings.json` |
| Hermes Agent | `configs/hermes-agent/config.yaml` |
| OpenClaw | `configs/openclaw/openclaw.config.json5` |

## Common Locations

| Client | Common location |
| --- | --- |
| Claude Desktop | Windows: `%APPDATA%\Claude\claude_desktop_config.json`; macOS: `~/Library/Application Support/Claude/claude_desktop_config.json` |
| Claude Code | Project scope: `.mcp.json`; user scope: use `claude mcp add-json` |
| Cursor | Project scope: `.cursor/mcp.json`, or Cursor Settings -> Tools & Integrations |
| Windsurf / Cascade | Windows: `%USERPROFILE%\.codeium\windsurf\mcp_config.json`; macOS/Linux: `~/.codeium/windsurf/mcp_config.json` |
| VS Code Copilot Agent | Project scope: `.vscode/mcp.json` |
| Cline | Open the Cline MCP Servers panel -> Configure; CLI commonly uses `~/.cline/mcp.json` |
| Roo Code | Open Roo Code MCP settings; most versions accept `mcpServers` |
| opencode | `opencode.json` in the project or user config |
| Gemini CLI | User: `~/.gemini/settings.json`; project: `.gemini/settings.json` |
| Zed | Zed settings JSON, field `context_servers` |
| Hermes Agent | `~/.hermes/config.yaml`, field `mcp_servers` |
| OpenClaw | OpenClaw Gateway config, field `mcp.servers`; or manage with `openclaw mcp add/set/configure` |

## Batch Update

Replace `SA2_LOGIN_URL` and the MCP command in every template:

```bash
node scripts/update-configs.mjs -login-url "https://www.test7878.com/agent/login?clientId=xxx&clientSecret=yyy"
```

The script supports both single-dash and double-dash options:

- `-login-url` or `--login-url`
- `-command` or `--command`

The command also updates Hermes `.yaml`, OpenClaw `.json5`, and Claude Code `.ps1` / `.sh` templates.

Because `SA2_LOGIN_URL` contains `&clientSecret=`, quote the URL in most shells. If `npm run` on Windows truncates the URL, call the script directly with `node`, or avoid `&` by using split parameters:

```bash
npm run update-configs -- --origin https://www.test7878.com --client-id xxx --client-secret yyy
```

## Agent Prompt

Recommended instruction:

```text
When web access is needed, use the sa2-remote-browser MCP server.

For public URLs, call sa2_open_target with { "type": "cloud", "url": "https://example.com" }.
For SaaS, workspace, or inner-site targets, call sa2_list_available_targets first, then pass the selected targetId to sa2_open_target.
After opening a page, call browser_snapshot or browser_extract_text.
For clicking and typing, prefer refs returned by browser_snapshot.
Before publishing, submitting, deleting, purchasing, authorizing, or sending messages, ask the user for explicit confirmation.
```

## Hermes Agent

Hermes Agent is an MCP client. Merge `configs/hermes-agent/config.yaml` into `~/.hermes/config.yaml`.

Hermes prefixes MCP tool names, for example:

```text
mcp_sa2_remote_browser_sa2_open_target
mcp_sa2_remote_browser_browser_snapshot
```

Tell Hermes: use `sa2-remote-browser`; prefer `sa2_open_target`; if tool names are prefixed, call `mcp_sa2_remote_browser_sa2_open_target`.

## OpenClaw

OpenClaw has two MCP directions:

- `openclaw mcp serve`: OpenClaw acts as an MCP server.
- `mcp.servers` / `openclaw mcp add`: OpenClaw acts as an MCP client and consumes third-party MCP servers. SA2 remote browser belongs to this path.

Merge `configs/openclaw/openclaw.config.json5` into the OpenClaw Gateway config under `mcp.servers`. If sandbox filtering is enabled, allow `bundle-mcp` or a specific server glob such as `sa2-remote-browser__*`.
