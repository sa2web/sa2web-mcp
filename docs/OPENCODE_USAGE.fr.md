# Guide d'intégration opencode

Langues : [English](OPENCODE_USAGE.md) | [中文](OPENCODE_USAGE.zh.md) | [日本語](OPENCODE_USAGE.ja.md) | Français | [Español](OPENCODE_USAGE.es.md) | [Русский](OPENCODE_USAGE.ru.md)

Dans opencode, le modèle peut ne pas appeler `browser_open_login` en premier. Ce serveur MCP déduit l'origin depuis `SA2_LOGIN_URL`, ouvre la page de connexion si nécessaire, puis réessaie l'URL cible.

Modèle de configuration : [configs/opencode/opencode.json](../configs/opencode/opencode.json)

Avant d'utiliser cette configuration, vérifiez que `sa2-mcp` est disponible dans le PATH. Une fois le paquet publié sur npm, utilisez `npm install -g @sa2web/mcp` + `npx playwright install chromium --with-deps`. Depuis un checkout local, exécutez `npm install`, `npm run build`, puis `npm install -g .` ou `npm link`. Un simple `npm install` n'expose pas les commandes de ce paquet dans le PATH global.

Instruction recommandée :

```text
Pour accéder au web, utiliser sa2-remote-browser MCP.
Ouvrir les URL publiques avec sa2_open_target.
Pour SaaS, workspace ou site interne, appeler sa2_list_available_targets puis passer targetId à sa2_open_target.
Après ouverture, appeler browser_snapshot ou browser_extract_text.
```
