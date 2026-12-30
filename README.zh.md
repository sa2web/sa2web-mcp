# SA2WEB MCP

[English](README.md) | 中文 | [日本語](README.ja.md) | [한국어](README.ko.md) | [Français](README.fr.md) | [Español](README.es.md) | [Русский](README.ru.md)

Sa2web MCP 让智能体通过 Playwright 操作 Sa2web 浏览器系统、打开已授权的工作空间，并通过 Chat 请求人工协助。

## 生产环境部署

在运行 MCP 服务的机器上安装 Node.js 和 npm。使用运行服务的系统账号安装 Chromium。

```bash
npm install -g @sa2web/mcp
npx playwright install chromium
```

对于使用 `mcpServers` 的客户端，将 `sa2-mcp` 注册为本地 stdio 服务。将示例中的域名和凭据替换为管理员签发的智能体登录地址。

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

通过客户端的密钥管理功能或受保护的环境文件注入 `SA2_LOGIN_URL`，避免将凭据提交到代码仓库。保持 TLS 证书校验开启。在桌面上需要显示浏览器窗口时，将 `SA2_HEADLESS` 设为 `false`。

修改配置后重新连接服务。先调用 `sa2_help` 确认工具已加载，再调用 `sa2_list_available_targets` 检查智能体可访问的目标。详见[客户端配置模板](configs/README.zh.md)和 [OpenCode 接入说明](docs/OPENCODE_USAGE.zh.md)。

## Agent 用户登录授权

把管理平台签发的完整链接填入 `SA2_LOGIN_URL`。旧版 `clientId` 和 `clientSecret` 链接仍然可用。新链接使用 `/agent/login#grant=…`，写入受保护的 `.env` 文件时务必用双引号包住整个链接，避免 `#` 后面的内容被当作注释。每个助手单独签发一条链接。

- **一次性授权**允许在 15 分钟内成功登录一次，会话最长 1 小时。任务期间保持 MCP 和浏览器开启。连续使用 CLI 时请用 `sa2 shell`。
- **限时授权**在管理员设定的截止时间前可以多次登录，支持重启。
- **长期设备授权**在 15 分钟内完成首次绑定。重启后保持同一操作系统用户、浏览器类型、授权链接和设备目录。管理员可随时撤销。

默认设备目录为 `~/.sa2-mcp/devices`，可用 `SA2_DEVICE_DIR` 指定专用本地目录，Linux 下目录权限为 `0700`。MCP 按管理站点、浏览器类型和授权隔离保存设备 ID、HttpOnly 绑定凭据及其到期时间。请妥善保护文件，勿复制给其他助手。绑定丢失后需要重新签发。新链接要求管理平台和 Engine 均已升级到支持授权的版本。

## 命令行

命令行读取相同的环境变量。将 `workspace:34` 替换为 `sa2 targets` 返回的 ID。需要连续操作同一会话时使用 `sa2 shell`。

```bash
sa2 targets
sa2 open --target-id workspace:34
sa2 shell
```

## 页面工具

页面工具与 Sa2web Web 智能体使用相同的名称和参数。MCP 独立读取过滤后的 `iframe#rbi-frame` DOM，通过 Playwright 的正常输入事件完成操作，直接使用页面元素已有的 `ref` 属性。不需要 Web 开通内置 MCP 或 AI 智能体。

- 读取：`get_page_url`、`page_overview`、`page_read`、`page_rank`、`page_snapshot`、`page_retrieve`、`page_find`、`snapshot`、`dom`、`screenshot`、`canvas_capture`。
- 操作：`click`、`press_key`、`search`、`input`、`paste`、`set_checked`、`select_option`、`scroll`、`move_mouse`、`drag`。
- 导航和等待：`go_url`、`back`、`forward`、`reload`、`sleep`。

`get_page_url` 由 Engine 检查复制权限和 DLP，返回远端已提交的 HTTP(S) 地址。需配套支持 `browser/page-url` 的 Web 和 Engine，无需启用内置智能体。URL 加密时会隐藏工具，使用旧工具列表的客户端也无法读取。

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
- `browser_file_upload` 等待 Engine 确认远端文件选择。目标网站是否完成提交仍需单独核实。策略拦截返回 `RBI_UPLOAD_BLOCKED`，收到 `RBI_UPLOAD_TIMEOUT` 时请先检查页面，避免重复上传。
- `browser_paste` 支持粘贴普通文本、HTML、RTF 和本地文件。向文件输入框粘贴文件时使用与 `browser_file_upload` 相同的 Engine 确认流程。
- `browser_scroll`：按方向/距离滚动根页面或元素，滚动到坐标/边缘，或将 ref/selector 对应元素滚入视口。
- `browser_list_devices`：列出设备模拟支持的全部 Playwright 设备预设。
- `browser_toggle_device`：使用 Playwright 设备预设和 Chromium CDP 在不重建浏览器 context 的情况下切换桌面/移动端模拟。
- `browser_handle_dialog`：处理 alert/confirm/prompt dialog。
- `browser_navigate_back` / `browser_navigate_forward` / `browser_reload`：点击浏览器系统外层按钮 `#btn-back`、`#btn-forward`、`#btn-reload`。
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
