export class AgentPerception {
  constructor(access: object);
  execute(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>;
}
