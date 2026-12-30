import type { Config, Schema } from './types';
import { publicMode } from './runtime';

export const demoConfig: Config = {
  id: 'playground',
  name: 'Playground',
  transport: 'demo',
  url: 'http://localhost:3000/mcp',
  command: 'npx',
  args: '["-y", "@modelcontextprotocol/server-filesystem", "."]',
  env: '{}',
  cwd: '',
  headers: '{}',
};
export function initialValues(schema: Schema): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(schema.properties || {}).flatMap(([key, prop]) => {
      if (prop.default !== undefined) return [[key, prop.default]];
      if (prop.enum?.length && schema.required?.includes(key)) return [[key, prop.enum[0]]];
      return [];
    }),
  );
}
export async function api<T>(path: string, body?: unknown, method = 'POST'): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-MCP-Debug': '1' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `请求失败 (${response.status})`);
  return data;
}
export function json(value: unknown) {
  return JSON.stringify(value, null, 2) ?? '';
}
export function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
export function download(value: unknown, name: string) {
  const url = URL.createObjectURL(new Blob([json(value)], { type: 'application/json' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function loadConfigs(): Config[] {
  try {
    const saved = JSON.parse(localStorage.getItem('mcp-debug:configs') || '[]');
    return [
      ...(!publicMode ? [demoConfig] : []),
      ...saved
        .filter(
          (config: Config) =>
            config &&
            typeof config.id === 'string' &&
            typeof config.name === 'string' &&
            config.id !== 'playground' &&
            (publicMode ? ['http', 'sse'] : ['http', 'sse', 'stdio']).includes(config.transport),
        )
        .map((config: Config) => ({
          ...demoConfig,
          ...config,
          env: typeof config.env === 'string' ? config.env : '{}',
          headers: typeof config.headers === 'string' ? config.headers : '{}',
        })),
    ];
  } catch {
    return publicMode ? [] : [demoConfig];
  }
}
export function saveConfigs(configs: Config[]) {
  localStorage.setItem(
    'mcp-debug:configs',
    json(configs.filter((config) => config.id !== 'playground')),
  );
}
export function time(value: string) {
  return new Date(value).toLocaleTimeString('zh-CN', { hour12: false });
}
