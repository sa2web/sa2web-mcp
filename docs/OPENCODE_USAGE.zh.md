# opencode 接入说明

语言：[English](OPENCODE_USAGE.md) | 中文 | [日本語](OPENCODE_USAGE.ja.md) | [Français](OPENCODE_USAGE.fr.md) | [Español](OPENCODE_USAGE.es.md) | [Русский](OPENCODE_USAGE.ru.md)

## 关键点

opencode 里的大模型不一定会第一次主动调用 `browser_open_login`。因此本项目已经在工具层做了兜底：

```text
browser_navigate(...)
  -> 从 SA2_LOGIN_URL 推导远程浏览器 origin
  -> 打开 /?surf=direct&_d=encodeURIComponent(targetUrl)
  -> 如果页面被重定向到 SA2_LOGIN_REDIRECT_PATH，默认 /app/login
  -> 自动打开 SA2_LOGIN_URL
  -> 等待 SA2_LOGIN_SETTLE_MS
  -> 再重试目标 URL
```

也就是说，智能体即使第一次直接调用 `browser_navigate`，如果远程浏览器未登录并跳到 `/app/login`，
工具层也会自动完成登录初始化并重试目标 URL。

远程浏览器打开目标站点后，目标网页内容位于 `iframe#rbi-frame` 内。当前 MCP server 的
`browser_snapshot`、`browser_extract_text`、`browser_click`、`browser_type`、`browser_wait`
都会优先进入这个 iframe 操作，避免只读到外层 toolbar。

## 推荐环境变量

```json
{
  "SA2_LOGIN_URL": "https://www.test7878.com/agent/login?clientId=...&clientSecret=...",
  "SA2_LOGIN_REDIRECT_PATH": "/app/login",
  "SA2_LOGIN_REDIRECT_WAIT_MS": "8000",
  "SA2_RBI_FRAME_CONTENT_WAIT_MS": "15000",
  "SA2_AUTO_LOGIN_BEFORE_NAVIGATE": "true",
  "SA2_LOGIN_SETTLE_MS": "1500",
  "SA2_HEADLESS": "false",
  "SA2_IGNORE_HTTPS_ERRORS": "true"
}
```

说明：

- `SA2_AUTO_LOGIN_BEFORE_NAVIGATE=true`：允许 `browser_navigate` 检测到 `/app/login` 后自动打开登录页并重试。
- `SA2_LOGIN_REDIRECT_PATH=/app/login`：远程浏览器未登录时的重定向路径。
- `SA2_LOGIN_REDIRECT_WAIT_MS=8000`：导航后等待登录重定向或 iframe 出现的时间。
- `SA2_RBI_FRAME_CONTENT_WAIT_MS=15000`：iframe 出现后，继续等待 `page-load="true"` 的时间。远程浏览器慢时可以调到 `30000`。
- `SA2_LOGIN_SETTLE_MS=1500`：登录页打开后额外等待 1.5 秒，让 cookie / session / redirect 有时间完成。
- `SA2_IGNORE_HTTPS_ERRORS=true`：忽略目标站点或远程浏览器页面的 HTTPS 证书错误，默认 `true`；如果需要严格校验证书，可设为 `false`。
- 如果远程浏览器登录页需要更久，可以调成 `3000` 或 `5000`。
- 如果你已经在外部保证登录态，可以设为 `false`。

## opencode MCP 配置示例

使用下面的配置前，请先确认 `sa2-mcp` 已经在 PATH 中。包发布到 npm 后，普通用户可以执行 `npm install -g @sa2web/mcp` + `npx playwright install chromium --with-deps`；本地 checkout 可以先 `npm install`、`npm run build`，再执行 `npm install -g .` 或 `npm link`。普通 `npm install` 不会把当前包自己的命令暴露到全局 PATH。

把 MCP server 配成：

```json
{
  "mcpServers": {
    "sa2-remote-browser": {
      "command": "sa2-mcp",
      "args": [],
      "env": {
        "SA2_LOGIN_URL": "https://www.test7878.com/agent/login?clientId=...&clientSecret=...",
        "SA2_LOGIN_REDIRECT_PATH": "/app/login",
        "SA2_LOGIN_REDIRECT_WAIT_MS": "8000",
        "SA2_RBI_FRAME_CONTENT_WAIT_MS": "15000",
        "SA2_AUTO_LOGIN_BEFORE_NAVIGATE": "true",
        "SA2_LOGIN_SETTLE_MS": "1500",
        "SA2_HEADLESS": "false",
        "SA2_IGNORE_HTTPS_ERRORS": "true"
      }
    }
  }
}
```

正式环境不要把真实 `clientSecret` 写进仓库，建议在 opencode 的环境变量配置里注入。

## 给 opencode 大模型的提示词

可以把下面这段放进项目说明、agent instructions 或 system prompt：

```text
需要访问网页时，使用 sa2-remote-browser MCP。

直接调用 browser_navigate 打开目标 URL，不要手动拼接远程浏览器前缀。browser_navigate 如果发现被重定向到 /app/login，会自动处理远程浏览器登录初始化并重试。

打开页面后先调用 browser_snapshot 获取页面结构。点击和输入优先使用 snapshot 返回的 ref，例如 button_1、input_1。

如果页面看起来没有登录成功，调用 browser_open_login，然后再次调用 browser_navigate。

发布、提交、删除、购买、转账、授权、发送消息等有外部影响的动作，在用户没有明确授权时必须先确认。
```

## 测试方式

构建：

```bash
cd E:\product
npm run build
```

让 opencode 调用：

```json
{
  "name": "browser_navigate",
  "arguments": {
    "url": "https://example.com"
  }
}
```

期望 MCP 工具返回类似：

```text
Navigated to https://www.test7878.com/?surf=direct&_d=https%3A%2F%2Fexample.com
```

如果仍然失败：

1. 把 `SA2_HEADLESS` 设为 `false`，观察浏览器实际页面。
2. 把 `SA2_LOGIN_SETTLE_MS` 调大到 `3000` 或 `5000`。
3. 手动调用一次 `browser_open_login`，看登录页是否能正常建立会话。
4. 确认 `SA2_LOGIN_URL` 的 `clientId` 和 `clientSecret` 没过期。
