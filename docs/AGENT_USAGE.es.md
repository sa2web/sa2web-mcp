# Guía de integración de agentes

Idiomas: [English](AGENT_USAGE.md) | [中文](AGENT_USAGE.zh.md) | [日本語](AGENT_USAGE.ja.md) | [Français](AGENT_USAGE.fr.md) | Español | [Русский](AGENT_USAGE.ru.md)

Esta guía explica cómo conectar el wrapper SA2 Playwright MCP a un agente de IA para navegar, extraer texto, hacer clic, escribir y publicar.

## Flujo básico

```text
sa2_help
sa2_list_available_targets
sa2_open_target
browser_snapshot / browser_extract_text
```

URL pública:

```json
{ "type": "cloud", "url": "https://example.com" }
```

Para SaaS, espacios de trabajo o sitios internos, elija un `targetId` con `sa2_list_available_targets` y ábralo con `sa2_open_target`.

## Configuración

Cuando el paquete esté publicado en npm, agregue `sa2-mcp` al PATH con `npm install -g @sa2web/mcp` + `npx playwright install chromium --with-deps`. Desde un checkout local, ejecute `npm install`, `npm run build` y luego `npm install -g .` o `npm link`. Un `npm install` normal no agrega los comandos propios de este paquete al PATH global.

Consulte las plantillas por plataforma: [configs/README.es.md](../configs/README.es.md). El origin se infiere de `SA2_LOGIN_URL`.

## iframe

El sitio objetivo se renderiza dentro de `iframe#rbi-frame`. Las herramientas DOM prefieren ese iframe y usan `page-load="true"` como señal de carga.

## Seguridad

Pedir confirmación antes de acciones externas: publicar, enviar, eliminar, comprar, autorizar o mandar mensajes.
