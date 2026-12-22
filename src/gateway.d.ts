import type http from 'node:http';
import type { BridgeInstance } from './index.js';

export const DEFAULT_GATEWAY_HOST: string;
export const DEFAULT_GATEWAY_PORT: number;
export const DEFAULT_MAX_BODY_BYTES: number;

export function isLoopbackHost(host: string): boolean;
export function resolveGatewayApiKey(explicitKey?: string): string;

export interface GatewayOptions {
  bridge?: BridgeInstance;
  port?: number;
  host?: string;
  apiKey?: string;
  allowNoAuthLocalhost?: boolean;
  maxBodyBytes?: number;
  onWarn?: (warning: string) => void;
}

export interface RunningGatewayServer {
  server: http.Server;
  host: string;
  port: number;
  baseUrl: string;
  authEnabled: boolean;
  close: () => Promise<void>;
}

export function createGatewayHandler(
  options?: GatewayOptions
): (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>;

export function startGatewayServer(options?: GatewayOptions): Promise<RunningGatewayServer>;
