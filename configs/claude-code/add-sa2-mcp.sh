#!/usr/bin/env bash
set -euo pipefail

claude mcp add-json sa2-remote-browser '{"type":"stdio","command":"sa2-mcp","args":[],"env":{"SA2_LOGIN_URL":"https://www.test7878.com/agent/login?clientId=954d7b53e19344cebfc92a86b3dacb33&clientSecret=b381b99ad85249799add250cf829468fcba03ce0ece648efa803964b94eff63f","SA2_LOGIN_REDIRECT_PATH":"/app/login","SA2_LOGIN_REDIRECT_WAIT_MS":"8000","SA2_RBI_FRAME_SELECTOR":"#rbi-frame","SA2_RBI_FRAME_WAIT_MS":"5000","SA2_RBI_FRAME_CONTENT_WAIT_MS":"15000","SA2_AUTO_LOGIN_BEFORE_NAVIGATE":"true","SA2_LOGIN_SETTLE_MS":"1500","SA2_HEADLESS":"false","SA2_IGNORE_HTTPS_ERRORS":"true","SA2_BROWSER":"chromium","SA2_VIEWPORT_WIDTH":"1440","SA2_VIEWPORT_HEIGHT":"1000","SA2_NAVIGATION_TIMEOUT_MS":"45000","SA2_ACTION_TIMEOUT_MS":"15000"}}'
