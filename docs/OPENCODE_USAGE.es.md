# Guía de integración opencode

Idiomas: [English](OPENCODE_USAGE.md) | [中文](OPENCODE_USAGE.zh.md) | [日本語](OPENCODE_USAGE.ja.md) | [Français](OPENCODE_USAGE.fr.md) | Español | [Русский](OPENCODE_USAGE.ru.md)

En opencode, el modelo puede no llamar primero a `browser_open_login`. Este servidor MCP infiere el origin desde `SA2_LOGIN_URL`, abre la página de login si hace falta y reintenta la URL objetivo.

Plantilla de configuración: [configs/opencode/opencode.json](../configs/opencode/opencode.json)

Antes de usar esta configuración, confirme que `sa2-mcp` está disponible en el PATH. Cuando el paquete esté publicado en npm, use `npm install -g @sa2web/mcp` + `npx playwright install chromium --with-deps`. Desde un checkout local, ejecute `npm install`, `npm run build` y luego `npm install -g .` o `npm link`. Un `npm install` normal no expone los comandos propios de este paquete en el PATH global.

Instrucción recomendada:

```text
Cuando se necesite acceso web, usar sa2-remote-browser MCP.
Abrir URL públicas con sa2_open_target.
Para SaaS, espacios de trabajo o sitios internos, llamar sa2_list_available_targets y pasar targetId a sa2_open_target.
Después de abrir una página, llamar browser_snapshot o browser_extract_text.
```
