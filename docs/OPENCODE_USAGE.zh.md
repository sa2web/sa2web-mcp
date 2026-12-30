# opencode 接入说明

语言：[English](OPENCODE_USAGE.md) | 中文 | [日本語](OPENCODE_USAGE.ja.md) | [Français](OPENCODE_USAGE.fr.md) | [Español](OPENCODE_USAGE.es.md) | [Русский](OPENCODE_USAGE.ru.md)

## OpenCode 本地配置

在仓库根目录运行 `npm run build`，确认已安装 Playwright Chromium。将下面的配置合并到 `opencode.json`，将命令中的绝对路径改为本机路径。已安装当前版本命令行工具时也可使用 `["sa2-mcp"]`。

```json
{
  "mcp": {
    "sa2": {
      "type": "local",
      "command": ["node", "/absolute/path/to/redom_mcp/bin/sa2-mcp.js"],
      "environment": {
        "SA2_LOGIN_URL": "{env:SA2_LOGIN_URL}",
        "SA2_HEADLESS": "true",
        "SA2_IGNORE_HTTPS_ERRORS": "false"
      }
    }
  }
}
```

启动 OpenCode 前，通过受保护的环境变量提供 `SA2_LOGIN_URL`。新建的 Agent 登录授权使用 `https://<host>/agent/login#grant=<token>`，保留整个片段。使用 `.env` 时，给完整地址加双引号，确保启动进程能读到该变量。已配置的旧版 Client ID 和 Client Secret 地址仍然可用。更换链接后重启 MCP。

## 选择登录授权

- 一次性链接只兑换一次。同一浏览器会话内可连续调用工具，重启 MCP 或调用 `browser_close` 后需要新链接。
- 限时链接允许到期前重启或重新登录。截止时间由管理平台确定。
- 长期设备授权适合固定助手。沿用同一浏览器类型、系统用户和私有目录 `~/.sa2-mcp/devices`。不同助手请分别签发链接。可用 `SA2_DEVICE_DIR` 指定独立目录，勿同步到其他机器。

调用 `sa2_list_available_targets` 可自动登录并列出授权目标。使用列表中的 `targetId` 调用 `sa2_open_target`。手动调用 `browser_open_login` 时，MCP 会检查登录接口响应、会话 Cookie 和首页跳转。自定义登录页仍使用 `SA2_LOGIN_SETTLE_MS` 控制等待时间。

遇到 `SA2_GRANT_REJECTED` 时，请检查链接是否已使用、过期、撤销或绑定到其他浏览器。出现 `SA2_DEVICE_STATE` 时请检查设备目录权限和原绑定文件。绑定丢失后应撤销旧授权并重新签发。

## 给 opencode 大模型的提示词

可以把下面这段放进项目说明、agent instructions 或 system prompt：

```text
需要访问网页时，使用 sa2 MCP。

直接调用 browser_navigate 打开目标 URL，不要手动拼接浏览器系统前缀。browser_navigate 如果发现被重定向到 /app/login，会自动处理浏览器系统登录初始化并重试。

打开页面后先调用 browser_snapshot 获取页面结构。点击和输入优先使用 snapshot 返回的 ref，例如 button_1、input_1。

如果登录失败，检查工具返回的错误，切勿把登录链接发到对话中。

发布、提交、删除、购买、转账、授权、发送消息等有外部影响的动作，在用户没有明确授权时必须先确认。
```

## 本地验证

安装 OpenCode 后在仓库根目录执行以下命令。

```bash
npm run build
node --test scripts/agent-login-test.mjs scripts/opencode-test.mjs
```

测试会启动实际的 OpenCode、MCP 和 Chromium。模型响应、管理接口和业务页面来自本地测试服务，使用临时目录和随机测试凭据。可选设置 `SA2_TEST_ADMIN_DIST` 指向本地管理前端构建目录来验证实际登录页。
