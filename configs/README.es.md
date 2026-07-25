# Plantillas de configuración MCP SA2

Idiomas: [English](README.md) | [中文](README.zh.md) | [日本語](README.ja.md) | [Français](README.fr.md) | Español | [Русский](README.ru.md)

Este directorio contiene plantillas MCP listas para copiar para clientes populares.

Todas las plantillas inician el mismo servidor MCP stdio:

```text
sa2-mcp
```

Cuando el paquete esté publicado en npm, los usuarios pueden instalarlo globalmente para que `sa2-mcp` esté disponible en el PATH:

```bash
npm install -g @sa2web/mcp
npx playwright install chromium --with-deps
```

Desde un checkout local, compile primero y luego instale la carpeta actual globalmente:

```bash
cd E:\product
npm install
npx playwright install chromium --with-deps
npm run build
npm install -g .
```

Un `npm install` normal solo instala las dependencias del checkout actual; no agrega los comandos propios de este paquete al PATH global. Para desarrollo, puede usar `npm link` en lugar de `npm install -g .`.

## Plantillas

- Claude Desktop / Claude Code / Cursor / Windsurf / Cline / Roo Code: `mcpServers`
- VS Code Copilot: `configs/vscode/.vscode/mcp.json` (`servers`)
- opencode: `configs/opencode/opencode.json` (`mcp`)
- Gemini CLI: `configs/gemini-cli/settings.json`
- Zed: `configs/zed/settings.json` (`context_servers`)
- Hermes Agent: `configs/hermes-agent/config.yaml` (`mcp_servers`)
- OpenClaw: `configs/openclaw/openclaw.config.json5` (`mcp.servers`)

## Actualización masiva

```bash
node scripts/update-configs.mjs -login-url "https://www.test7878.com/agent/login?clientId=xxx&clientSecret=yyy"
```

El comando actualiza JSON, YAML, JSON5, PowerShell y shell. Use comillas porque la URL contiene `&clientSecret=`.

## Instrucción para agentes

```text
Cuando se necesite acceso web, usar el MCP sa2-remote-browser.
Para URL públicas, llamar sa2_open_target con { "type": "cloud", "url": "https://example.com" }.
Para SaaS, espacios de trabajo o sitios internos, llamar primero sa2_list_available_targets y pasar targetId a sa2_open_target.
Después de abrir una página, llamar browser_snapshot o browser_extract_text.
Para clics y escritura, preferir refs devueltas por browser_snapshot.
Pedir confirmación antes de publicar, eliminar, comprar, autorizar o enviar mensajes.
```
