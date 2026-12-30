import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const server = new McpServer({ name: 'playground-server', version: '1.0.0' });
const docs = [
  {
    title: 'Model Context Protocol 入门',
    path: '/docs/introduction',
    content:
      'MCP 是连接 AI 应用与外部工具和数据的开放协议。它使用 JSON-RPC 2.0，并支持 tools、resources 和 prompts。',
  },
  {
    title: '连接你的第一个 MCP 服务',
    path: '/docs/quickstart',
    content:
      '本地服务使用 stdio；远程服务推荐 Streamable HTTP。客户端连接后会协商协议版本并发现服务器能力。',
  },
  {
    title: 'Tools · 工具调用',
    path: '/docs/tools',
    content:
      '通过 tools/list 发现工具，使用 tools/call 传入符合 inputSchema 的参数并读取 content 或 structuredContent。',
  },
  {
    title: 'Resources · 资源读取',
    path: '/docs/resources',
    content: '通过 resources/list 获取资源，并用 resources/read 读取 URI 对应的文本或二进制内容。',
  },
  {
    title: 'Prompts · 提示词模板',
    path: '/docs/prompts',
    content: '通过 prompts/list 发现模板，使用 prompts/get 和参数获取可复用的消息。',
  },
  {
    title: '调试与错误处理',
    path: '/docs/debugging',
    content: '检查 JSON-RPC 请求、响应和错误信息。工具执行错误会通过 isError 标记返回。',
  },
];
server.registerTool(
  'search_docs',
  {
    title: '搜索文档',
    description: '在示例知识库中搜索 MCP 文档，返回匹配的标题、路径和摘要。',
    inputSchema: {
      query: z.string().min(1).describe('搜索关键词，例如 MCP、tools 或 resources'),
      limit: z.number().int().min(1).max(10).default(5).describe('返回的最大结果数'),
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  async ({ query, limit }) => {
    const matches = docs
      .filter((doc) => JSON.stringify(doc).toLowerCase().includes(query.toLowerCase()))
      .slice(0, limit);
    const result = { query, total: matches.length, results: matches };
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      structuredContent: result,
    };
  },
);
server.registerTool(
  'get_document',
  {
    title: '获取文档',
    description: '通过路径获取一篇示例文档的完整内容。',
    inputSchema: { path: z.string().describe('文档路径，例如 /docs/introduction') },
    annotations: { readOnlyHint: true },
  },
  async ({ path }) => {
    const doc = docs.find((doc) => doc.path === path);
    return {
      isError: !doc,
      content: [{ type: 'text', text: doc ? JSON.stringify(doc, null, 2) : `找不到文档：${path}` }],
    };
  },
);
server.registerTool(
  'echo',
  {
    title: '回显消息',
    description: '原样返回一条消息，用于快速检查服务连接和 Unicode 内容。',
    inputSchema: { message: z.string().describe('要回显的消息') },
    annotations: { readOnlyHint: true },
  },
  async ({ message }) => ({ content: [{ type: 'text', text: message }] }),
);
server.registerTool(
  'add_numbers',
  {
    title: '数字求和',
    description: '计算两个数字的和，验证数值类型参数和结构化输出。',
    inputSchema: { a: z.number().describe('第一个数字'), b: z.number().describe('第二个数字') },
    annotations: { readOnlyHint: true },
  },
  async ({ a, b }) => ({
    content: [{ type: 'text', text: String(a + b) }],
    structuredContent: { result: a + b },
  }),
);
server.registerTool(
  'simulate_delay',
  {
    title: '延迟响应',
    description: '等待指定时间后响应，用于调试请求耗时和取消操作。',
    inputSchema: { seconds: z.number().int().min(1).max(60).default(3).describe('等待秒数，1–60') },
    annotations: { readOnlyHint: true },
  },
  async ({ seconds }, extra) => {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, seconds * 1000);
      extra.signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          reject(new Error('请求已取消'));
        },
        { once: true },
      );
    });
    return { content: [{ type: 'text', text: `已等待 ${seconds} 秒` }] };
  },
);
server.registerResource(
  'getting-started',
  'mcp-debug://docs/getting-started',
  { title: '快速开始', description: 'MCP Debug 示例服务说明', mimeType: 'text/markdown' },
  async (uri) => ({
    contents: [
      {
        uri: uri.href,
        mimeType: 'text/markdown',
        text: '# 欢迎使用 MCP Debug\n\n1. 在工具列表中选择 search_docs。\n2. 填入 query，点击运行工具。\n3. 在响应和协议日志中检查结果。\n\n这个示例服务只操作内存中的示例数据。',
      },
    ],
  }),
);
server.registerResource(
  'server-info',
  'mcp-debug://server/info',
  { title: '服务信息', description: '示例服务元数据', mimeType: 'application/json' },
  async (uri) => ({
    contents: [
      {
        uri: uri.href,
        mimeType: 'application/json',
        text: JSON.stringify(
          {
            name: 'playground-server',
            version: '1.0.0',
            transport: 'stdio',
            documentCount: docs.length,
          },
          null,
          2,
        ),
      },
    ],
  }),
);
server.registerPrompt(
  'explain_mcp',
  {
    title: '解释 MCP 概念',
    description: '生成面向指定读者的 MCP 概念解释提示词。',
    argsSchema: {
      topic: z.string().describe('要解释的 MCP 概念'),
      audience: z.string().optional().describe('目标读者，例如 前端开发者'),
    },
  },
  ({ topic, audience }) => ({
    messages: [
      {
        role: 'user',
        content: {
          type: 'text',
          text: `请向${audience || '初学者'}解释 MCP 中的「${topic}」。提供一个具体示例，并说明如何使用 MCP Debug 进行验证。`,
        },
      },
    ],
  }),
);
server.registerPrompt(
  'review_tool',
  {
    title: '审查工具设计',
    description: '为 MCP 工具设计生成审查提示词。',
    argsSchema: { tool: z.string().describe('工具名称和设计说明') },
  },
  ({ tool }) => ({
    messages: [
      {
        role: 'user',
        content: {
          type: 'text',
          text: `请审查这个 MCP 工具的参数命名、JSON Schema、错误处理和权限边界：\n${tool}`,
        },
      },
    ],
  }),
);
await server.connect(new StdioServerTransport());
