# SA2WEB MCP

[English](README.md) | [中文](README.zh.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Français](README.fr.md) | [Español](README.es.md) | Русский

Sa2web MCP позволяет ИИ-агентам управлять браузерной системой Sa2web через Playwright и работать в доступных им рабочих пространствах.

## Установка в рабочей среде

Установите Node.js и npm на компьютере, где будет работать сервер MCP. Установите Chromium от имени пользователя, который будет запускать службу.

```bash
npm install -g @sa2web/mcp
npx playwright install chromium
```

Если клиент использует `mcpServers`, зарегистрируйте `sa2-mcp` как локальный сервер stdio. Замените URL в примере адресом входа, который администратор выдал агенту.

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

Передавайте `SA2_LOGIN_URL` через хранилище секретов клиента. Не сохраняйте учётные данные в репозитории. Оставьте проверку сертификатов TLS включённой. Чтобы видеть окно браузера, задайте `SA2_HEADLESS` значение `false`.

Старые ссылки с `clientId` и `clientSecret` продолжают работать. В файле `.env` заключайте значение `SA2_LOGIN_URL` целиком в кавычки, чтобы сохранить `#grant=…`. ONCE разрешает один вход, TIMED допускает повторный вход до истечения срока, а DEVICE сохраняет привязку в `~/.sa2-mcp/devices` или `SA2_DEVICE_DIR`. Выдавайте отдельную ссылку каждому помощнику и защищайте эту папку.

## Подключение и выбор рабочего пространства

Переподключите сервер и вызовите `sa2_help`. В результатах `sa2_list_available_targets` найдите запись по названию сайта и имени учётной записи. Передайте её `targetId` в `sa2_open_target`. Замените идентификатор в примере своим.

```json
{"targetId":"workspace:34"}
```

```json
{"type":"cloud","url":"https://example.com"}
```

Командная строка использует те же переменные окружения. Для сохранения сеанса между командами запустите `sa2 shell`.

```bash
sa2 targets
sa2 open --target-id workspace:34
sa2 shell
```

## Работа со страницей и загрузка файлов

**Чтение и снимки экрана**

`get_page_url`, `page_overview`, `page_read`, `page_rank`, `page_snapshot`, `page_retrieve`, `page_find`, `snapshot`, `dom`, `screenshot`, `canvas_capture`

**Действия**

`click`, `press_key`, `search`, `input`, `paste`, `set_checked`, `select_option`, `scroll`, `move_mouse`, `drag`

**Навигация и ожидание**

`go_url`, `back`, `forward`, `reload`, `sleep`

Откройте обзор через `page_overview` и найдите элемент с помощью `page_read` или `page_find`. Передайте его `ref` в `click` или `input`. После перехода на другую страницу получите новые ссылки на элементы.

При наличии разрешения `screenshot` возвращает изображение PNG. Перед ответом на `get_page_url` движок проверяет права на копирование и правила DLP. При шифровании URL инструмент скрыт.

Для `browser_file_upload` укажите путь, доступный серверу MCP, и CSS-селектор или ссылку вида `e1` из `browser_snapshot`. После подтверждения движка проверьте отправку на самом сайте. Код `RBI_UPLOAD_BLOCKED` означает блокировку по правилам безопасности.

```json
{"selector":"input[type=file]","path":"/data/example.png"}
```

## Чат и помощь пользователя

Узнайте список разрешённых адресатов через `sa2_list_communication_targets` и отправьте уведомление через `sa2_chat_send_message`. Сам выбор адресата для согласования не даёт разрешения на операцию.

Запросите помощь через `sa2_request_handoff`. Перед продолжением убедитесь через `sa2_request_get`, что пользователь подтвердил завершение работы.
Чтобы дождаться ответа, вызовите `sa2_request_wait`. Чтобы отменить ожидающий запрос, вызовите `sa2_request_cancel`.

[Настройка](configs/README.ru.md) · [Руководство](docs/AGENT_USAGE.ru.md) · [OpenCode](docs/OPENCODE_USAGE.ru.md) · [Помощь пользователя](docs/HUMAN_HANDOFF.md)
