# SA2WEB MCP

言語: [English](README.md) | [中文](README.zh.md) | 日本語 | [Français](README.fr.md) | [Español](README.es.md) | [Русский](README.ru.md)

このプロジェクトは、DOM ベースの SA2 リモートブラウザを MCP tools として公開します。Claude Code、Cursor、Windsurf、opencode、Hermes Agent、OpenClaw などのエージェントから利用できます。

ターゲットサイトは `iframe#rbi-frame` 内に表示されます。`browser_snapshot`、`browser_extract_text`、`browser_click`、`browser_type`、`browser_wait` はこの iframe を優先して操作します。

## 推奨フロー

```text
sa2_help
  -> sa2_list_available_targets
  -> sa2_open_target
  -> browser_snapshot または browser_extract_text
  -> browser_click / browser_type / browser_press / browser_wait
```

公開 URL を開く:

```json
{
  "type": "cloud",
  "url": "https://example.com"
}
```

SaaS、ワークスペース、内部サイトを開く場合は、先に `sa2_list_available_targets` を呼び、返された `targetId` を `sa2_open_target` に渡します。

## インストール

npm に公開済みの場合、通常利用では `sa2`、`sa2-browser`、`sa2-mcp` が PATH から実行できるようにグローバルインストールします。

```bash
npm install -g @sa2web/mcp
npx playwright install chromium --with-deps
```

ローカル checkout から使う場合は、先にビルドしてから現在のフォルダをグローバルインストールします。

```bash
npm install
npx playwright install chromium --with-deps
npm run build
npm install -g .
```

通常の `npm install` は現在の checkout の依存関係だけをインストールし、このパッケージ自身のコマンドをグローバル PATH には追加しません。開発時は `npm run build` の後に `npm link` を使っても構いません。

## 設定

プラットフォーム別の MCP テンプレートは [configs/README.ja.md](configs/README.ja.md) を参照してください。

`SA2_LOGIN_URL` からリモートブラウザの origin を自動推定します。`SA2_REMOTE_BROWSER_PREFIX` と `SA2_REMOTE_BROWSER_BASE_URL` は不要です。

## 一括更新

```bash
node scripts/update-configs.mjs -login-url "https://www.test7878.com/agent/login?clientId=xxx&clientSecret=yyy"
```
