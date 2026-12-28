# Web Agent 工具接入

`redom_mcp` 独立提供页面工具，不调用 Web 的内置 MCP，也不要求启用 AI 智能体。

读取逻辑复用并随包携带纯 DOM 模块（`src/browser/reader/`），在过滤后的 `iframe#rbi-frame` 中运行。它们不依赖 AgentRpcClient、Engine 智能体 RPC、Web 配置开关或任何模型凭据。点击、输入、按键、滚动和拖拽由 `WebAgentClient` 通过 Playwright 的正常浏览器交互执行。现有 RBI 事件通道和 Engine DLP 继续按普通用户交互生效。

观察和操作都使用元素已有的 `ref` 属性，不分配 MCP 自己的编号，也不修改 DOM 添加引用。隐藏/私有节点不用于读取或定位；ref 缺失、失效或匹配多个节点时返回错误，不猜测替代元素。

## 工具

| 工具 | 作用 |
| --- | --- |
| `get_page_url` | 读取 Engine 已确认的远端主页面地址，URL 加密时隐藏 |
| `page_overview` | 页面或区域大纲，包含可操作 ref |
| `page_read` | 分页读取正文、区域或列表 |
| `page_rank` | 按已观察到的数字列比较已加载记录 |
| `page_snapshot` | 展开一个区域或列表的大纲 |
| `page_retrieve` | 按自然语言相关性检索内容块 |
| `page_find` | 按文字、角色或明确的 CSS/XPath 定位元素，不提交查询 |
| `snapshot` | 兼容 Web 智能体的平面语义快照 |
| `dom` | 精简且已过滤的 DOM 树 |
| `screenshot` | 通过 Web 截图菜单返回共享视口或单个元素的 PNG |
| `canvas_capture` | 导出指定 canvas 的图像 |
| `click` | 点击已观察的 ref，可用 expectedName 验证目标身份 |
| `press_key` | 在可编辑字段或最后一次点击的画布上按键 |
| `search` | 通过字段 ref 和关联 submitRef 提交站内查询 |
| `input`、`paste` | 填写或插入指定字段的内容 |
| `set_checked` | 设置复选框、单选框或开关状态 |
| `select_option` | 按已观察的 optionIndex 选择原生下拉选项 |
| `scroll` | 相对滚动页面或区域，或将已知 ref 滚动至可见 |
| `move_mouse` | 悬停元素或移动到明确坐标 |
| `drag` | 从 ref 拖动到 toRef，或移动 dx/dy 偏移 |
| `go_url`、`back`、`forward`、`reload` | 操作远端浏览器地址栏和历史记录，导航后重新读取 ref |
| `sleep` | 可取消的等待，默认 1000 毫秒，允许 100 至 3600000 毫秒（1 小时） |

工具名称、英文说明、必填字段、长度、枚举、数值范围来自 `redom/proto/common/src/AgentBuiltinTools.ts`。MCP 本地校验目标身份、引用范围、查询字段与提交按钮的关联、拖拽端点及验证码人工处理要求；不调用内置智能体权限检查，也不改动 Engine DLP。

`page_retrieve` 使用随包读取器的词法相关性检索，没有配置内置智能体的嵌入或分词服务。预算沿用读取器的降级估计。独立客户端没有内置视觉分析会话，遇到缺少对应证据的 `visualTarget`、`visual:` 或 `ocrBlock` 会拒绝操作，避免误点整张图片。

## 页面地址和搜索

`get_page_url` 无参数，成功时返回 `{"url":"https://example.test/products?id=2#details"}`。Engine 读取当前窗口已提交的 HTTP(S) 主页面地址，去除用户名和密码。通过窗口归属、控制权、复制权限和 DLP 校验后再复核地址。此操作不授予任何审批或任务凭据。

部署时须同时更新 redom Web 和 Engine，以支持独立的 `browser/page-url` 只读接口。Web 的地址栏只提供可用状态和读取入口，MCP 不使用输入框内容、外壳参数或历史缓存作为地址。URL 加密、显示加密别名或禁止复制时，MCP 刷新工具列表并拒绝读取。旧版本缺少接口时也不会回退读取，其他工具仍可用。

单行搜索表单只有一个文本框且没有提交控件时，先确认或填写查询词，再对同一字段调用 `press_key` 并传入 `Enter`。此时调用 `search` 会返回 `AGENT_SEARCH_REQUIRES_ENTER`，不写入、不提交。多字段表单仍需先准备各个字段。

`sleep` 的时长还受调用方超时配置限制。长等待需要让客户端的 MCP 超时大于等待时间。CLI 会单独延长 `sleep` 的调用期限。等待结束后须重新观察页面。

## 截图和画布

`screenshot` 通过 Web 的独立截图菜单获取 Engine 生成的共享视图。需要启用截图并通过复制、共享和 DLP 检查，无需启用 AI 智能体。MCP 直接返回 `image/png` 供客户端读取，不生成内置面板的任务级 OCR 引用。截图操作只使用本次打开的对话框，已有截图窗口时返回忙碌状态。

```jsonl
{"name":"screenshot","arguments":{}}
{"name":"screenshot","arguments":{"ref":"e12"}}
{"name":"screenshot","arguments":{"selector":"li span:nth(3):p"}}
{"name":"screenshot","arguments":{"selector":"xpath://main//h1"}}
```

