export type Schema = {
  type?: string | string[];
  title?: string;
  description?: string;
  default?: unknown;
  enum?: unknown[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  [key: string]: unknown;
};
export type Tool = {
  name: string;
  title?: string;
  description?: string;
  inputSchema: Schema;
  outputSchema?: Schema;
  annotations?: {
    title?: string;
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
    [key: string]: unknown;
  };
};
export type Resource = {
  name: string;
  title?: string;
  uri: string;
  description?: string;
  mimeType?: string;
};
export type Prompt = {
  name: string;
  title?: string;
  description?: string;
  arguments?: { name: string; description?: string; required?: boolean }[];
};
export type Item = Tool | Resource | Prompt;
export type Section = 'tools' | 'resources' | 'prompts';
export type Config = {
  id: string;
  name: string;
  transport: 'demo' | 'http' | 'sse' | 'stdio';
  url: string;
  command: string;
  args: string;
  env: string;
  cwd: string;
  headers: string;
  authMode?: 'manual' | 'oauth';
  oauth?: { clientId?: string; scope?: string };
};
export type OAuthPending = {
  authRequired: true;
  authorizationId: string;
  authorizationUrl: string;
};
export type Connection = {
  sessionId: string;
  server: { name: string; version: string };
  capabilities: Record<string, unknown>;
  instructions?: string;
};
export type ProtocolEvent = {
  seq: number;
  time: string;
  direction: 'in' | 'out' | 'system' | 'error' | 'stderr';
  message: Record<string, unknown>;
};
export type Run = {
  id: string;
  sessionId: string;
  time: string;
  method: string;
  name: string;
  params: Record<string, unknown>;
  result?: unknown;
  error?: string;
  duration: number;
  failed: boolean;
  cancelled?: boolean;
};
