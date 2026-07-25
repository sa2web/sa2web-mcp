# Modèles de configuration client MCP SA2

Langues : [English](README.md) | [中文](README.zh.md) | [日本語](README.ja.md) | Français | [Español](README.es.md) | [Русский](README.ru.md)

Ce répertoire fournit des modèles MCP prêts à copier pour les principaux clients.

Tous les modèles lancent le même serveur MCP stdio :

```text
sa2-mcp
```

Une fois le paquet publié sur npm, les utilisateurs peuvent l'installer globalement afin que `sa2-mcp` soit disponible dans le PATH :

```bash
npm install -g @sa2web/mcp
npx playwright install chromium --with-deps
```

Depuis un checkout local, construisez d'abord puis installez le dossier courant globalement :

```bash
cd E:\product
npm install
npx playwright install chromium --with-deps
npm run build
npm install -g .
```

Un simple `npm install` installe seulement les dépendances du checkout courant ; il n'ajoute pas les commandes de ce paquet au PATH global. Pour le développement, vous pouvez utiliser `npm link` au lieu de `npm install -g .`.

## Modèles

- Claude Desktop / Claude Code / Cursor / Windsurf / Cline / Roo Code : `mcpServers`
- VS Code Copilot : `configs/vscode/.vscode/mcp.json` (`servers`)
- opencode : `configs/opencode/opencode.json` (`mcp`)
- Gemini CLI : `configs/gemini-cli/settings.json`
- Zed : `configs/zed/settings.json` (`context_servers`)
- Hermes Agent : `configs/hermes-agent/config.yaml` (`mcp_servers`)
- OpenClaw : `configs/openclaw/openclaw.config.json5` (`mcp.servers`)

## Mise à jour globale

```bash
node scripts/update-configs.mjs -login-url "https://www.test7878.com/agent/login?clientId=xxx&clientSecret=yyy"
```

La commande met à jour les modèles JSON, YAML, JSON5, PowerShell et shell. Entourez l'URL de guillemets car elle contient `&clientSecret=`.

## Instruction agent

```text
Pour accéder au web, utiliser le serveur MCP sa2-remote-browser.
Pour une URL publique, appeler sa2_open_target avec { "type": "cloud", "url": "https://example.com" }.
Pour SaaS, workspace ou site interne, appeler sa2_list_available_targets puis passer targetId à sa2_open_target.
Après l'ouverture, appeler browser_snapshot ou browser_extract_text.
Pour cliquer ou saisir, privilégier les refs de browser_snapshot.
Demander confirmation avant toute action externe comme publier, supprimer, acheter, autoriser ou envoyer un message.
```
