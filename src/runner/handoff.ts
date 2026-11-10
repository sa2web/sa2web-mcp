type ToolCall = { name: string; arguments?: Record<string, unknown> };
type McpToolClient = { callTool(call: ToolCall): Promise<unknown> };

export type HandoffCheckpoint = {
  requestId: string;
  status: "pending" | "completed" | "cancelled" | "expired";
  [key: string]: unknown;
};

type WaitOptions = {
  signal?: AbortSignal;
  persistCheckpoint?: (checkpoint: HandoffCheckpoint) => Promise<void>;
};

function readResult(result: unknown): HandoffCheckpoint {
  const toolResult = result as { isError?: boolean; content?: Array<{ type: string; text?: string }> };
  if (toolResult?.isError) throw new Error("Human assistance request failed. Keep the task paused and inspect the tool error.");
  const text = toolResult?.content?.find(item => item.type === "text")?.text;
  const request = text ? JSON.parse(text) as HandoffCheckpoint : undefined;
  if (!request?.requestId || !["pending", "completed", "cancelled", "expired"].includes(request.status)) {
    throw new Error("Invalid human assistance response. Keep the task paused.");
  }
  return request;
}

/** Host-level waiting. No model calls, prompts, arbitrary callbacks or client-specific APIs. */
export async function waitForHandoff(
  client: McpToolClient,
  requestId: string,
  options: WaitOptions = {}
): Promise<HandoffCheckpoint> {
  for (;;) {
    options.signal?.throwIfAborted();
    const response = await client.callTool({
      name: "sa2_request_wait",
      arguments: { requestId, seconds: 20 }
    });
    options.signal?.throwIfAborted();
    const request = readResult(response);
    if (request.requestId !== requestId) throw new Error("Human assistance response did not match the saved requestId.");
    await options.persistCheckpoint?.(request);
    if (request.status !== "pending") return request;
  }
}

/** Use in a Runner's tool executor, then return this result under the original model tool_call_id. */
export async function executeToolWithHandoffWait(
  client: McpToolClient,
  call: ToolCall,
  options: WaitOptions = {}
): Promise<unknown> {
  options.signal?.throwIfAborted();
  const response = await client.callTool(call);
  if (call.name !== "sa2_request_handoff") return response;

  const request = readResult(response);
  // Persist before waiting, so a restarted Runner can recover this exact request.
  await options.persistCheckpoint?.(request);
  const terminal = request.status === "pending"
    ? await waitForHandoff(client, request.requestId, options)
    : request;
  return {
    isError: terminal.status !== "completed",
    content: [{ type: "text", text: JSON.stringify(terminal, null, 2) }]
  };
}
