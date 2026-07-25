# Шаблоны конфигурации MCP-клиентов SA2

Языки: [English](README.md) | [中文](README.zh.md) | [日本語](README.ja.md) | [Français](README.fr.md) | [Español](README.es.md) | Русский

В этом каталоге находятся готовые шаблоны MCP для популярных клиентов.

Все шаблоны запускают один и тот же stdio MCP server:

```text
sa2-mcp
```

После публикации пакета в npm пользователи могут установить его глобально, чтобы `sa2-mcp` был доступен в PATH:

```bash
npm install -g @sa2web/mcp
npx playwright install chromium --with-deps
```

Из локального checkout сначала соберите проект, затем установите текущую папку глобально:

```bash
cd E:\product
npm install
npx playwright install chromium --with-deps
npm run build
npm install -g .
```

Обычный `npm install` устанавливает только зависимости текущего checkout; он не добавляет команды самого пакета в глобальный PATH. Для разработки можно использовать `npm link` вместо `npm install -g .`.

## Шаблоны

- Claude Desktop / Claude Code / Cursor / Windsurf / Cline / Roo Code: `mcpServers`
- VS Code Copilot: `configs/vscode/.vscode/mcp.json` (`servers`)
- opencode: `configs/opencode/opencode.json` (`mcp`)
- Gemini CLI: `configs/gemini-cli/settings.json`
- Zed: `configs/zed/settings.json` (`context_servers`)
- Hermes Agent: `configs/hermes-agent/config.yaml` (`mcp_servers`)
- OpenClaw: `configs/openclaw/openclaw.config.json5` (`mcp.servers`)

## Массовое обновление

```bash
node scripts/update-configs.mjs -login-url "https://www.test7878.com/agent/login?clientId=xxx&clientSecret=yyy"
```

Команда обновляет JSON, YAML, JSON5, PowerShell и shell-шаблоны. URL содержит `&clientSecret=`, поэтому заключайте его в кавычки.

## Инструкция для агента

```text
Для веб-доступа использовать MCP server sa2-remote-browser.
Для публичных URL вызывать sa2_open_target с { "type": "cloud", "url": "https://example.com" }.
Для SaaS, workspace и внутренних сайтов сначала вызвать sa2_list_available_targets, затем передать targetId в sa2_open_target.
После открытия страницы вызвать browser_snapshot или browser_extract_text.
Для кликов и ввода предпочитать refs из browser_snapshot.
Перед публикацией, удалением, покупкой, авторизацией или отправкой сообщений спрашивать подтверждение пользователя.
```
