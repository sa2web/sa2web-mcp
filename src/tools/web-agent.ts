import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { WebAgentClient } from "../browser/web-agent-client.js";
import { webAgentTools } from "./web-agent-catalog.js";
import { webAgentInputShape } from "./web-agent-schema.js";

export function registerWebAgentTools(server: McpServer, client: WebAgentClient): (available: boolean) => void {
  let pageUrlTool: ReturnType<McpServer["registerTool"]> | undefined;
  for (const definition of webAgentTools) {
    const tool = server.registerTool(definition.name, {
      description: definition.description,
      inputSchema: z.object(webAgentInputShape(definition)).strict()
    }, (args, extra) => client.call(definition, args, extra.signal));
    if (definition.name === "get_page_url") pageUrlTool = tool;
  }
  return available => {
    if (!pageUrlTool || pageUrlTool.enabled === available) return;
    if (available) pageUrlTool.enable();
    else pageUrlTool.disable();
  };
}
