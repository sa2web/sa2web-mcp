# Руководство по интеграции opencode

Языки: [English](OPENCODE_USAGE.md) | [中文](OPENCODE_USAGE.zh.md) | [日本語](OPENCODE_USAGE.ja.md) | [Français](OPENCODE_USAGE.fr.md) | [Español](OPENCODE_USAGE.es.md) | Русский

В opencode модель может не вызвать `browser_open_login` первой. MCP server выводит origin из `SA2_LOGIN_URL`, при необходимости открывает страницу входа и повторяет целевой URL.

Шаблон конфигурации: [configs/opencode/opencode.json](../configs/opencode/opencode.json)

Перед использованием этой конфигурации убедитесь, что `sa2-mcp` доступен в PATH. После публикации пакета в npm выполните `npm install -g @sa2web/mcp` + `npx playwright install chromium --with-deps`. Из локального checkout выполните `npm install`, `npm run build`, затем `npm install -g .` или `npm link`. Обычный `npm install` не выводит команды самого пакета в глобальный PATH.

Рекомендуемая инструкция:

```text
Для веб-доступа использовать sa2-remote-browser MCP.
Публичные URL открывать через sa2_open_target.
Для SaaS, workspace и внутренних сайтов вызвать sa2_list_available_targets и передать targetId в sa2_open_target.
После открытия страницы вызвать browser_snapshot или browser_extract_text.
```
