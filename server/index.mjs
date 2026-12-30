import express from 'express';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { connect, close, request, methods } from './connection.mjs';
import { createBrowserSessions } from './browser-session.mjs';
import { createOAuthManager } from './oauth.mjs';

const app = express();
const port = Number(process.env.PORT || 3100);
const publicMode = process.env.MCP_PUBLIC_MODE === 'true';
const host = process.env.HOST || '127.0.0.1';
const publicOrigins = (process.env.PUBLIC_ORIGINS || '')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);
const localOrigins = [
  `http://localhost:${port}`,
  `http://127.0.0.1:${port}`,
  `http://[::1]:${port}`,
];
const allowedOrigins = [...localOrigins, ...publicOrigins];
const allowedHosts = new Set(allowedOrigins.map((value) => new URL(value).host));
if (publicMode && !publicOrigins.length) throw new Error('公开模式必须设置 PUBLIC_ORIGINS');
const sessions = new Map();
const browsers = createBrowserSessions({ secure: publicMode });
const oauth = createOAuthManager({ publicMode });
function requestOrigin(req) {
  if (req.headers.origin && allowedOrigins.includes(req.headers.origin)) return req.headers.origin;
  const candidates = allowedOrigins.filter((value) => new URL(value).host === req.headers.host);
  return candidates.find((value) => value.startsWith('https:')) || candidates[0];
}
const MAX_SESSIONS = 16;
let connecting = 0;
const attempts = new Map();

