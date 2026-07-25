# SA2 MCP クライアント設定テンプレート

言語: [English](README.md) | [中文](README.zh.md) | 日本語 | [Français](README.fr.md) | [Español](README.es.md) | [Русский](README.ru.md)

このディレクトリには、主要な MCP クライアント向けのコピー可能な設定テンプレートがあります。

すべてのテンプレートは同じ stdio MCP server を起動します:

```text
sa2-mcp
```

npm に公開済みの場合、通常利用では `sa2-mcp` が PATH から実行できるようにグローバルインストールします。

```bash
npm install -g @sa2web/mcp
npx playwright install chromium --with-deps
```

ローカル checkout から使う場合は、先にビルドしてから現在のフォルダをグローバルインストールします。

```bash
cd E:\product
npm install
npx playwright install chromium --with-deps
npm run build
npm install -g .
```

通常の `npm install` は現在の checkout の依存関係だけをインストールし、このパッケージ自身のコマンドをグローバル PATH には追加しません。開発時は `npm install -g .` の代わりに `npm link` も使えます。

## テンプレート

- Claude Desktop / Claude Code / Cursor / Windsurf / Cline / Roo Code: `mcpServers`
- VS Code Copilot: `configs/vscode/.vscode/mcp.json` (`servers`)
- opencode: `configs/opencode/opencode.json` (`mcp`)
- Gemini CLI: `configs/gemini-cli/settings.json`
- Zed: `configs/zed/settings.json` (`context_servers`)
- Hermes Agent: `configs/hermes-agent/config.yaml` (`mcp_servers`)
- OpenClaw: `configs/openclaw/openclaw.config.json5` (`mcp.servers`)

## 一括更新

```bash
node scripts/update-configs.mjs -login-url "https://www.test7878.com/agent/login?clientId=xxx&clientSecret=yyy"
```

このコマンドは JSON、YAML、JSON5、PowerShell、shell テンプレートを更新します。`&clientSecret=` を含む URL は引用符で囲んでください。

## エージェント向け指示

```text
Web アクセスが必要な場合は sa2-remote-browser MCP を使う。
公開 URL は sa2_open_target { "type": "cloud", "url": "https://example.com" } で開く。
SaaS、ワークスペース、内部サイトは sa2_list_available_targets のあと targetId を sa2_open_target に渡す。
ページを開いたら browser_snapshot または browser_extract_text を呼ぶ。
クリックと入力は browser_snapshot の ref を優先する。
外部に影響する送信、削除、購入、承認、メッセージ送信は必ずユーザー確認を取る。
```
