# SA2 MCP 客户端配置模板

语言：[English](README.md) | 中文 | [日本語](README.ja.md) | [Français](README.fr.md) | [Español](README.es.md) | [Русский](README.ru.md)

不同 AI 智能体/IDE 的 MCP 配置格式不完全一样。本目录提供常见客户端的可复制模板。

所有模板都启动同一个本地 stdio MCP server：

```text
sa2-mcp
```

包发布到 npm 后，普通用户可以全局安装，让 `sa2-mcp` 进入 PATH：

```bash
npm install -g @sa2web/mcp
npx playwright install chromium --with-deps
```

如果是从本地 checkout 安装，先构建，再把当前目录全局安装：

```bash
cd E:\product
npm install
npx playwright install chromium --with-deps
npm run build
npm install -g .
```

普通 `npm install` 只安装当前 checkout 的依赖，不会把这个包自己的命令放进全局 PATH。开发时可以用 `npm link` 替代 `npm install -g .`。

## 选择模板

- Claude Code / Claude Desktop / Cursor / Windsurf / Cline / Roo Code：使用 `mcpServers` 模板。
- VS Code Copilot：使用 `configs/vscode/.vscode/mcp.json`，根字段是 `servers`。
- opencode：使用 `configs/opencode/opencode.json`，根字段是 `mcp`。
- Gemini CLI：使用 `configs/gemini-cli/settings.json`。
- Zed：使用 `configs/zed/settings.json`，根字段是 `context_servers`。
- Hermes Agent：将 `configs/hermes-agent/config.yaml` 合并到 `~/.hermes/config.yaml` 的 `mcp_servers`。
- OpenClaw：将 `configs/openclaw/openclaw.config.json5` 合并到 OpenClaw Gateway config 的 `mcp.servers`。

## 批量更新模板

替换所有模板中的 `SA2_LOGIN_URL` 和 `sa2-mcp` 路径：

```bash
node scripts/update-configs.mjs -login-url "https://www.test7878.com/agent/login?clientId=xxx&clientSecret=yyy"
```

脚本会同时更新 JSON、YAML、JSON5、PowerShell 和 shell 模板。URL 中包含 `&clientSecret=`，通常需要加引号。

## 智能体提示词

```text
需要访问网页时，使用 sa2-remote-browser MCP。
打开公网 URL：调用 sa2_open_target，参数为 { "type": "cloud", "url": "https://example.com" }。
打开 SaaS、工作空间或内部站点：先调用 sa2_list_available_targets，再把 targetId 传给 sa2_open_target。
页面打开后，调用 browser_snapshot 或 browser_extract_text。
点击和输入优先使用 browser_snapshot 返回的 ref。
发布、提交、删除、购买、授权、发送消息等有外部影响的动作必须先得到用户确认。
```

## Hermes 与 OpenClaw

Hermes Agent 原生支持 MCP client，配置字段为 `mcp_servers`。Hermes 可能会把工具名加前缀，例如 `mcp_sa2_remote_browser_sa2_open_target`。

OpenClaw 这里使用的是“OpenClaw 作为 MCP client 消费 SA2 MCP”的方式，配置字段为 `mcp.servers`。如果开启 sandbox，需要放行 `bundle-mcp` 或 `sa2-remote-browser__*`。
