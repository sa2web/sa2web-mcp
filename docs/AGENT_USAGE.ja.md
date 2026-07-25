# エージェント統合ガイド

言語: [English](AGENT_USAGE.md) | [中文](AGENT_USAGE.zh.md) | 日本語 | [Français](AGENT_USAGE.fr.md) | [Español](AGENT_USAGE.es.md) | [Русский](AGENT_USAGE.ru.md)

SA2 Playwright MCP wrapper を AI エージェントに接続し、閲覧、抽出、クリック、入力、公開操作を行う方法を説明します。

## 基本フロー

```text
sa2_help
sa2_list_available_targets
sa2_open_target
browser_snapshot / browser_extract_text
```

公開 URL:

```json
{ "type": "cloud", "url": "https://example.com" }
```

SaaS、ワークスペース、内部サイトは `sa2_list_available_targets` で `targetId` を選び、`sa2_open_target` に渡します。

## 設定

npm に公開済みの場合、`npm install -g @sa2web/mcp` + `npx playwright install chromium --with-deps` で `sa2-mcp` を PATH に追加してください。ローカル checkout では `npm install`、`npm run build` の後に `npm install -g .` または `npm link` を実行します。通常の `npm install` だけでは、このパッケージ自身のコマンドはグローバル PATH に追加されません。

プラットフォーム別テンプレートは [configs/README.ja.md](../configs/README.ja.md) を参照してください。`SA2_LOGIN_URL` から origin を推定します。

## iframe

対象サイトは `iframe#rbi-frame` に表示されます。DOM ツールはこの iframe を優先し、`page-load="true"` をロード完了として扱います。

## 安全ルール

公開、送信、削除、購入、承認、メッセージ送信など外部に影響する操作は、必ずユーザー確認後に実行してください。
