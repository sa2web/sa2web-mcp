# SA2WEB MCP

[English](README.md) | [中文](README.zh.md) | 日本語 | [한국어](README.ko.md) | [Français](README.fr.md) | [Español](README.es.md) | [Русский](README.ru.md)

Sa2web MCP は Playwright を通じてブラウザーシステムを操作し、エージェントが許可されたワークスペースで作業できるようにします。

## 本番環境への導入

MCP サーバーを実行するマシンに Node.js と npm を用意し、サービスの実行ユーザーで Chromium をインストールします。

```bash
npm install -g @sa2web/mcp
npx playwright install chromium
```

`mcpServers` を使うクライアントでは `sa2-mcp` をローカルの stdio サーバーとして登録します。例の URL を管理者が発行したエージェント用ログイン URL に置き換えてください。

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

`SA2_LOGIN_URL` はクライアントのシークレット管理機能で渡し、認証情報をリポジトリに保存しないでください。TLS 証明書の検証は有効にしておきます。画面を表示するには `SA2_HEADLESS` を `false` にします。

従来の `clientId` と `clientSecret` を含むリンクも引き続き利用できます。`.env` では `#grant=…` を含む `SA2_LOGIN_URL` 全体を引用符で囲みます。ONCE はログイン 1 回限り、TIMED は期限内の再ログインが可能です。DEVICE は `~/.sa2-mcp/devices` または `SA2_DEVICE_DIR` に端末の認証情報を保存します。アシスタントごとにリンクを発行し、このフォルダーを保護してください。

## 接続とワークスペースの選択

再接続後、`sa2_help` で接続を確認します。`sa2_list_available_targets` の一覧でサイト名とアカウント名の両方を確認し、該当する `targetId` を `sa2_open_target` に渡します。下の ID は例です。

```json
{"targetId":"workspace:34"}
```

```json
{"type":"cloud","url":"https://example.com"}
```

コマンドラインでも同じ環境変数を使います。`sa2 shell` でセッションを維持できます。

```bash
sa2 targets
sa2 open --target-id workspace:34
sa2 shell
```

## ページ操作とファイルのアップロード

**読み取りと画面取得**

`get_page_url`, `page_overview`, `page_read`, `page_rank`, `page_snapshot`, `page_retrieve`, `page_find`, `snapshot`, `dom`, `screenshot`, `canvas_capture`

**操作**

`click`, `press_key`, `search`, `input`, `paste`, `set_checked`, `select_option`, `scroll`, `move_mouse`, `drag`

**移動と待機**

`go_url`, `back`, `forward`, `reload`, `sleep`

`page_overview` で全体を把握し、`page_read` または `page_find` で要素を探します。取得した `ref` を `click` や `input` に渡します。ページ遷移後は再取得してください。

`screenshot` は権限がある場合に PNG を返します。`get_page_url` は Engine のコピー権限と DLP の確認を受けます。URL が暗号化されている場合、このツールは表示されません。

`browser_file_upload` には MCP サーバーから読めるファイルのパスと、CSS セレクターまたは `browser_snapshot` の `e1` 形式の参照を指定します。Engine の受け付け後、送信先で完了を確認します。`RBI_UPLOAD_BLOCKED` はポリシーによる拒否です。

```json
{"selector":"input[type=file]","path":"/data/example.png"}
```

## チャットと有人対応

`sa2_list_communication_targets` で許可された宛先を調べ、`sa2_chat_send_message` で通知します。承認用の宛先を選んでも承認は得られません。

人の操作が必要な場合は `sa2_request_handoff` で依頼し、`sa2_request_get` で完了を確認してから続行します。
依頼の結果を待つには `sa2_request_wait`、保留中の依頼を取り消すには `sa2_request_cancel` を使います。

[クライアント設定](configs/README.ja.md) · [操作ガイド](docs/AGENT_USAGE.ja.md) · [OpenCode](docs/OPENCODE_USAGE.ja.md) · [有人対応](docs/HUMAN_HANDOFF.md)
