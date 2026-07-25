# 智能体接入与使用指南

语言：[English](AGENT_USAGE.md) | 中文 | [日本語](AGENT_USAGE.ja.md) | [Français](AGENT_USAGE.fr.md) | [Español](AGENT_USAGE.es.md) | [Русский](AGENT_USAGE.ru.md)

本文档说明如何把这个 Playwright MCP wrapper 提供给 AI 智能体使用，以及智能体应该如何调用这些工具完成浏览、抓取、点击、输入和发布类任务。

## 1. 整体架构

```text
AI 智能体
  |
  | MCP tool call
  v
sa2web-mcp
  |
  | Playwright
  v
远程浏览器页面
  |
  v
目标网站
```

智能体不直接控制 Playwright，也不直接访问目标网站。它只调用 MCP tools，例如：

- `browser_navigate`
- `browser_snapshot`
- `browser_click`
- `browser_type`
- `browser_paste`
- `browser_scroll`
- `browser_list_devices`
- `browser_toggle_device`
- `browser_extract_text`
- `browser_screenshot`

MCP server 负责把这些工具调用转换成 Playwright 操作。

## 1.1 给智能体的最短调用规则

为了让能力较弱的模型也能稳定使用，优先使用下面这三个高层工具：

```text
sa2_help
sa2_list_available_targets
sa2_open_target
```

推荐流程：

1. 如果用户要打开任意公网 URL，直接调用 `sa2_open_target`：

```json
{
  "type": "cloud",
  "url": "https://example.com"
}
```

2. 如果用户要打开 SaaS、工作空间或内部站点，先调用 `sa2_list_available_targets`，然后从返回的 `targets` 数组里选择一个 `targetId`，再调用：

```json
{
  "targetId": "workspace:123"
}
```

3. 页面打开后，调用 `browser_snapshot` 获取适合大模型阅读的扁平语义快照和元素 `ref`，或调用 `browser_extract_text` 提取正文。

4. 交互时优先使用 `browser_snapshot` 返回的 `ref`，再用 `browser_click`、`browser_type`、`browser_press`、`browser_wait`。

旧的 `browser_navigate`、`browser_list_*`、`browser_enter_*` 工具仍可用，但建议只在需要精细控制时使用。

## 2. 安装与构建

在项目目录执行：

```bash
cd E:\product
npm install
npx playwright install chromium --with-deps
npm run build
```

开发调试时可以运行：

```bash
npm run dev
```

正式给 MCP client 使用时，推荐运行构建后的文件：

```bash
sa2-mcp
```

只有全局安装或 link 后，`sa2-mcp` 才会出现在 PATH 中。包发布到 npm 后，普通用户可以使用 `npm install -g @sa2web/mcp` + `npx playwright install chromium --with-deps`；本地 checkout 可以先 `npm install`、`npm run build`，再执行 `npm install -g .` 或 `npm link`。普通 `npm install` 只安装依赖，不会把当前包自己的命令放进全局 PATH。

For local development, `npm start` still runs the same built server directly.

## 3. 环境变量

核心环境变量：

```text
SA2_LOGIN_URL=https://www.test7878.com/agent/login?clientId=...&clientSecret=...
SA2_HEADLESS=false
SA2_IGNORE_HTTPS_ERRORS=true
SA2_BROWSER=chromium
SA2_VIEWPORT_WIDTH=1440
SA2_VIEWPORT_HEIGHT=1000
SA2_NAVIGATION_TIMEOUT_MS=45000
SA2_ACTION_TIMEOUT_MS=15000
SA2_LOG_LEVEL=info
SA2_LOG_STDERR=true
SA2_LOG_FILE=/tmp/sa2-browser.log
```

说明：

