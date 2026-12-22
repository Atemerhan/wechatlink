import type { BridgeInstance } from './index.js';

export const DEFAULT_MCP_PROTOCOL_VERSION: string;
export const MCP_SERVER_INFO: {
  readonly name: string;
  readonly version: string;
};
export const MCP_TOOLS: ReadonlyArray<{
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}>;

export function createMcpHandler(
  bridge?: BridgeInstance
): (request: unknown) => Promise<Record<string, unknown> | null>;

export function startMcpServer(options?: {
  bridge?: BridgeInstance;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
}): Promise<void>;