// 到上限时按最近最少使用回收空闲会话，避免刷新页面后被动卡住
function reclaimIdleSessions() {
  const idle = [...sessions.values()]
    .filter((session) => !session.closed && session.pending.size === 0)
    .sort((a, b) => a.lastUsed - b.lastUsed);
  for (const session of idle) {
    if (sessions.size < MAX_SESSIONS) return;
    sessions.delete(session.id);
    close(session).catch(() => {});
  }
}
const root = fileURLToPath(new URL('../', import.meta.url));
app.disable('x-powered-by');
app.use((req, res, next) => {
  if (!allowedHosts.has(req.headers.host))
    return res.status(403).json({ error: '不允许的访问域名' });
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  if (req.path.startsWith('/api/')) {
    if (req.headers['x-mcp-debug'] !== '1')
      return res.status(403).json({ error: '缺少 MCP Debug 请求标识' });
    if (req.headers.origin && !allowedOrigins.includes(req.headers.origin))
      return res.status(403).json({ error: '不允许的请求来源' });
    res.setHeader('Cache-Control', 'no-store');
  }
  next();
});
app.use(express.json({ limit: '2mb' }));
app.get('/api/health', (_req, res) =>
  res.json({ status: 'ok', version: '0.1.0', sessions: sessions.size, publicMode }),
);
app.get('/app-config.js', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res
    .type('application/javascript')
    .send(`window.__MCP_CONFIG__=${JSON.stringify({ publicMode })};`);
});
app.use('/api', browsers.middleware);
app.get('/oauth/client-metadata.json', (req, res) => {
  const origin = publicMode
    ? publicOrigins.find(
        (value) => value.startsWith('https:') && new URL(value).host === req.headers.host,
      ) || publicOrigins.find((value) => value.startsWith('https:'))
    : requestOrigin({ headers: { host: req.headers.host } });
  if (!origin) return res.status(503).json({ error: 'OAuth 需要配置公网 HTTPS 域名' });
  res.setHeader('Cache-Control', 'public, max-age=300');
  res.json({
    client_id: `${origin}/oauth/client-metadata.json`,
    client_name: 'MCP Debug',
    redirect_uris: [`${origin}/oauth/callback`],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  });
});
app.get('/oauth/callback', browsers.middleware, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  );
  try {
    await oauth.callback(req.owner, req.query, requestOrigin(req));
    res
      .type('html')
      .send(
        '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>授权完成 · MCP Debug</title><h2>授权完成</h2><p>请返回原来的 MCP Debug 页面，连接会自动继续。可以关闭此页面。</p></html>',
      );
  } catch {
    res
      .status(400)
      .type('html')
      .send(
        '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>授权未完成 · MCP Debug</title><h2>授权未完成</h2><p>回调可能已过期、已使用或不属于当前浏览器。请返回 MCP Debug，清除授权后重新连接。</p></html>',
      );
  }
});
app.get('/api/oauth/:id', (req, res) => {
  const grant = oauth.owned(req.params.id, req.owner);
  if (!grant) return res.status(404).json({ error: '授权已失效，请重新连接' });
  res.json({ status: grant.status });
});
async function clearGrant(grant, owner) {
  if (!grant) return;
  oauth.remove(grant.id, owner);
  await Promise.allSettled(
    [...sessions.values()]
      .filter((session) => session.authorizationId === grant.id)
      .map(async (session) => {
        sessions.delete(session.id);
        await close(session);
      }),
  );
}
app.delete('/api/oauth/:id', async (req, res) => {
  await clearGrant(oauth.owned(req.params.id, req.owner), req.owner);
  res.json({ ok: true });
});
app.post('/api/oauth/clear', async (req, res, next) => {
  try {
    await clearGrant(oauth.find(req.owner, req.body, requestOrigin(req)), req.owner);
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});
app.post('/api/connect', async (req, res, next) => {
  if (publicMode) {
    if (!['http', 'sse'].includes(req.body.transport))
      return res
        .status(403)
        .json({ error: '公开模式仅支持远程 HTTP / SSE，已禁用 stdio 和本地示例' });
    for (const [key, limit] of [
      [req.owner.id, 30],
      [req.socket.remoteAddress, 120],
    ]) {
      const window = attempts.get(key) || { start: Date.now(), count: 0 };
      if (Date.now() - window.start > 60000) {
        window.start = Date.now();
        window.count = 0;
      }
      attempts.set(key, window);
      if (++window.count > limit)
        return res.status(429).json({ error: '连接过于频繁，请稍后再试' });
    }
  }
  if (sessions.size + connecting >= MAX_SESSIONS && publicMode)
    return res.status(429).json({ error: '连接数已达上限，请稍后再试' });
  connecting++;
  let grant;
  let grantLocked = false;
  try {
    if (sessions.size >= MAX_SESSIONS) reclaimIdleSessions();
    if (sessions.size >= MAX_SESSIONS)
      return res.status(429).json({ error: '连接数已达上限，请先断开空闲连接' });
    if (req.body.authMode === 'oauth') {
      grant = oauth.prepare(req.owner, req.body, requestOrigin(req));
      const pending = oauth.pending(grant);
      if (pending) return res.status(202).json(pending);
      if (grant.busy || grant.status === 'exchanging')
        return res.status(409).json({ error: '正在处理授权，请稍后再试' });
      grant.busy = true;
      grantLocked = true;
    }
    const session = await connect(req.body, { authProvider: grant?.provider });
    if (req.owner.expires <= Date.now() || grant?.deleted) {
      await close(session);
      throw new Error('会话或授权已失效，请重新连接');
    }
    session.owner = req.owner.id;
    session.ownerExpires = req.owner.expires;
    session.authorizationId = grant?.id;
    sessions.set(session.id, session);
    res.json({
      sessionId: session.id,
      server: session.client.getServerVersion(),
      capabilities: session.client.getServerCapabilities(),
      instructions: session.client.getInstructions(),
    });
  } catch (error) {
    const pending = grant && oauth.pending(grant);
    if (pending) return res.status(202).json(pending);
    next(
      grant
        ? new Error('OAuth 连接失败，请检查服务地址、客户端注册及回调地址；可清除授权后重试')
        : error,
    );
  } finally {
    if (grantLocked) grant.busy = false;
    connecting--;
  }
});
app.post('/api/sessions/:id/close', async (req, res) => {
  const session = sessions.get(req.params.id);
  res.status(204).end();
  if (!session || session.owner !== req.owner.id) return;
  sessions.delete(req.params.id);
  await close(session).catch(() => {});
});
app.use('/api/sessions/:id', (req, res, next) => {
  const session = sessions.get(req.params.id);
  if (!session || session.owner !== req.owner.id || session.ownerExpires <= Date.now())
    return res.status(404).json({ error: '连接已失效，请重新连接' });
  session.lastUsed = Date.now();
  res.locals.session = session;
  next();
});
app.post('/api/sessions/:id/request', async (req, res, next) => {
  try {
    const { method, params, requestId = randomUUID() } = req.body;
    if (!Object.hasOwn(methods, method))
      return res.status(400).json({ error: '不支持的 MCP 方法' });
    if (typeof requestId !== 'string' || requestId.length > 100)
      return res.status(400).json({ error: '请求 ID 无效' });
    const start = performance.now();
    const result = await request(res.locals.session, method, params, requestId);
    res.json({ result, duration: Math.round(performance.now() - start) });
  } catch (error) {
    next(
      res.locals.session.authorizationId
        ? new Error('MCP 请求失败，授权可能已过期，请重新连接或重新授权')
        : error,
    );
  }
});
app.post('/api/sessions/:id/cancel', (req, res) => {
  res.locals.session.pending.get(req.body.requestId)?.abort();
  res.json({ ok: true });
});
app.get('/api/sessions/:id/events', (req, res) => {
  const session = res.locals.session;
  res.json({
    closed: session.closed,
    events: session.events.filter((event) => event.seq > Number(req.query.after || 0)),
  });
});
app.delete('/api/sessions/:id', async (req, res, next) => {
  try {
    await close(res.locals.session);
    sessions.delete(req.params.id);
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});
app.use('/api', (_req, res) => res.status(404).json({ error: '接口不存在' }));
app.use((error, _req, res, _next) => res.status(400).json({ error: error.message || '请求失败' }));
if (process.argv.includes('--production')) {
  app.use(
    express.static(path.join(root, 'dist'), {
      setHeaders(res, file) {
        if (file.endsWith('.html')) res.setHeader('Cache-Control', 'no-store');
      },
    }),
  );
  app.get('/{*path}', (_req, res) => res.sendFile(path.join(root, 'dist/index.html')));
} else {
  const { createServer } = await import('vite');
  const vite = await createServer({
    root,
    server: { middlewareMode: true, hmr: { host: '127.0.0.1' } },
    appType: 'spa',
  });
  app.use(vite.middlewares);
}
const server = app.listen(port, host, () =>
  console.log(
    `MCP Debug → http://${host}:${port} (${publicMode ? 'public remote-only' : 'local'})`,
  ),
);
const cleanup = setInterval(() => {
  browsers.cleanup();
  const expiredGrants = new Set(oauth.cleanup());
  for (const [key, window] of attempts) if (Date.now() - window.start > 60000) attempts.delete(key);
  for (const [id, session] of sessions) {
    if (
      Date.now() - session.lastUsed > 10 * 60 * 1000 ||
      session.ownerExpires <= Date.now() ||
      expiredGrants.has(session.authorizationId)
    ) {
      sessions.delete(id);
      close(session).catch(() => {});
    }
  }
}, 60000).unref();
async function shutdown() {
  clearInterval(cleanup);
  await Promise.allSettled([...sessions.values()].map(close));
  server.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
