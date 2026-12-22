import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { WebAgentClient } from "../browser/web-agent-client.js";
import { webAgentTools } from "./web-agent-catalog.js";
import { webAgentInputShape } from "./web-agent-schema.js";

export function registerWebAgentTools(server: McpServer, client: WebAgentClient): void {
  for (const definition of webAgentTools) {
    server.registerTool(definition.name, {
      description: definition.description,
      inputSchema: z.object(webAgentInputShape(definition)).strict()
    }, (args, extra) => client.call(definition, args, extra.signal));
  }
}
