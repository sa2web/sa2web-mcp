# SA2WEB MCP

[English](README.md) | [中文](README.zh.md) | [日本語](README.ja.md) | 한국어 | [Français](README.fr.md) | [Español](README.es.md) | [Русский](README.ru.md)

Sa2web MCP를 사용하면 AI 에이전트가 Playwright로 브라우저 시스템을 제어하고 접근 권한이 있는 작업 공간에서 작업할 수 있습니다.

## 운영 환경 설치

MCP 서버를 실행할 컴퓨터에 Node.js와 npm을 설치합니다. 서비스를 실행할 계정으로 Chromium을 설치합니다.

```bash
npm install -g @sa2web/mcp
npx playwright install chromium
```

`mcpServers`를 사용하는 클라이언트에서는 `sa2-mcp`를 로컬 stdio 서버로 등록합니다. 예시 URL을 관리자가 발급한 에이전트 로그인 URL로 바꾸세요.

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

클라이언트의 비밀 관리 기능으로 `SA2_LOGIN_URL`을 전달하고 인증 정보를 저장소에 커밋하지 마세요. TLS 인증서 검증은 켜 둡니다. 브라우저 창을 표시하려면 `SA2_HEADLESS`를 `false`로 설정합니다.

기존 `clientId`, `clientSecret` 링크도 계속 사용할 수 있습니다. `.env`에서는 `#grant=…`를 포함한 `SA2_LOGIN_URL` 전체를 따옴표로 감싸세요. ONCE는 한 번만 로그인할 수 있고, TIMED는 만료 전까지 다시 로그인할 수 있습니다. DEVICE는 기기 인증 정보를 `~/.sa2-mcp/devices` 또는 `SA2_DEVICE_DIR`에 저장합니다. 도우미마다 별도의 링크를 발급하고 이 폴더를 보호하세요.

## 연결 확인과 작업 공간 선택

서버에 다시 연결한 후 `sa2_help`로 연결을 확인합니다. `sa2_list_available_targets`에서 사이트 이름과 계정 이름이 모두 일치하는 항목을 찾습니다. 해당 `targetId`를 `sa2_open_target`에 전달합니다. 아래 ID는 예시입니다.

```json
{"targetId":"workspace:34"}
```

```json
{"type":"cloud","url":"https://example.com"}
```

명령줄에서도 같은 환경 변수를 사용합니다. 세션을 유지하려면 `sa2 shell`을 실행하세요.

```bash
sa2 targets
sa2 open --target-id workspace:34
sa2 shell
```

## 페이지 조작과 파일 업로드

**페이지 읽기 및 캡처**

`get_page_url`, `page_overview`, `page_read`, `page_rank`, `page_snapshot`, `page_retrieve`, `page_find`, `snapshot`, `dom`, `screenshot`, `canvas_capture`

**상호작용**

`click`, `press_key`, `search`, `input`, `paste`, `set_checked`, `select_option`, `scroll`, `move_mouse`, `drag`

**이동 및 대기**

`go_url`, `back`, `forward`, `reload`, `sleep`

`page_overview`로 페이지를 확인하고 `page_read` 또는 `page_find`로 요소를 찾습니다. 반환된 `ref`를 `click`이나 `input`에 전달합니다. 페이지를 이동하면 참조를 다시 가져옵니다.

`screenshot`은 권한이 있으면 PNG를 반환합니다. `get_page_url`은 Engine의 복사 권한과 DLP 검사를 거칩니다. URL이 암호화되면 이 도구가 숨겨집니다.

`browser_file_upload`에 MCP 서버가 읽을 수 있는 파일 경로와 CSS 선택자 또는 `browser_snapshot`의 `e1` 형식 참조를 전달합니다. Engine이 파일을 받으면 대상 사이트에서 최종 제출 여부를 확인합니다. `RBI_UPLOAD_BLOCKED`는 정책에 따른 차단을 뜻합니다.

```json
{"selector":"input[type=file]","path":"/data/example.png"}
```

## 채팅과 사용자 지원

`sa2_list_communication_targets`에서 허용된 수신자를 확인한 뒤 `sa2_chat_send_message`로 알림을 보냅니다. 승인 메시지의 수신자를 선택하는 것만으로는 승인이 이루어지지 않습니다.

사용자 조작이 필요하면 `sa2_request_handoff`로 요청하고 `sa2_request_get`으로 완료 여부를 확인한 뒤 작업을 계속합니다.
응답을 기다리려면 `sa2_request_wait`을, 대기 중인 요청을 취소하려면 `sa2_request_cancel`을 사용하세요.

[클라이언트 설정](configs/README.md) · [사용 가이드](docs/AGENT_USAGE.md) · [OpenCode](docs/OPENCODE_USAGE.md) · [사용자 지원](docs/HUMAN_HANDOFF.md)