- `SA2_LOGIN_URL`：`browser_open_login` 使用的登录地址；远程浏览器 origin 会从这个 URL 自动推导。
- `SA2_HEADLESS`：是否无头运行。调试时建议 `false`，部署时可设为 `true`。
- `SA2_IGNORE_HTTPS_ERRORS`：是否忽略 HTTPS 证书错误，默认 `true`；如果需要严格校验证书，可设为 `false`。
- `SA2_BROWSER`：可选 `chromium`、`firefox`、`webkit`。
- `SA2_NAVIGATION_TIMEOUT_MS`：页面跳转超时。
- `SA2_ACTION_TIMEOUT_MS`：点击、输入、等待元素等动作超时。
- `SA2_LOG_LEVEL`：日志级别，可选 `trace/debug/info/warn/error/fatal/off`。
- `SA2_LOG_STDERR`：是否输出到 stderr；不要改为 stdout，stdout 专用于 MCP stdio 协议。
- `SA2_LOG_FILE`：可选日志文件路径；启用后额外追加文件日志，认证信息会自动脱敏。

安全建议：

- 不要把真实 `clientSecret` 提交到代码仓库。
- 测试可以写在 `.mcp.json`，生产环境建议由 MCP client 或部署平台注入环境变量。
- 如果 secret 已经公开过，建议轮换。

## 4. MCP Client 配置

项目内已提供 `.mcp.json` 示例：

```json
{
  "mcpServers": {
    "sa2-remote-browser": {
      "command": "sa2-mcp",
      "args": [],
      "env": {
        "SA2_LOGIN_URL": "https://www.test7878.com/agent/login?clientId=...&clientSecret=...",
        "SA2_HEADLESS": "false",
        "SA2_IGNORE_HTTPS_ERRORS": "true",
      }
    }
  }
}
```

不同智能体平台的配置入口不同，但本质都是：

```text
command = sa2-mcp
args =
env = 上面的环境变量
```

## 5. 工具清单

### browser_open_login

打开 `SA2_LOGIN_URL`。

适合：

- 第一次建立远程浏览器会话
- 需要先登录远程浏览器控制台
- 需要确认远程浏览器产品本身可访问

示例：

```json
{
  "name": "browser_open_login",
  "arguments": {}
}
```

### browser_navigate

通过远程浏览器前缀打开目标网站。

如果调用：

```json
{
  "name": "browser_navigate",
  "arguments": {
    "url": "https://example.com"
  }
}
```

实际打开：

```text
https://www.test7878.com/?surf=direct&_d=https%3A%2F%2Fexample.com
```

如果传入 `example.com`，工具会自动补成 `https://example.com`。

### browser_snapshot

获取 `iframe#rbi-frame` 内适合大模型阅读的扁平语义快照。

返回内容包括：

- 页面标题
- 扁平语义文本行
- 子孙 iframe 内的节点
- 可交互元素 refs
- 图片、视频、音频、source、输入控件等关键元素
- 链接和资源节点的 `hasUrl` / `hasSource` 标记，但不输出 URL 原文

每个可交互元素会带一个 `ref`，例如：

```text
BUTTON ref=e3 name="Submit"
```

智能体后续应该优先使用 `ref` 来点击或输入，而不是自己猜 CSS selector。

默认不进行过滤。需要缩小快照范围时，可传入真实 CSS selector：

```json
{
  "name": "browser_snapshot",
  "arguments": {
    "filter": "main article, form.settings"
  }
}
```

同一个 selector 会分别应用到根页面和每个同源子 iframe。过滤结果包含
`FILTER selector="main article, form.settings"`；只输出匹配节点及其子树，省略 `filter` 时保持完整快照。

### browser_click

点击页面元素。

推荐优先级：

1. 用 `ref` 点击。
2. 用 role/name 点击。
3. 用 text 点击。
4. 用 selector 点击。
5. 最后才用坐标点击。

示例：

```json
{
  "name": "browser_click",
  "arguments": {
    "ref": "e3"
  }
}
```

按按钮名称点击：

```json
{
  "name": "browser_click",
  "arguments": {
    "role": "button",
    "name": "Submit"
  }
}
```

### browser_type

向输入框输入文本。

推荐先 `browser_snapshot`，找到输入框 ref：

```json
{
  "name": "browser_type",
  "arguments": {
    "ref": "e4",
    "text": "hello@example.com"
  }
}
```

输入后按回车：

```json
{
  "name": "browser_type",
  "arguments": {
    "ref": "e4",
    "text": "hello@example.com",
    "pressEnter": true
  }
}
```

追加输入而不是清空后填入：

