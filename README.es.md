# SA2WEB MCP

[English](README.md) | [中文](README.zh.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | [Français](README.fr.md) | Español | [Русский](README.ru.md)

Sa2web MCP permite a los agentes de IA controlar el sistema de navegación de Sa2web mediante Playwright y trabajar en los espacios autorizados.

## Instalación en producción

Instala Node.js y npm en el equipo que ejecutará el servidor MCP. Instala Chromium con la cuenta que ejecutará el servicio.

```bash
npm install -g @sa2web/mcp
npx playwright install chromium
```

Si tu cliente usa `mcpServers`, registra `sa2-mcp` como servidor stdio local. Sustituye la URL del ejemplo por la URL de acceso que el administrador haya generado para el agente.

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

Proporciona `SA2_LOGIN_URL` mediante el gestor de secretos del cliente. Mantén las credenciales fuera del repositorio y la verificación de certificados TLS activada. Para mostrar el navegador, configura `SA2_HEADLESS` en `false`.

El enlace anterior con `clientId` y `clientSecret` sigue funcionando. Para los enlaces nuevos, conserva `#grant=…` y pon toda la URL de `SA2_LOGIN_URL` entre comillas en `.env`. ONCE admite un inicio de sesión, TIMED permite volver a entrar hasta el vencimiento y DEVICE conserva la vinculación en `~/.sa2-mcp/devices` o `SA2_DEVICE_DIR`. Usa un enlace por asistente y protege esa carpeta.

## Conexión y selección del espacio de trabajo

Vuelve a conectar el servidor y ejecuta `sa2_help`. Busca en `sa2_list_available_targets` la entrada que coincida con el sitio y la cuenta. Pasa su `targetId` a `sa2_open_target`. Sustituye el identificador del ejemplo por el tuyo.

```json
{"targetId":"workspace:34"}
```

```json
{"type":"cloud","url":"https://example.com"}
```

La línea de comandos usa las mismas variables de entorno. Ejecuta `sa2 shell` para mantener la sesión abierta.

```bash
sa2 targets
sa2 open --target-id workspace:34
sa2 shell
```

## Navegación y carga de archivos

**Lectura y captura**

`get_page_url`, `page_overview`, `page_read`, `page_rank`, `page_snapshot`, `page_retrieve`, `page_find`, `snapshot`, `dom`, `screenshot`, `canvas_capture`

**Acciones**

`click`, `press_key`, `search`, `input`, `paste`, `set_checked`, `select_option`, `scroll`, `move_mouse`, `drag`

**Navegación y espera**

`go_url`, `back`, `forward`, `reload`, `sleep`

Consulta `page_overview` y busca el elemento con `page_read` o `page_find`. Pasa su `ref` a `click` o `input`. Obtén nuevas referencias después de cambiar de página.

Con los permisos necesarios, `screenshot` devuelve una imagen PNG. El motor comprueba los permisos de copia y las políticas DLP antes de responder a `get_page_url`. La herramienta se oculta si la URL está cifrada.

Para `browser_file_upload`, indica una ruta accesible desde el servidor MCP y un selector CSS o una referencia como `e1` obtenida de `browser_snapshot`. Tras la confirmación del motor, verifica el envío final en el sitio. El código `RBI_UPLOAD_BLOCKED` indica un bloqueo por política de seguridad.

```json
{"selector":"input[type=file]","path":"/data/example.png"}
```

## Chat y asistencia humana

Consulta los destinatarios autorizados con `sa2_list_communication_targets` y envía una notificación con `sa2_chat_send_message`. Elegir al destinatario de una solicitud de aprobación no concede autorización.

Solicita ayuda con `sa2_request_handoff`. Antes de continuar, usa `sa2_request_get` para comprobar que la persona haya confirmado que terminó.
Usa `sa2_request_wait` para esperar una respuesta o `sa2_request_cancel` para cancelar una solicitud pendiente.

[Configuración](configs/README.es.md) · [Guía del agente](docs/AGENT_USAGE.es.md) · [OpenCode](docs/OPENCODE_USAGE.es.md) · [Asistencia humana](docs/HUMAN_HANDOFF.md)
