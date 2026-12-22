# SA2WEB MCP

语言：[English](README.md) | 中文 | [日本語](README.ja.md) | [Français](README.fr.md) | [Español](README.es.md) | [Русский](README.ru.md)

这个项目把基于 DOM 的 SA2 远程浏览器包装成 MCP tools，方便 Claude Code、Cursor、Windsurf、opencode、Hermes Agent、OpenClaw 等智能体调用。

默认页面工具已对齐 `redom/web` 智能体的名称和参数，执行实现独立放在 `redom_mcp` 中：读取过滤后的 `iframe#rbi-frame` DOM，通过 Playwright 的正常输入事件完成操作，直接使用页面元素已有的 `ref` 属性。不需要 Web 开通内置 MCP 或 AI 智能体。

- 读取：`page_overview`、`page_read`、`page_rank`、`page_snapshot`、`page_retrieve`、`page_find`、`snapshot`、`dom`、`screenshot`、`canvas_capture`。
- 操作：`click`、`press_key`、`search`、`input`、`paste`、`set_checked`、`select_option`、`scroll`、`move_mouse`、`drag`。
- 导航和等待：`go_url`、`back`、`forward`、`reload`、`sleep`。

`screenshot` 默认返回共享视口的 PNG。可传入一个已观察的 `ref` 或 CSS/XPath `selector` 截取单个元素。需要 Web 截图菜单及 Engine 授权。裁剪失败时不会扩大到整个视口或外壳。CLI 示例为 `sa2 screenshot --selector "li:nth(2)" --output item.png`。

原 `browser_*` 页面工具保留兼容；其自建编号与页面镜像的 ref 不可混用。`canvas_capture` 只截取一个 canvas。详见[工具接入与迁移](docs/WEB_AGENT_TOOLS.md)。

## 智能体推荐流程

```text
sa2_help
  -> sa2_list_available_targets   # 只有打开 SaaS/工作空间/内部站点时需要
  -> sa2_open_target
  -> page_overview
  -> page_read / page_snapshot / page_find / page_retrieve / page_rank
  -> click / input / press_key / search / set_checked / select_option / scroll / move_mouse / drag
```

打开公网 URL：

```json
{
  "type": "cloud",
  "url": "https://example.com"
}
```

打开 SaaS、工作空间、内部站点时，先调用 `sa2_list_available_targets`，从返回的 `targets` 中选择 `targetId`，再传给 `sa2_open_target`。

## 安装

包发布到 npm 后，普通用户可以全局安装，这样 `sa2`、`sa2-browser` 和 `sa2-mcp` 会进入 PATH：

```bash
npm install -g @sa2web/mcp
npx playwright install chromium --with-deps
```

如果是从本地 checkout 安装，先构建，再把当前目录全局安装：

```bash
npm install
npx playwright install chromium --with-deps
npm run build
npm install -g .
```

普通 `npm install` 只会给当前 checkout 安装依赖，不会把这个包自己的命令放进全局 PATH。开发时也可以在 `npm run build` 后使用 `npm link`。

## 运行

```bash
npm start
```

开发模式：

```bash
npm run dev
```

命令行工具：

```bash
npm run build
npm run cli -- help
npm run cli -- shell
npm run cli -- targets
npm run cli -- open https://example.com
npm run cli -- open --target-id workspace:123
npm run cli -- open workspace 123
npm run cli -- saas GitHub
npm run cli -- inner 7
npm run cli -- snapshot --url https://example.com --headless true
npm run cli -- snapshot --url https://example.com --filter 'main article'
npm run cli -- click --url https://example.com --ref e3
npm run cli -- type --url https://example.com --selector '#email' --text hello@example.com
```

