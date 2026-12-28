# 人工协助与 Agent 恢复

## 当前实现

1. Agent 遇到验证码等需要人工处理的页面，调用 `sa2_request_handoff`。
2. MCP 从当前 RBI 的 Chat 桥接读取窗口 ID 和签名原用户凭证，服务端校验窗口归属与通信白名单。
3. 服务端在同一事务中保存请求、创建时的人工接收者成员周期、聊天消息和 Push outbox。
4. 用户在聊天卡片点击“进入浏览器系统”，处理后点击“已处理，继续”，可附说明。
5. Agent 查询或等待请求结果；只有 `completed` 表示人工已确认。继续前重新读取浏览器快照并检查页面。

不增加独占操作锁，不代替 engine 的 DLP，不把人工协助确认视为敏感业务操作审批。普通聊天文字“解决了”不会自动完成请求。

## 工具

| 工具 | 用途 |
| --- | --- |
| `sa2_request_handoff` | 创建请求；重复调用须使用相同 requestKey、参数和目标 |
| `sa2_request_get` | 查询权限范围内的请求及人工处理说明 |
| `sa2_request_wait` | 最多等待 25 秒，返回最新状态；仍可能是 pending |
| `sa2_request_cancel` | 请求创建者取消等待 |

```json
{
  "requestKey": "captcha-help-20261017-001",
  "reason": "当前页面需要人工完成验证码，请完成后点击继续。",
  "timeoutSeconds": 600
}
```

省略 target 使用该 Agent 的默认 assistance 路由。也可传允许范围内的 `{ "type": "USER", "id": 123 }` 或 GROUP。默认期限 600 秒，范围 30 秒至 24 小时。过期或取消都不能继续原操作。

用户必须在请求创建时已是有效人工接收者，并保留同一个群成员周期。后加入或退出后重新加入的人不能完成旧请求。服务端每次读取/确认重新检查成员、Chat 权限、消息可见性及 Agent 的通信授权。请求随源聊天消息物理删除而清理；撤回或过期消息不能再用于处理请求。

## 不消耗模型轮次的等待

仓库提供 `src/runner/handoff.ts`，编译后位于 `dist/runner/handoff.js`。它只依赖一个具有 `callTool` 方法的 MCP 客户端，不绑定模型供应商。

在你可控制的 Runner 的工具执行循环里接入：

```ts
import { executeToolWithHandoffWait } from './dist/runner/handoff.js';

// toolCall is the model's original MCP tool name and arguments.
const result = await executeToolWithHandoffWait(mcpClient, toolCall, {
  signal: taskAbortController.signal,
  persistCheckpoint: async request => {
    await checkpointStore.save({
      runId,
      modelToolCallId,
      requestId: request.requestId,
      status: request.status
    });
  }
});

// These two operations belong to your Runner/model adapter.
await runner.appendToolResult(runId, modelToolCallId, result);
await runner.continueModelLoop(runId);
```

`runner`、`checkpointStore` 是宿主需要提供的接口，不是本项目内置的模型服务。辅助函数在收到 pending 后，程序自动重复调用有时限的等待工具，期间不调用模型。得到终态后才向原来的模型 tool_call_id 交付一次结果；expired/cancelled 返回 isError，权限或传输错误则保持任务暂停并抛出错误。

这里实现的是**程序长轮询**，不是零轮询推送。每次 HTTP 等待最多 25 秒；后端通过有界调度检查数据库，等待时不持有 ChatGate 或数据库事务。中止信号在当前有界调用返回后生效。

Runner 重启时用已保存的 requestId 调用 `waitForHandoff`，并恢复原模型会话、tool_call_id、任务检查点及浏览器连接。仅保存 requestId 不会自动恢复模型上下文，也不保证远程窗口继续存活。实际运行期间应保持 MCP/RBI 连接；窗口断开后的寿命仍由既有 RBI 共享策略决定。

## 标准协议与客户端兼容

普通 MCP 工具调用可以用于任意支持 tools/call 的客户端；但客户端不会因为某个自定义结果含 pending 就必然自动等待或恢复模型。

MCP 有标准的异步任务机制，不过需要协商能力和版本：

