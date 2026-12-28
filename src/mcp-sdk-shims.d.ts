declare module "@modelcontextprotocol/sdk/server/mcp.js" {
  export class McpServer {
    constructor(info: { name: string; version: string });
    tool(name: string, description: string, inputSchema: Record<string, unknown>, handler: (args: any, extra: { signal: AbortSignal }) => Promise<any> | any): void;
    registerTool(name: string, config: { description: string; inputSchema: unknown }, handler: (args: Record<string, unknown>, extra: { signal: AbortSignal }) => Promise<any>): {
      enabled: boolean;
      enable(): void;
      disable(): void;
    };
    connect(transport: unknown): Promise<void>;
  }
}