构建后，包会暴露 `sa2` 和 `sa2-browser` 两个 bin 入口，指向 `dist/cli.js`。CLI 会在内部通过 stdio 启动 MCP server，支持 `shell`、`open`、`targets`、保存目标快捷命令（`workspace`、`saas`、`inner`）、`snapshot`、`text`、`click`、`type`、`paste`、`scroll`、`device`、`press`、`wait`、`screenshot`、`back`、`forward`、`reload`、`close` 和原始 `tool` 命令。
需要持续操作浏览器时请使用 `sa2 shell`。单条命令调用仍然会启动自己的 server 进程，并在命令结束时关闭；所以需要页面状态的单条命令请传 `--url`、`--target-id` 或其他目标选择参数。如果没有传目标，CLI 会打开 `SA2_LOGIN_URL`。

在 `sa2 shell` 里，`snapshot` 得到的 refs 会保留给后续命令使用：

```text
sa2> open https://example.com
sa2> targets
sa2> open --target-id workspace:123
sa2> open saas GitHub
sa2> inner 7
sa2> snapshot
sa2> click --ref e3
sa2> type --selector '#email' --text hello@example.com
sa2> screenshot --output page.png
sa2> exit
```

## MCP 配置

项目根目录的 `.mcp.json` 可用于本地开发。核心环境变量：

```json
{
  "SA2_LOGIN_URL": "https://www.test7878.com/agent/login?clientId=...&clientSecret=...",
  "SA2_LOGIN_REDIRECT_PATH": "/app/login",
  "SA2_RBI_FRAME_SELECTOR": "#rbi-frame",
  "SA2_RBI_FRAME_CONTENT_WAIT_MS": "15000",
  "SA2_AUTO_LOGIN_BEFORE_NAVIGATE": "true",
  "SA2_IGNORE_HTTPS_ERRORS": "true",
  "SA2_LOG_LEVEL": "info",
  "SA2_LOG_STDERR": "true",
  "SA2_LOG_FILE": "/tmp/sa2-browser.log"
}
```

日志采用类似 log4js 的时间、级别和分类格式，支持 `trace/debug/info/warn/error/fatal/off`。stdout 专用于
MCP stdio 协议，因此日志默认写 stderr；配置 `SA2_LOG_FILE` 后会额外追加到文件。URL 密钥、token、密码、
cookie 和 authorization 字段会自动脱敏。

远程浏览器 origin 会从 `SA2_LOGIN_URL` 自动推导，不需要配置 `SA2_REMOTE_BROWSER_PREFIX` 或 `SA2_REMOTE_BROWSER_BASE_URL`。

不同智能体平台的配置模板见 [configs/README.md](configs/README.md)，包含 Claude Desktop、Claude Code、Cursor、Windsurf、VS Code Copilot、Cline、Roo Code、opencode、Gemini CLI、Zed、Hermes Agent、OpenClaw。

## 常用工具

高层工具：

- `sa2_help`：返回推荐工作流和示例。
- `sa2_list_available_targets`：列出代理、SaaS、工作空间、内部站点，并返回稳定的 `targetId`。
- `sa2_open_target`：统一打开公网 URL 或已保存目标。

页面工具：