```json
{
  "name": "browser_type",
  "arguments": {
    "ref": "e4",
    "text": " more text",
    "append": true
  }
}
```

`textarea` 和 `contenteditable` 富文本编辑器支持多行文本。以下两种输入都会写成两行：

```json
{
  "name": "browser_type",
  "arguments": {
    "ref": "e4",
    "text": "hello\nworld"
  }
}
```

通过 CLI 或其他会保留反斜杠的调用方传入字面 `hello\\nworld` 时，`browser_type` 也会在多行编辑器中将其转换为真实换行。普通单行 input 不进行该转换。

### browser_paste

向输入框、富文本编辑器或页面粘贴区域发送剪贴板数据。支持同时提供多种文本格式：

```json
{
  "name": "browser_paste",
  "arguments": {
    "ref": "e4",
    "text": "Hello",
    "html": "<strong>Hello</strong>",
    "rtf": "{\\rtf1\\ansi\\b Hello}"
  }
}
```

粘贴图片或其它本地文件：

```json
{
  "name": "browser_paste",
  "arguments": {
    "selector": ".paste-zone",
    "paths": ["/tmp/image.png", "/tmp/report.pdf"]
  }
}
```

- 页面会收到包含 `text/plain`、`text/html`、`text/rtf` 和 `File` 的 `paste` 事件。
- 若目标是 `<input type="file">`，文件会通过 `setInputFiles` 设置。
- 若页面没有处理文本 paste，普通 input、textarea 和 contenteditable 会执行默认文本插入。
- 没有传 ref/selector/role/name 时，优先使用当前聚焦的编辑器，否则发送到根页面 body。
- CLI 示例：`sa2 paste --selector '[contenteditable]' --html '<b>Hello</b>'`、`sa2 paste --selector '.paste-zone' --path image.png`。

### browser_scroll

无参数时默认将根页面向下滚动 600px：

```json
{
  "name": "browser_scroll",
  "arguments": {}
}
```

按方向或滚动到边缘：

```json
{
  "name": "browser_scroll",
  "arguments": {
    "direction": "down",
    "amount": 800
  }
}
```

```json
{
  "name": "browser_scroll",
  "arguments": {
    "direction": "bottom"
  }
}
```

将 snapshot 元素滚入视口；指定目标但未提供移动参数时，默认使用 `intoView`：

```json
{
  "name": "browser_scroll",
  "arguments": {
    "ref": "e8",
    "block": "center"
  }
}
```

滚动指定容器：

```json
{
  "name": "browser_scroll",
  "arguments": {
    "selector": ".scroll-panel",
    "mode": "by",
    "y": 300,
    "behavior": "smooth"
  }
}
```

返回值包含滚动前后坐标、最大滚动范围和目标矩形。CLI 可使用 `sa2 scroll down --amount 800`、
`sa2 scroll --ref e8 --mode intoView`。

### browser_toggle_device

在当前浏览器 context 内切换桌面端与移动端模拟，不会丢失 cookie 或登录状态。不传参数时在当前状态之间切换：

通过 MCP 的 `browser_list_devices`，或 CLI 的 `sa2 device list`（简写 `sa2 device ls`），可以列出当前 Playwright 版本支持的全部设备预设及其 viewport、screen、DPR、触摸能力和默认浏览器类型。列清单不会打开浏览器页面。

```json
{
  "name": "browser_toggle_device",
  "arguments": {}
}
```

使用 Playwright 设备预设：

```json
{
  "name": "browser_toggle_device",
  "arguments": {
    "enabled": true,
    "device": "Pixel 7",
    "orientation": "portrait"
  }
}
```

自定义尺寸并刷新，使新的 UA 用于后续页面请求：

```json
{
  "name": "browser_toggle_device",
  "arguments": {
    "enabled": true,
    "device": "iPhone 13",
    "width": 844,
    "height": 390,
    "orientation": "landscape",
    "reload": true
  }
}
```

恢复桌面模式：

```json
{
  "name": "browser_toggle_device",
  "arguments": {
    "enabled": false
  }
}
```