不传参数截取共享视口。元素截图限定主镜像文档，`ref` 与 `selector` 只能二选一。与 `page_find` 一样，`:nth(N)` 从 1 开始按整体匹配顺序计数，`:p` 取父元素。定位不唯一、权限不足、目标被替换或截图超时都会报错，不自动改截整个页面。旧版 Web 没有独立截图菜单时，其他读取和操作工具仍可使用。

画布操作先用 `click` 点击目标一次，随后对相同的 `ref` 调用 `press_key`。支持方向键、`Space`、小写字母和数字。观察不会主动点击画布。失焦后先重新确认目标。可编辑字段仍使用原有按键范围。

`page_rank`、`snapshot`、`dom` 虽被内置自主模型的工具筛选隐藏，仍按用户要求在外部 MCP 中提供；一般任务优先使用 page_overview 和聚焦读取。

## 典型流程

```text
sa2_open_target
  → page_overview
  → page_find / page_read / page_snapshot / page_retrieve
  → click / input / search / set_checked / select_option
  → page_overview（验证结果）
```

```json
{"name":"page_find","arguments":{"query":"Search","role":"searchbox"}}
```

从观察结果取得真实 ref 后，分别调用：

```json
{"name":"input","arguments":{"ref":"<observed-field-ref>","expectedName":"Search","text":"laptops","replace":true}}
```

```json
{"name":"search","arguments":{"ref":"<observed-field-ref>","submitRef":"<observed-submit-button-ref>"}}
```

同一页面中的 page_*、snapshot 和 dom 都直接读取原生 ref，因此可以在这些新工具之间使用。页面导航后重新观察；普通文本证据 tN 不是可操作 ref。旧 browser_snapshot 使用 MCP 自己的引用表，不能与新工具混用。

## 部署与失败处理

- 只要求现有 RBI Web 页面和正常浏览器连接，不要求 Web 内置 MCP 或 AI 智能体开关。
- MCP 只在配置的 Sa2web origin 下工作，读取仅限 RBI frame 及可访问的同源子 frame、开放 shadow root，不读取外壳聊天内容或直接访问 Engine 原始 DOM。
- Playwright 通过普通鼠标、键盘、输入和滚轮事件操作 Web。业务权限与 DLP 由已有 RBI/Engine 通道处理；浏览器中的操作回执只是“已派发”，仍需重新观察确认真实远端结果。
- 不自动重试操作。取消在执行步骤之间生效；当前 Playwright 动作若已经派发，返回前可能完成。拖拽中止时始终释放鼠标。结果未知时必须先观察。
- 读取模块已经编译进 npm 包，运行时不需要相邻 redom 源码。截图需要 Web 和 Engine 均支持独立截图功能。

## CLI

常用 `snapshot`、`text`、`click`、`type`、纯文本 `paste`、`press` 和 `scroll` 命令改用新工具。`overview`、`find` 是新增快捷命令。26 个原始工具名均可配合 `--json` 调用。截图默认保存到 `screenshot.png`，显式指定 `--full-page` 会使用旧版外壳截图接口，不能与裁剪参数组合。

```sh
sa2 shell
# 在 shell 中依次执行，保持同一个浏览器实例：
open https://example.com
get_page_url
overview
screenshot --output viewport.png
screenshot --selector 'li:nth(2)' --output item.png
find Search --role searchbox
type --ref <observed-ref> --text laptops
page_snapshot --json '{"scopeRef":"<observed-list-ref>","offset":10}'
```

press 需要可编辑字段或已点击的画布 ref。select_option 使用 optionIndex。scroll 使用相对 CSS 像素，按目标所在的滚动容器报告实际位移。多字段 search 需要先填写字段，再省略 text 提交。带 HTML/RTF/文件的 CLI paste 使用旧接口，需要明确 selector。要使用旧 ref，显式调用 browser_paste 和对应的 browser_snapshot。

## 同步与验证

工具目录已生成并编译进 npm 包，运行时无需相邻 redom 仓库。Web 改动工具定义后，在开发工作区执行：

```sh
npm run sync:web-tools
npm run check:web-tools
npm run build
node --test scripts/web-agent-test.mjs
```

同步脚本直接编译声明和纯读取模块，不依赖旧的 proto build 产物。`scripts/sync-page-reader.mjs` 保留可读的模块代码，只移除 TypeScript 类型并将纯模块导入改为相对路径；`--check` 可检查同步一致性。构建使用 esbuild 将本地读取入口打包进 dist，无需在运行时获取其他仓库。

集成测试使用本地隔离的 RBI 外壳和带原生 ref 的镜像页面。外壳及镜像中的 saBrowserMcp getter 一访问就抛错。测试覆盖选择器、截图、敏感信息过滤、画布按键、导航、子 frame、shadow root、滚动、拖拽与取消。

本机已安装 OpenCode 和 Playwright Chromium 时，构建后执行 `node --test scripts/opencode-test.mjs`。测试在临时目录启动真实 OpenCode 和 MCP stdio 服务，用本地兼容模型接口按固定顺序调用所有页面工具，验证 URL 保护开关、图片附件、选择器、画布按键和实际滚动距离。测试不读取生产登录配置，不调用外部模型。测试用的 Web 页面模拟 Engine 截图返回，无法代替真实部署下的 DLP 验收。
