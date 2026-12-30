import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import * as schemas from '@modelcontextprotocol/sdk/types.js';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createPublicFetch, validatePublicUrl } from './policy.mjs';
import { validateOAuthUrl } from './oauth.mjs';
import { z } from 'zod/v4';

// Validate the MCP contract without replacing the object with Zod's stripped output.
const rawToolSchema = z.unknown().superRefine((value, context) => {
  const parsed = schemas.ToolSchema.safeParse(value);
  if (!parsed.success) for (const issue of parsed.error.issues) context.addIssue(issue);
});

export const methods = {
  ping: schemas.EmptyResultSchema,
  // A debugger must retain extension fields while still validating standard MCP fields.
  'tools/list': schemas.ListToolsResultSchema.extend({
    tools: rawToolSchema.array(),
  }),
  'tools/call': schemas.CallToolResultSchema,
  'resources/list': schemas.ListResourcesResultSchema,
  'resources/templates/list': schemas.ListResourceTemplatesResultSchema,
  'resources/read': schemas.ReadResourceResultSchema,
  'prompts/list': schemas.ListPromptsResultSchema,
  'prompts/get': schemas.GetPromptResultSchema,
};

export async function connect(config, { authProvider } = {}) {
  const publicMode = process.env.MCP_PUBLIC_MODE === 'true';
  if (publicMode && !['http', 'sse'].includes(config.transport))
    throw new Error('公开模式仅支持远程 HTTP / SSE 服务，已禁用 stdio 和本地示例');
  const client = new Client({ name: 'mcp-debug', version: '0.1.0' });
  let transport;
  let publicNetwork;
  if (config.transport === 'demo') {
    transport = new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL('./demo.mjs', import.meta.url))],
      stderr: 'pipe',
    });
  } else if (config.transport === 'stdio') {
    if (typeof config.command !== 'string' || !config.command.trim())
      throw new Error('请输入启动命令');
    if (!Array.isArray(config.args) || !config.args.every((arg) => typeof arg === 'string'))
      throw new Error('args 必须是字符串数组');
    if (
      config.env &&
      (typeof config.env !== 'object' ||
        Array.isArray(config.env) ||
        !Object.values(config.env).every((value) => typeof value === 'string'))
    )
      throw new Error('环境变量必须为字符串键值对');
    transport = new StdioClientTransport({
      command: config.command,
      args: config.args,
      env: config.env || {},
      cwd: config.cwd || undefined,
      stderr: 'pipe',
    });
  } else if (['http', 'sse'].includes(config.transport)) {
    const url = publicMode ? validatePublicUrl(config.url) : new URL(config.url);
    if (!['http:', 'https:'].includes(url.protocol))
      throw new Error('服务地址必须使用 HTTP 或 HTTPS');
    if (url.username || url.password) throw new Error('请通过请求头设置认证信息');
    if (
      config.headers &&
      (typeof config.headers !== 'object' ||
        Array.isArray(config.headers) ||
        !Object.values(config.headers).every((value) => typeof value === 'string'))
    )
      throw new Error('请求头必须为字符串键值对');
    const headers = config.headers || {};
    if (
      publicMode &&
      Object.keys(headers).some((name) =>
        /^(host|connection|content-length|transfer-encoding|proxy-.*|upgrade|te|trailer|keep-alive)$/i.test(
          name,
        ),
      )
    )
      throw new Error('公开模式不支持覆盖 HTTP 传输层请求头');
    const requestInit = { headers: authProvider ? {} : headers };
    publicNetwork = publicMode ? createPublicFetch() : undefined;
    const remoteFetch = publicNetwork?.fetch || fetch;
    const fetchRemote = authProvider
      ? async (input, init = {}) => {
          const target = validateOAuthUrl(
            typeof input === 'string' || input instanceof URL ? input : input.url,
            publicMode,
          );
          const nextHeaders = new Headers(init.headers);
          // Custom MCP headers must never be forwarded to discovery/registration/token endpoints.
          if (target.origin === url.origin && target.pathname === url.pathname)
            for (const [name, value] of Object.entries(headers)) nextHeaders.set(name, value);
          const isMcpRequest = target.origin === url.origin && target.pathname === url.pathname;
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 20000);
          timer.unref();
          try {
            const response = await remoteFetch(input, {
              ...init,
              headers: nextHeaders,
              redirect: 'error',
              signal: AbortSignal.any([
                ...(init.signal ? [init.signal] : []),
                isMcpRequest ? controller.signal : AbortSignal.timeout(20000),
              ]),
            });
            return response;
          } finally {
            clearTimeout(timer);
          }
        }
      : publicNetwork?.fetch;
    transport =
      config.transport === 'http'
        ? new StreamableHTTPClientTransport(url, { requestInit, fetch: fetchRemote, authProvider })
        : new SSEClientTransport(url, {
            requestInit,
            fetch: fetchRemote,
            authProvider,
            eventSourceInit: {
              fetch: (input, init) =>
                (fetchRemote || fetch)(input, {
                  ...init,
                  headers: authProvider ? init?.headers : { ...init?.headers, ...headers },
                }),
            },
          });
  } else throw new Error('不支持的传输类型');
  const session = {
    id: randomUUID(),
    client,
    transport,
    events: [],
    sequence: 0,
    pending: new Map(),
    lastUsed: Date.now(),
    closed: false,
    closeNetwork: () => publicNetwork?.close(),
  };
  const event = (direction, message) => {
    session.events.push({
      seq: ++session.sequence,
      time: new Date().toISOString(),
      direction,
      message,
    });
    if (session.events.length > 400) session.events.shift();
  };
  const originalSend = transport.send.bind(transport);
  transport.send = async (message, options) => {
    event('out', message);
    return originalSend(message, options);
  };
  let receiver;
  Object.defineProperty(transport, 'onmessage', {
    configurable: true,
    get: () => receiver,
    set: (value) => {
      receiver = value
        ? (message, extra) => {
            event('in', message);
            value(message, extra);
          }
        : undefined;
    },
  });
  client.onerror = (error) =>
    event('error', {
      message: authProvider ? 'OAuth MCP 连接异常，请检查服务或重新授权' : error.message,
    });
  client.onclose = () => {
    session.closed = true;
    void session.closeNetwork();
    event('system', { message: '服务连接已关闭' });
  };
  transport.stderr?.on('data', (data) =>
    event('stderr', { message: data.toString().slice(0, 8000) }),
  );
  try {
    await client.connect(transport, { timeout: 15000 });
    return session;
  } catch (error) {
    await client.close().catch(() => {});
    await transport.close().catch(() => {});
    await session.closeNetwork();
    const stderr = session.events
      .filter((entry) => entry.direction === 'stderr')
      .map((entry) => entry.message.message)
      .join('')
      .slice(-3000);
    if (stderr) throw new Error(`${error.message}\n${stderr}`);
    throw error;
  }
}

export async function request(session, method, params, requestId = randomUUID()) {
  if (!Object.hasOwn(methods, method)) throw new Error('不支持的 MCP 方法');
  if (session.closed) throw new Error('服务连接已关闭，请重新连接');
  session.lastUsed = Date.now();
  const controller = new AbortController();
  session.pending.set(requestId, controller);
  try {
    return await session.client.request(
      { method, ...(params ? { params } : {}) },
      methods[method],
      { timeout: 60000, signal: controller.signal },
    );
  } finally {
    session.pending.delete(requestId);
  }
}

export async function close(session) {
  session.pending.forEach((controller) => controller.abort());
  try {
    await session.client.close();
  } finally {
    await session.transport.close();
    await session.closeNetwork();
  }
}
