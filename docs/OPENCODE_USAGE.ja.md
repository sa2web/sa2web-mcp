# opencode 統合ガイド

言語: [English](OPENCODE_USAGE.md) | [中文](OPENCODE_USAGE.zh.md) | 日本語 | [Français](OPENCODE_USAGE.fr.md) | [Español](OPENCODE_USAGE.es.md) | [Русский](OPENCODE_USAGE.ru.md)

opencode では、モデルが最初に `browser_open_login` を呼ばない場合があります。この MCP server は `SA2_LOGIN_URL` から origin を推定し、必要に応じてログイン URL を開いてから対象 URL を再試行します。

設定テンプレート: [configs/opencode/opencode.json](../configs/opencode/opencode.json)

この設定を使う前に、`sa2-mcp` が PATH から実行できることを確認してください。npm に公開済みの場合は `npm install -g @sa2web/mcp` + `npx playwright install chromium --with-deps` を使います。ローカル checkout では `npm install`、`npm run build` の後に `npm install -g .` または `npm link` を実行します。通常の `npm install` だけでは、このパッケージ自身のコマンドはグローバル PATH に追加されません。

推奨指示:

```text
Web アクセスが必要な場合は sa2-remote-browser MCP を使う。
公開 URL は sa2_open_target で開く。
SaaS、ワークスペース、内部サイトは sa2_list_available_targets のあと targetId を sa2_open_target に渡す。
ページを開いたら browser_snapshot または browser_extract_text を呼ぶ。
```