- `browser_snapshot`：返回适合大模型阅读的扁平语义快照和可交互元素 refs，隐藏 URL 原文，并包含正文文本编号、媒体元素、控件 `context=[t1,t2]` 引用和子孙 iframe。可选 `filter` 接受 CSS selector，省略时默认不过滤。交互时使用 `ref=eN`；`id=tN` 和 `context=[tN]` 只是 snapshot 内部的文本引用，不是 DOM id、CSS selector，也不是可操作 ref。
- `browser_extract_text`：提取可见文本。可选 `selector` 必须是真实 CSS selector；不要传 `t7`、`#t7`、`text[id='t7']` 这类 snapshot 文本编号。
- `browser_click` / `browser_type` / `browser_press` / `browser_press_key` / `browser_wait`：交互；`browser_type` 支持 textarea 和 contenteditable 富文本的多行输入。
- `browser_hover` / `browser_drag`：鼠标悬停和拖拽。
- `browser_fill_form` / `browser_select_option` / `browser_check` / `browser_uncheck`：表单操作。
- `browser_file_upload`：通过文件输入框上传文件。
- `browser_paste`：通过剪贴板数据粘贴普通文本、HTML、RTF 和本地文件（包括图片）；目标为文件输入框时直接设置文件。
- `browser_scroll`：按方向/距离滚动根页面或元素，滚动到坐标/边缘，或将 ref/selector 对应元素滚入视口。
- `browser_list_devices`：列出设备模拟支持的全部 Playwright 设备预设。
- `browser_toggle_device`：使用 Playwright 设备预设和 Chromium CDP 在不重建浏览器 context 的情况下切换桌面/移动端模拟。
- `browser_handle_dialog`：处理 alert/confirm/prompt dialog。
- `browser_navigate_back` / `browser_navigate_forward` / `browser_reload`：点击远程浏览器外层按钮 `#btn-back`、`#btn-forward`、`#btn-reload`。
- `browser_screenshot` / `browser_take_screenshot`：截图。
- `browser_resize`：调整 viewport。
- `browser_evaluate` / `browser_run_code`：在 `iframe#rbi-frame` 上执行调试代码。
- `browser_close`：关闭浏览器会话。

高级兼容工具：

- `browser_navigate`
- `browser_list_proxies`
- `browser_list_saas_sites` / `browser_enter_saas_site`
- `browser_list_workspaces` / `browser_enter_workspace`
- `browser_list_inner_sites` / `browser_enter_inner_site`

## 批量更新配置模板

一行命令替换 `configs/` 里所有模板的登录 URL 和 server 路径：

```bash
node scripts/update-configs.mjs -login-url "https://www.test7878.com/agent/login?clientId=xxx&clientSecret=yyy"
```

注意：URL 里的 `&clientSecret=` 在很多 shell 中需要引号。

## 手动测试

```bash
npm run build
npm run manual-test -- https://example.com
```

保持浏览器打开：

```bash
npm run manual-test -- https://example.com --keep-open
```
## Agent 协作通信

人工协助闭环现已提供 `sa2_request_handoff`、`sa2_request_get`、`sa2_request_wait`、`sa2_request_cancel`：用户从 Chat 卡片进入共享浏览器，处理后点击“已处理，继续”。默认使用 assistance 路由，需要后端 V70 迁移。同时支持标准 Tasks：2026 扩展通过 `subscriptions/listen` 接收携带结果的 `notifications/tasks`，2025 实验版通过 `notifications/tasks/status` 通知并用 `tasks/result` 取结果。未协商 Tasks 的客户端仍使用普通工具。详见[人工协助与 Runner 接入](docs/HUMAN_HANDOFF.md)。

管理员在 Sa2web 的“Agent 管理 → 协作通信”设置允许联系的用户、群和默认通知/审批/人工协助路由。Agent 必须已开通 Chat；群发送还要求有效成员资格且未被禁言。未配置名单时禁止发送。

- `sa2_list_communication_targets`：列出当前可用的允许目标和默认路由。
- `sa2_chat_send_message`：向允许目标发送普通文本；省略 target 使用 purpose 的默认路由。

```json
{
  "content": "任务已完成，请查看订单后台。",
  "clientMessageId": "order-check-20261016-001",
  "purpose": "notification"
}
```

可显式添加 `target: {"type":"USER","id":123}` 或 `target: {"type":"GROUP","id":456}`，目标应从发现工具中选择。重试同一消息时必须复用 clientMessageId 和相同参数，避免重复通知。purpose 支持 notification、approval、assistance，但这里只发送消息，不创建审批或接管请求。

通信请求复用浏览器上下文 Cookie，不导航当前 RBI 页面；需要恢复登录时使用临时页面。升级后端需执行 V67 数据库迁移。验证 MCP 客户端：`npm run build` 后运行 `node --test scripts/communication-test.mjs`。
