# Руководство по интеграции агента

Языки: [English](AGENT_USAGE.md) | [中文](AGENT_USAGE.zh.md) | [日本語](AGENT_USAGE.ja.md) | [Français](AGENT_USAGE.fr.md) | [Español](AGENT_USAGE.es.md) | Русский

Руководство описывает подключение SA2 Playwright MCP wrapper к AI-агенту для навигации, извлечения текста, кликов, ввода и публикации.

## Базовый поток

```text
sa2_help
sa2_list_available_targets
sa2_open_target
browser_snapshot / browser_extract_text
```

Публичный URL:

```json
{ "type": "cloud", "url": "https://example.com" }
```

Для SaaS, workspace и внутренних сайтов выберите `targetId` через `sa2_list_available_targets`, затем откройте его через `sa2_open_target`.

## Конфигурация

После публикации пакета в npm добавьте `sa2-mcp` в PATH через `npm install -g @sa2web/mcp` + `npx playwright install chromium --with-deps`. Из локального checkout выполните `npm install`, `npm run build`, затем `npm install -g .` или `npm link`. Обычный `npm install` не добавляет команды самого пакета в глобальный PATH.

Шаблоны по платформам: [configs/README.ru.md](../configs/README.ru.md). Origin выводится из `SA2_LOGIN_URL`.

## iframe

Целевой сайт отображается в `iframe#rbi-frame`. DOM-инструменты предпочитают этот iframe и считают `page-load="true"` сигналом загрузки.

## Безопасность

Перед внешними действиями, такими как публикация, отправка, удаление, покупка, авторизация или отправка сообщений, нужно запросить подтверждение пользователя.