- Chromium 使用 CDP 动态覆盖 viewport、screen、DPR、touch、orientation 和 user agent。
- Firefox/WebKit 无动态 CDP 能力，仅调整 viewport，并在返回值 `warnings` 中说明限制。
- 返回值中的 `observed` 是外层浏览器壳的实际状态，`targetObserved` 是 `#rbi-frame` 内目标页面实际观察到的 `innerWidth/devicePixelRatio/userAgent/maxTouchPoints`。
- 开启设备模式时会同步调整 `#rbi-frame` 的内容 viewport；关闭后恢复 iframe 原样，以及进入设备模式前的桌面 viewport。
- CLI 示例：`sa2 device 'Pixel 7'`、`sa2 device Desktop`。

### browser_extract_text

抽取当前页面可见文本。

全页面：

```json
{
  "name": "browser_extract_text",
  "arguments": {}
}
```

限定区域：

```json
{
  "name": "browser_extract_text",
  "arguments": {
    "selector": "main"
  }
}
```

### browser_screenshot

获取页面截图。

```json
{
  "name": "browser_screenshot",
  "arguments": {
    "fullPage": true
  }
}
```

适合：

- 页面结构不清晰时辅助判断
- 需要视觉确认是否登录成功
- 发布前确认页面状态
- 调试点击失败

### browser_wait

等待页面状态。

等待固定时间：

```json
{
  "name": "browser_wait",
  "arguments": {
    "ms": 2000
  }
}
```

等待文本出现：

```json
{
  "name": "browser_wait",
  "arguments": {
    "text": "Dashboard"
  }
}
```

等待 selector：

```json
{
  "name": "browser_wait",
  "arguments": {
    "selector": "button[type='submit']"
  }
}
```

等待 URL 包含指定字符串：

```json
{
  "name": "browser_wait",
  "arguments": {
    "urlIncludes": "/dashboard"
  }
}
```

### browser_press

按键盘键。

```json
{
  "name": "browser_press",
  "arguments": {
    "key": "Enter"
  }
}
```

常用键：

```text
Enter
Escape
Tab
ArrowDown
ArrowUp
Control+A
Meta+A
Backspace
Delete
```

### browser_close

关闭浏览器会话。

```json
{
  "name": "browser_close",
  "arguments": {}
}
```

## 6. 推荐智能体调用流程

### 浏览并抓取内容

```text
1. browser_navigate(url)
2. browser_wait(text 或 selector)
3. browser_snapshot()
4. browser_extract_text()
5. 必要时 browser_screenshot()
6. 总结抓取结果
```

示例任务：

```text
打开 https://example.com，提取页面主标题和正文。
```

智能体应调用：

```json
{ "name": "browser_navigate", "arguments": { "url": "https://example.com" } }
```

然后：

```json
{ "name": "browser_snapshot", "arguments": {} }
```

最后：

```json
{ "name": "browser_extract_text", "arguments": {} }
```

### 搜索或筛选信息

```text
1. browser_navigate(search page)
2. browser_snapshot()
3. 找到搜索框 input ref
4. browser_type(ref, query, pressEnter=true)
5. browser_wait(text 或 selector)
6. browser_snapshot()
7. browser_extract_text()
```

### 登录目标站点

如果目标站点已经在远程浏览器里预登录，通常只需要：

```text
1. browser_navigate(target url)
2. browser_snapshot()
3. 判断是否已登录
```

如果需要先登录远程浏览器产品本身：

```text
1. browser_open_login()
2. browser_wait(text 或 selector)
3. browser_navigate(target url)
```

如果目标站点要求用户密码，智能体应先确认凭据来源，不要编造或尝试绕过登录。

### 发布内容

发布类任务风险更高，推荐流程：

```text
1. browser_navigate(target publish page)
2. browser_snapshot()
3. 找到标题、正文、标签等输入框
4. browser_type 填入内容
5. browser_snapshot 或 browser_screenshot 做发布前确认
6. 如果用户没有明确授权发布，先把将要发布的内容和目标位置反馈给用户确认
7. browser_click 发布按钮
8. browser_wait 成功状态
9. browser_snapshot 或 browser_extract_text 确认结果
```

智能体规则建议：

- 用户明确说“直接发布”时，可以完成发布。
- 用户只是说“帮我写好”或“填进去看看”时，不要点击最终发布按钮。
- 涉及付费、删除、转账、授权、隐私数据提交等动作时，必须二次确认。

