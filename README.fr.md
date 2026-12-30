# SA2WEB MCP

[English](README.md) | [中文](README.zh.md) | [日本語](README.ja.md) | [한국어](README.ko.md) | Français | [Español](README.es.md) | [Русский](README.ru.md)

Sa2web MCP permet aux agents IA de piloter le système de navigation Sa2web avec Playwright et de travailler dans les espaces qui leur sont autorisés.

## Installation en production

Installez Node.js et npm sur la machine qui héberge le serveur MCP. Installez Chromium avec le compte qui exécutera le service.

```bash
npm install -g @sa2web/mcp
npx playwright install chromium
```

Si votre client utilise `mcpServers`, déclarez `sa2-mcp` comme serveur stdio local. Remplacez l’URL de l’exemple par l’URL de connexion fournie par votre administrateur pour cet agent.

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

Utilisez le gestionnaire de secrets du client pour fournir `SA2_LOGIN_URL`. Gardez les identifiants hors du dépôt et la vérification des certificats TLS activée. Pour afficher le navigateur, réglez `SA2_HEADLESS` sur `false`.

Les anciens liens avec `clientId` et `clientSecret` restent compatibles. Dans `.env`, placez toute la valeur de `SA2_LOGIN_URL` entre guillemets pour conserver `#grant=…`. ONCE permet une seule connexion, TIMED autorise les reconnexions jusqu’à l’échéance et DEVICE conserve la liaison dans `~/.sa2-mcp/devices` ou `SA2_DEVICE_DIR`. Utilisez un lien par assistant et protégez ce dossier.

## Connexion et choix de l’espace de travail

Reconnectez le serveur et appelez `sa2_help`. Dans les résultats de `sa2_list_available_targets`, vérifiez le nom du site et celui du compte. Transmettez le `targetId` correspondant à `sa2_open_target`. Remplacez l’identifiant ci-dessous par le vôtre.

```json
{"targetId":"workspace:34"}
```

```json
{"type":"cloud","url":"https://example.com"}
```

La ligne de commande utilise les mêmes variables d’environnement. Lancez `sa2 shell` pour garder la session ouverte.

```bash
sa2 targets
sa2 open --target-id workspace:34
sa2 shell
```

## Navigation et envoi de fichiers

**Lecture et capture**

`get_page_url`, `page_overview`, `page_read`, `page_rank`, `page_snapshot`, `page_retrieve`, `page_find`, `snapshot`, `dom`, `screenshot`, `canvas_capture`

**Actions**

`click`, `press_key`, `search`, `input`, `paste`, `set_checked`, `select_option`, `scroll`, `move_mouse`, `drag`

**Navigation et attente**

`go_url`, `back`, `forward`, `reload`, `sleep`

Commencez par `page_overview`, puis recherchez un élément avec `page_read` ou `page_find`. Passez sa référence `ref` à `click` ou `input`. Actualisez les références après chaque changement de page.

Avec les autorisations nécessaires, `screenshot` renvoie une image PNG. Le moteur vérifie les droits de copie et les règles DLP avant de répondre à `get_page_url`. Cet outil est masqué si l’URL est chiffrée.

Pour `browser_file_upload`, indiquez un chemin accessible au serveur MCP et un sélecteur CSS ou une référence comme `e1` issue de `browser_snapshot`. Après confirmation du moteur, vérifiez l’envoi final sur le site. Le code `RBI_UPLOAD_BLOCKED` indique un blocage par la politique de sécurité.

```json
{"selector":"input[type=file]","path":"/data/example.png"}
```

## Chat et intervention humaine

Consultez les destinataires autorisés avec `sa2_list_communication_targets`, puis envoyez une notification avec `sa2_chat_send_message`. Le choix d’un destinataire pour une demande d’approbation ne vaut pas autorisation.

Demandez une intervention avec `sa2_request_handoff`. Vérifiez que la personne a confirmé la fin de son intervention avec `sa2_request_get` avant de reprendre.
Utilisez `sa2_request_wait` pour attendre une réponse ou `sa2_request_cancel` pour annuler une demande en attente.

[Configuration](configs/README.fr.md) · [Guide de l’agent](docs/AGENT_USAGE.fr.md) · [OpenCode](docs/OPENCODE_USAGE.fr.md) · [Intervention humaine](docs/HUMAN_HANDOFF.md)
