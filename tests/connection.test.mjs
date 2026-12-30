import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { connect, request, close } from '../server/connection.mjs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import express from 'express';
import { z } from 'zod';

test(
  'stdio: negotiate, discover, call, read, prompts, errors, cancellation, and protocol capture',
  { timeout: 20000 },
  async () => {
    const session = await connect({ transport: 'demo' });
    try {
      assert.equal(session.client.getServerVersion().name, 'playground-server');
      const tools = await request(session, 'tools/list', {});
      assert.equal(tools.tools.length, 5);
      const result = await request(session, 'tools/call', {
        name: 'search_docs',
        arguments: { query: 'MCP', limit: 2 },
      });
      assert.equal(result.structuredContent.total, 2);
      assert.equal(result.structuredContent.results.length, 2);
      assert.deepEqual(
        (await request(session, 'tools/call', { name: 'add_numbers', arguments: { a: 2.5, b: 3 } }))
          .structuredContent,
        { result: 5.5 },
      );
      const resources = await request(session, 'resources/list', {});
      assert.equal(resources.resources.length, 2);
      const resource = await request(session, 'resources/read', {
        uri: resources.resources[0].uri,
      });
      assert.match(resource.contents[0].text, /MCP Debug/);
      assert.equal((await request(session, 'prompts/list', {})).prompts.length, 2);
      const prompt = await request(session, 'prompts/get', {
        name: 'explain_mcp',
        arguments: { topic: 'tools', audience: '前端开发者' },
      });
      assert.match(prompt.messages[0].content.text, /前端开发者/);
      assert.equal(
        (
          await request(session, 'tools/call', {
            name: 'get_document',
            arguments: { path: '/missing' },
          })
        ).isError,
        true,
      );
      const pending = request(
        session,
        'tools/call',
        { name: 'simulate_delay', arguments: { seconds: 30 } },
        'cancel-test',
      );
      const rejected = assert.rejects(pending, /abort|cancel/i);
      await new Promise((resolve) => setTimeout(resolve, 100));
      session.pending.get('cancel-test').abort();
      await rejected;
      assert.equal(session.pending.size, 0);
      assert.ok(
        session.events.some(
          (event) => event.direction === 'out' && event.message.method === 'initialize',
        ),
      );
      assert.ok(
        session.events.some((event) => event.direction === 'in' && event.message.result?.tools),
      );
      assert.ok(session.events.some((event) => event.message.method === 'notifications/cancelled'));
      assert.deepEqual(await request(session, 'ping', {}), {});
    } finally {
      await close(session);
    }
    assert.equal(session.closed, true);
  },
);

for (const transport of ['http', 'sse']) {
  for (const authMode of ['manual', 'oauth']) {
    test(
      `${transport} ${authMode}: connect to a real remote transport and forward auth headers`,
      { timeout: 15000 },
      async () => {
        const app = express();
        app.use(express.json());
        const servers = [];
        const connections = new Map();
        const makeServer = () => {
          const server = new McpServer({ name: `test-${transport}`, version: '1.0.0' });
          server.registerTool(
            'echo',
            { inputSchema: { message: z.string() } },
            async ({ message }) => ({ content: [{ type: 'text', text: message }] }),
          );
          servers.push(server);
          return server;
        };
        app.use((req, res, next) => {
          if (req.headers.authorization !== 'Bearer test') return res.sendStatus(401);
          next();
        });
        if (transport === 'http') {
          app.post('/mcp', async (req, res) => {
            const server = makeServer();
            const wire = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
            await server.connect(wire);
            await wire.handleRequest(req, res, req.body);
          });
          app.get('/mcp', (_req, res) => res.sendStatus(405));
        } else {
          app.get('/sse', async (_req, res) => {
            const wire = new SSEServerTransport('/messages', res);
            connections.set(wire.sessionId, wire);
            await makeServer().connect(wire);
          });
          app.post('/messages', async (req, res) => {
            await connections.get(req.query.sessionId).handlePostMessage(req, res, req.body);
          });
        }
        const listener = app.listen(0, '127.0.0.1');
        await once(listener, 'listening');
        let session;
        try {
          session = await connect(
            {
              transport,
              url: `http://127.0.0.1:${listener.address().port}/${transport === 'http' ? 'mcp' : 'sse'}`,
              headers: authMode === 'manual' ? { Authorization: 'Bearer test' } : {},
            },
            authMode === 'oauth'
              ? { authProvider: { tokens: () => ({ access_token: 'test', token_type: 'Bearer' }) } }
              : {},
          );
          assert.equal(session.client.getServerVersion().name, `test-${transport}`);
          assert.equal((await request(session, 'tools/list', {})).tools[0].name, 'echo');
          assert.equal(
            (
              await request(session, 'tools/call', {
                name: 'echo',
                arguments: { message: '你好 MCP' },
              })
            ).content[0].text,
            '你好 MCP',
          );
        } finally {
          if (session) await close(session);
          await Promise.allSettled(servers.map((server) => server.close()));
          listener.closeAllConnections();
          await new Promise((resolve) => listener.close(resolve));
        }
      },
    );
  }
}

test('reject invalid transports, command arguments, and URL schemes', async () => {
  await assert.rejects(connect({ transport: 'ftp' }), /传输/);
  await assert.rejects(connect({ transport: 'http', url: 'file:///tmp/test' }), /HTTP/);
  await assert.rejects(
    connect({ transport: 'stdio', command: 'node', args: 'not-an-array' }),
    /数组/,
  );
});

test(
  'tools/list preserves output schemas, false annotations and extension metadata while validating standard fields',
  { timeout: 10000 },
  async () => {
    const definition = {
      name: 'definition_probe',
      title: 'Definition probe',
      description: 'Raw tool metadata',
      inputSchema: {
        type: 'object',
        properties: { query: { type: 'string', examples: ['hello'] } },
        required: ['query'],
        additionalProperties: false,
      },
      outputSchema: {
        type: 'object',
        properties: { count: { type: 'integer' } },
        required: ['count'],
      },
      annotations: {
        title: 'Probe',
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        vendorHint: 'preserved',
      },
      _meta: { vendor: { version: 2 } },
      execution: { taskSupport: 'optional', vendorExecution: { preserve: true } },
      icons: [
        { src: 'https://example.com/tool.svg', mimeType: 'image/svg+xml', vendorIcon: 'preserve' },
      ],
      vendorExtension: { enabled: false },
    };
    let invalid = false;
    const app = express();
    app.use(express.json());
    app.post('/mcp', (req, res) => {
      const { id, method } = req.body;
      if (id === undefined) return res.status(202).end();
      res.json({
        jsonrpc: '2.0',
        id,
        result:
          method === 'initialize'
            ? {
                protocolVersion: '2025-03-26',
                capabilities: { tools: {} },
                serverInfo: { name: 'definition-test', version: '1' },
              }
            : {
                tools: [invalid ? { ...definition, inputSchema: { type: 'string' } } : definition],
              },
      });
    });
    app.get('/mcp', (_req, res) => res.sendStatus(405));
    app.delete('/mcp', (_req, res) => res.sendStatus(200));
    const listener = app.listen(0, '127.0.0.1');
    await once(listener, 'listening');
    let session;
    try {
      session = await connect({
        transport: 'http',
        url: `http://127.0.0.1:${listener.address().port}/mcp`,
      });
      assert.deepEqual((await request(session, 'tools/list', {})).tools[0], definition);
      invalid = true;
      await assert.rejects(request(session, 'tools/list', {}));
    } finally {
      if (session) await close(session);
      listener.closeAllConnections();
      await new Promise((resolve) => listener.close(resolve));
    }
  },
);
