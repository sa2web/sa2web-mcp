# Guide d'intégration agent

Langues : [English](AGENT_USAGE.md) | [中文](AGENT_USAGE.zh.md) | [日本語](AGENT_USAGE.ja.md) | Français | [Español](AGENT_USAGE.es.md) | [Русский](AGENT_USAGE.ru.md)

Ce guide explique comment connecter le wrapper SA2 Playwright MCP à un agent IA pour naviguer, extraire du texte, cliquer, saisir et publier.

## Flux de base

```text
sa2_help
sa2_list_available_targets
sa2_open_target
browser_snapshot / browser_extract_text
```

URL publique :

```json
{ "type": "cloud", "url": "https://example.com" }
```

Pour SaaS, workspace ou site interne, choisir un `targetId` avec `sa2_list_available_targets`, puis l'ouvrir avec `sa2_open_target`.

## Configuration

Une fois le paquet publié sur npm, installez `sa2-mcp` dans le PATH avec `npm install -g @sa2web/mcp` + `npx playwright install chromium --with-deps`. Depuis un checkout local, exécutez `npm install`, `npm run build`, puis `npm install -g .` ou `npm link`. Un simple `npm install` n'ajoute pas les commandes de ce paquet au PATH global.

Voir les modèles par plateforme : [configs/README.fr.md](../configs/README.fr.md). L'origin est déduit de `SA2_LOGIN_URL`.

## iframe

Le site cible est rendu dans `iframe#rbi-frame`. Les outils DOM privilégient cet iframe et considèrent `page-load="true"` comme le signal de chargement.

## Sécurité

Demander confirmation avant toute action externe : publier, soumettre, supprimer, acheter, autoriser ou envoyer un message.
