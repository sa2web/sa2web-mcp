export class AgentPageReader {
  constructor(access: object, countTokens?: unknown, embed?: unknown);
  observe(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>;
}