## 7. 给智能体的系统提示词建议

可以把下面这段加入使用该 MCP server 的智能体系统提示词或 skill 文档：

```text
当需要访问网页、提取网页内容、操作远程浏览器或在已登录站点中发布内容时，使用 sa2-remote-browser MCP tools。

优先调用 browser_navigate 打开目标 URL。该工具会自动通过远程浏览器前缀打开目标站点，不要手动拼接远程浏览器前缀。

操作页面前先调用 browser_snapshot 获取 iframe 层级页面状态。点击和输入时优先使用 snapshot 返回的 ref，例如 e3、e4。只有 ref 不可用时，才使用 role/name、text、selector 或坐标。

发布、提交、删除、购买、转账、授权、发送消息等会产生外部影响的动作，在用户没有明确授权时，必须先向用户确认。

如果页面状态不明确，调用 browser_screenshot 辅助判断，并解释不确定点。
```

## 8. 典型智能体对话示例

用户：

```text
帮我打开 example.com，看看页面主要内容。
```

智能体调用：

```json
{ "name": "browser_navigate", "arguments": { "url": "https://example.com" } }
```

```json
{ "name": "browser_snapshot", "arguments": {} }
```

```json
{ "name": "browser_extract_text", "arguments": {} }
```

智能体回复：

```text
页面标题是 Example Domain，正文主要说明该域名用于文档示例。
```

用户：

```text
进入后台，把这段公告填到发布框里，但先别发布。
```

智能体应：

```text
1. browser_navigate 后台发布页
2. browser_snapshot 找输入框
3. browser_type 填内容
4. browser_screenshot 或 browser_snapshot 确认内容已填入
5. 回复用户“已填好，尚未发布”
```

不要调用最终发布按钮。

## 9. 故障排查

### MCP client 找不到工具

检查：

```bash
npm run build
sa2-mcp
```

确认 MCP 配置里的路径是：

```text
sa2-mcp
```

### Playwright 提示浏览器不存在

执行：

```bash
npx playwright install chromium --with-deps
```

### browser_navigate 打开的地址不对

检查 `SA2_LOGIN_URL` 是否是当前远程浏览器环境的登录地址。工具会从它推导 origin，并拼出类似：

```text
https://www.test7878.com/?surf=direct&_d=https%3A%2F%2Fexample.com
```

不要把目标 URL 手动拼进去，智能体只传目标 URL。

### 页面元素点击失败

推荐顺序：

```text
1. browser_snapshot 重新获取 refs
2. 使用 ref 点击
3. 使用 role/name 点击
4. 使用 browser_screenshot 看页面是否有弹窗、遮罩、登录过期
5. 必要时 browser_wait 等待页面稳定
```

### 登录态失效

处理方式：

```text
1. browser_open_login
2. browser_snapshot 或 browser_screenshot 判断是否需要人工登录
3. 登录完成后再 browser_navigate 到目标站点
```

## 10. 第一版限制

当前版本是 Playwright wrapper，适合快速接入智能体，但仍有一些限制：

- Shadow DOM 深度语义化、下载管理、cookie/session 持久化还没有做成独立工具。
- 没有内置权限系统，发布前确认需要由智能体系统提示词或上层业务逻辑约束。
- 多会话、多用户隔离还没有实现。

建议下一版增强：

- `browser_get_tabs` / `browser_switch_tab`
- `browser_upload_file`
- `browser_downloads`
- `browser_save_storage_state`
- `browser_restore_storage_state`
- 更强的 iframe / shadow DOM snapshot
- 操作审计日志
- 发布类动作 confirmation policy

## 11. opencode 与自动登录兜底

某些智能体平台里的大模型不一定会第一次主动调用 `browser_open_login`，可能会直接调用
`browser_navigate`。因此当前版本在工具层做了兜底：

```text
browser_navigate(url)
  -> 如果 SA2_AUTO_LOGIN_BEFORE_NAVIGATE=true
  -> 先打开目标远程浏览器 URL
  -> 如果页面被重定向到 SA2_LOGIN_REDIRECT_PATH，默认 /app/login
  -> 打开 SA2_LOGIN_URL
  -> 等待 SA2_LOGIN_SETTLE_MS
  -> 再从 SA2_LOGIN_URL 的 origin 拼出 /?surf=direct&_d=encodeURIComponent(url) 并重试
```

