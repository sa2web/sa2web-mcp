declare module "@modelcontextprotocol/sdk/server/mcp.js" {
  export class McpServer {
    constructor(info: { name: string; version: string });
    tool(name: string, description: string, inputSchema: Record<string, unknown>, handler: (args: any) => Promise<any> | any): void;
    registerTool(name: string, config: { description: string; inputSchema: unknown }, handler: (args: Record<string, unknown>, extra: { signal: AbortSignal }) => Promise<any>): void;
    connect(transport: unknown): Promise<void>;
  }
}