- [2025-11-25 Tasks](https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/tasks) 定义任务生命周期以及相关状态通知。
- [2026-07-28 Tasks 扩展](https://tasks.extensions.modelcontextprotocol.io/specification/2026-07-28/tasks) 使用 `io.modelcontextprotocol/tasks` 能力，提供 tasks/get、tasks/update、tasks/cancel；支持订阅的客户端可通过 subscriptions/listen 接收 notifications/tasks。

这些机制标准化了任务状态和输入交换。恢复哪个模型会话、如何追加工具结果和调度下一轮推理，仍是宿主的责任。旧客户端与新扩展的消息形状不同，不能混用或在未协商时强行发送任务结果。

当前同时支持普通工具、2025 实验版 Tasks 和 2026 Tasks 扩展。只有 `sa2_request_handoff` 会转成异步任务，其他工具继续返回普通结果。适配层为 `src/tasks/transport.ts`，Chat 状态映射位于 `src/tasks/handoff-tasks.ts`；没有依赖 SDK 的私有成员，也没有新建内存任务数据库。

### 2026 Tasks 推送

客户端通过 `server/discover` 发现 `io.modelcontextprotocol/tasks`，并在**每次请求**声明协议版本及客户端能力。创建请求：

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "tools/call",
  "params": {
    "name": "sa2_request_handoff",
    "arguments": {
      "requestKey": "captcha-help-20261017-001",
      "reason": "Please solve the CAPTCHA in the shared browser."
    },
    "_meta": {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities": {
        "extensions": { "io.modelcontextprotocol/tasks": {} }
      }
    }
  }
}
```

服务端先持久化 Chat 请求，再返回 `resultType: "task"` 和 `taskId`。客户端保存 taskId、原模型会话、tool_call_id 和任务检查点。未声明扩展能力的调用仍返回普通 Chat 请求结果，即使同一连接之前声明过能力。

订阅请求使用同一个 `_meta`：

```json
{
  "jsonrpc": "2.0",
  "id": "handoff-listen-1",
  "method": "subscriptions/listen",
  "params": {
    "notifications": { "taskIds": ["<taskId returned above>"] },
    "_meta": {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities": {
        "extensions": { "io.modelcontextprotocol/tasks": {} }
      }
    }
  }
}
```

订阅请求保持打开；服务端先发 `notifications/subscriptions/acknowledged`，然后发 `notifications/tasks`。每条通知通过 `_meta["io.modelcontextprotocol/subscriptionId"]` 关联订阅请求 ID。初次订阅会推送当前完整状态，终态通知内联最终工具结果。宿主收到 `status: "completed"` 时，将 `params.result` 交回原模型的 tool_call_id；结果中 `isError: true` 表示不能继续。`cancelled` 没有成功结果。

这条路径客户端无需调用 get/wait 轮询。MCP 服务端内部仍复用有界 Chat wait 接口检查持久状态。推送不替代宿主调度模型，也不保证离线期间通知回放；重连后用 taskId 调用 `tasks/get` 或重新订阅，便可获取最新完整状态。

`tasks/get` 返回 `resultType: "complete"` 加任务完整状态；`tasks/cancel` 取消对应 Chat 请求。取消订阅只停止接收通知，不会取消人工协助：发送 `notifications/cancelled`，其中 `params.requestId` 是 listen 请求 ID。服务端正常结束订阅时返回带相同 subscriptionId 的最终响应。

`tasks/update` 不允许代替人点击完成。该工作流在 Chat 中等待人工，协议状态为 `working`，不会产生客户端 `inputRequests`；update 的未知输入按规范忽略。人工超时映射为 `completed` 加 `result.isError: true`，业务状态仍是 `expired`；`failed` 专用于协议错误，不能把超时误当成功。敏感操作授权仍需独立审批。

订阅最多 8 条，每条最多 32 个任务 ID，进程内后台等待总量最多 64。每次读取和推送前都通过后端重新鉴权；权限或传输失败会结束订阅并返回错误，宿主应保持暂停。taskId 与 requestId 相同，时间戳来自数据库，MCP 重启不丢任务。`ttlMs: null` 表示没有额外 Tasks TTL，仍受源 Chat 消息保留、撤回、权限和清理规则约束，不保证永久保存。

### 2025 实验版兼容

旧版客户端在 initialize 能力中看到 `tasks.requests.tools.call`、`tasks.cancel`；工具列表中 `sa2_request_handoff` 声明 `execution.taskSupport: "optional"`。调用时显式带 `params.task: {}`，才返回旧版 `{task: ...}`，使用 `ttl` / `pollInterval` 字段，后续支持 `tasks/get`、`tasks/result`、`tasks/cancel`。不声明 tasks/list，避免列举其他会话任务。

该模式发送 `notifications/tasks/status`；它只含状态，不含工具结果。收到完成通知后，宿主调用一次 `tasks/result` 取得结果并交回原模型。通知是建议性的，断线后需要 tasks/get 恢复。SDK 自带的 task stream 是否内部轮询由客户端实现决定，服务端推送不能改变客户端调度策略。

安装的 TypeScript SDK 最低版本已调整为 1.29.0。新版扩展通过独立的 stdio 适配层处理，不将旧版 SDK 的实验版 Tasks 格式冒充新版。当前没有新增 Streamable HTTP 服务；HTTP 路由、SSE 重放和 webhook 不属于此次接入。

## 部署与验证

部署 sa_admin 的 V70 迁移、对应 Chat 前端及 MCP。Tasks 还需要本次后端的 createdAtMs / updatedAtMs 字段，无需新增数据库迁移。RBI Web 端需具备现有 `sa.chat.shared-context` 桥接和签名原用户凭证。不需要修改 redom 引擎。

```sh
npm run build
node --test scripts/communication-test.mjs scripts/handoff-test.mjs scripts/tasks-test.mjs
```

sa_admin 的 ChatIntegrationTest 覆盖请求幂等、创建原子性、人工身份、成员周期、权限撤销、取消/超时和有界等待。前端测试为 `test/tests/agent-handoff.spec.ts`。