推荐配置：

```text
SA2_AUTO_LOGIN_BEFORE_NAVIGATE=true
SA2_LOGIN_REDIRECT_PATH=/app/login
SA2_LOGIN_REDIRECT_WAIT_MS=8000
SA2_RBI_FRAME_CONTENT_WAIT_MS=15000
SA2_LOGIN_SETTLE_MS=1500
```

如果远程浏览器登录初始化较慢，可以把 `SA2_LOGIN_SETTLE_MS` 调成 `3000` 或 `5000`。
如果目标网页在 `#rbi-frame` 内加载较慢，可以把 `SA2_RBI_FRAME_CONTENT_WAIT_MS` 调成 `30000`。工具会等待 `#rbi-frame` 的 `page-load` 属性变成 `true`。

详细 opencode 配置见 [OPENCODE_USAGE.md](OPENCODE_USAGE.md)。

## 12. 远程浏览器 iframe 内容读取

远程浏览器外层页面只包含 toolbar、地址栏和容器，目标网站的真正页面内容位于：

```html
<iframe id="rbi-frame"></iframe>
```

当前 MCP server 已经在工具层处理这个结构：

```text
browser_snapshot
browser_extract_text
browser_click
browser_type
browser_wait
browser_file_upload
browser_handle_dialog
```

这些 DOM 相关工具会进入 `iframe#rbi-frame` 内部读取和操作内容，而不是读取外层的
`#rbi-toolbar`、`#url-bar` 等远程浏览器壳元素。`browser_snapshot` 会从 `iframe#rbi-frame`
开始递归输出扁平语义行，包含同源子孙 iframe 内的节点。

返回的 `browser_snapshot` 是适合大模型阅读的语义文本：

```text
PAGE title="账户设置"
FRAME name="root"
HEADING id=t1 level=1 text="账户设置"
PARAGRAPH id=t2 "第一段正文"
LIST_ITEM id=t3 "列表项"
QUOTE id=t4 "引用内容"
TABLE_CELL id=t5 "单元格内容"
INPUT ref=e1 type="email" name="邮箱" label="邮箱" value="" placeholder="Email" required=true context=[t1]
BUTTON ref=e2 name="保存" text="保存" context=[t1]
LINK ref=e3 name="帮助文档" text="帮助文档" hasUrl=true context=[t1]
IMAGE ref=e4 alt="头像" context=[t1] hasSource=true
VIDEO ref=e5 label="产品演示" context=[t1] hasSource=true controls=true muted=false autoplay=false sourceCount=2 sources=["type=video/webm hasSource=true","type=video/mp4 hasSource=true"]
FRAME name="#child-frame" path="#child-frame"
```

Snapshot 文本不会输出 URL、`src`、`href`、`srcset` 原文；带链接或资源地址的节点仍会保留 `ref`，
并用 `hasUrl=true` 或 `hasSource=true` 表明可以继续操作。可读文本行会带 `id=tN`，控件使用
`context=[t1,t2]` 引用上下文文本，避免重复输出整段文字。
选择要操作的元素时，先在同一个 snapshot 里找到对应的 `id=tN` 文本行理解上下文，然后把元素自己的
`ref=eN` 传给点击、输入、选择、上传等交互工具。
不要把 `id=tN` 当成 DOM id、CSS selector 或可操作 ref；不要把 `t3`、`#t3`、`text[id='t3']`
传给 `browser_extract_text`、`browser_click` 或 `browser_type`。`tN` 只能用于阅读同一个 snapshot 里的文本上下文。

如果当前页面还没有出现 `#rbi-frame`，snapshot 和 DOM 交互工具会返回明确错误；登录页或异常状态排查请先用打开目标/登录相关工具恢复远程浏览器页面。

导航、前进、刷新不直接调用浏览器历史 API，而是点击远程浏览器外层按钮：

```text
browser_navigate_back    -> #btn-back
browser_navigate_forward -> #btn-forward
browser_reload           -> #btn-reload
```
