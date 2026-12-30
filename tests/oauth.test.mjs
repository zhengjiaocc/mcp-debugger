import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createOAuthManager, validateOAuthUrl } from '../server/oauth.mjs';
import { createBrowserSessions } from '../server/browser-session.mjs';

test('OAuth URL policy requires public HTTPS; discovery issuer/endpoints and expired grants are checked', async () => {
  for (const url of [
    'http://example.com',
    'https://127.0.0.1',
    'https://[::1]',
    'https://10.0.0.1',
    'https://localhost',
    'https://user:pass@example.com',
    'https://example.com/#fragment',
    'file:///test',
  ])
    assert.throws(() => validateOAuthUrl(url, true));
  assert.equal(validateOAuthUrl('https://mcp.example.com/mcp', true).hostname, 'mcp.example.com');
  assert.equal(validateOAuthUrl('http://127.0.0.1:1234/mcp', false).protocol, 'http:');
  assert.throws(() => validateOAuthUrl('http://example.com/mcp', false));
  let time = 1000;
  const manager = createOAuthManager({ publicMode: true, now: () => time });
  const owner = { id: 'a', expires: time + 3600000 };
  const config = { transport: 'http', url: 'https://mcp.example.com/mcp', oauth: {} };
  const grant = manager.prepare(owner, config, 'https://debug.example.com');
  const metadata = {
    issuer: 'https://auth.example.com',
    authorization_endpoint: 'https://auth.example.com/authorize',
    token_endpoint: 'https://auth.example.com/token',
  };
  assert.throws(
    () =>
      grant.provider.saveDiscoveryState({
        authorizationServerUrl: 'https://auth.example.com',
        authorizationServerMetadata: { ...metadata, issuer: 'https://evil.example.com' },
      }),
    /issuer/,
  );
  assert.throws(
    () =>
      grant.provider.saveDiscoveryState({
        authorizationServerUrl: 'https://auth.example.com',
        authorizationServerMetadata: { ...metadata, token_endpoint: 'https://10.0.0.1/token' },
      }),
    /不允许/,
  );
  grant.provider.saveDiscoveryState({
    authorizationServerUrl: 'https://auth.example.com',
    authorizationServerMetadata: metadata,
  });
  const state = grant.provider.state();
  grant.provider.saveCodeVerifier('test-verifier');
  const authorization = new URL(
    `https://auth.example.com/authorize?state=${state}&code_challenge=test&code_challenge_method=S256&redirect_uri=${encodeURIComponent(grant.redirectUrl)}`,
  );
  grant.provider.redirectToAuthorization(authorization);
  assert.throws(
    () => grant.provider.redirectToAuthorization(new URL('https://evil.example.com/authorize')),
    /不匹配/,
  );
  time += 10 * 60000 + 1;
  await assert.rejects(
    manager.callback(owner, { state, code: 'unused' }, 'https://debug.example.com'),
    /过期/,
  );
  assert.deepEqual(manager.cleanup(), [grant.id]);
  assert.throws(() => grant.provider.tokens(), /失效/);
});

test('anonymous identity uses unguessable, fixed-lifetime, HttpOnly host-only cookies', () => {
  let time = 0;
  const browsers = createBrowserSessions({ secure: true, now: () => time });
  let cookie;
  const response = {
    setHeader: (_name, value) => {
      cookie = value;
    },
  };
  const first = { headers: {} };
  browsers.middleware(first, response, () => {});
  assert.match(
    cookie,
    /^__Host-mcp-debug=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=28800; Secure$/,
  );
  const second = { headers: { cookie: cookie.split(';')[0] } };
  browsers.middleware(second, response, () => {});
  assert.equal(first.owner.id, second.owner.id);
  time += 8 * 3600000 + 1;
  browsers.cleanup();
  const third = { headers: second.headers };
  browsers.middleware(third, response, () => {});
  assert.notEqual(third.owner.id, first.owner.id);
});

test(
  'OAuth end to end: DCR, PKCE, callback ownership/replay, refresh, manual client ID, clearing and cancellation',
  { timeout: 45000 },
  async () => {
    let remoteBase;
    let accessToken = 'access-one';
    let tokenCalls = 0;
    let registrations = 0;
    const codes = new Map();
    const remote = http.createServer(async (req, res) => {
      try {
        const url = new URL(req.url, remoteBase);
        if (url.pathname !== '/mcp')
          assert.equal(
            req.headers['x-mcp-secret'],
            undefined,
            'MCP headers must not leak to OAuth endpoints',
          );
        const json = (status, value, extra = {}) => {
          res.writeHead(status, { 'Content-Type': 'application/json', ...extra });
          res.end(JSON.stringify(value));
        };
        if (url.pathname.includes('oauth-protected-resource'))
          return json(200, {
            resource: `${remoteBase}/mcp`,
            authorization_servers: [remoteBase],
            scopes_supported: ['tools:read'],
          });
        if (
          url.pathname.includes('oauth-authorization-server') ||
          url.pathname.includes('openid-configuration')
        )
          return json(200, {
            issuer: remoteBase,
            authorization_endpoint: `${remoteBase}/authorize`,
            token_endpoint: `${remoteBase}/token`,
            registration_endpoint: `${remoteBase}/register`,
            response_types_supported: ['code'],
            grant_types_supported: ['authorization_code', 'refresh_token'],
            code_challenge_methods_supported: ['S256'],
            token_endpoint_auth_methods_supported: ['none'],
          });
        let body = '';
        for await (const chunk of req) body += chunk;
        if (url.pathname === '/register') {
          registrations++;
          const metadata = JSON.parse(body);
          return json(201, { ...metadata, client_id: 'registered-client' });
        }
        if (url.pathname === '/authorize') {
          assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
          assert.ok(url.searchParams.get('state'));
          assert.equal(url.searchParams.get('scope'), 'tools:read');
          const code = `code-${codes.size}`;
          codes.set(code, Object.fromEntries(url.searchParams));
          const callback = new URL(url.searchParams.get('redirect_uri'));
          callback.searchParams.set('code', code);
          callback.searchParams.set('state', url.searchParams.get('state'));
          callback.searchParams.set('iss', remoteBase);
          res.writeHead(302, { Location: callback.href });
          return res.end();
        }
        if (url.pathname === '/token') {
          tokenCalls++;
          const form = new URLSearchParams(body);
          if (form.get('grant_type') === 'authorization_code') {
            const code = codes.get(form.get('code'));
            assert.ok(code, 'authorization code must exist');
            codes.delete(form.get('code'));
            assert.equal(form.get('redirect_uri'), code.redirect_uri);
            assert.equal(
              createHash('sha256').update(form.get('code_verifier')).digest('base64url'),
              code.code_challenge,
            );
            assert.equal(form.get('client_id'), code.client_id);
          } else {
            assert.equal(form.get('grant_type'), 'refresh_token');
            assert.equal(form.get('refresh_token'), 'refresh-secret');
            accessToken = 'access-refreshed';
          }
          return json(200, {
            access_token: accessToken,
            token_type: 'Bearer',
            refresh_token: 'refresh-secret',
            expires_in: 3600,
          });
        }
        if (url.pathname === '/mcp') {
          if (req.headers.authorization !== `Bearer ${accessToken}`)
            return json(
              401,
              {},
              {
                'WWW-Authenticate': `Bearer resource_metadata="${remoteBase}/.well-known/oauth-protected-resource", scope="tools:read"`,
              },
            );
          assert.equal(req.headers['x-mcp-secret'], 'mcp-only');
          if (req.method === 'GET') return json(405, {});
          if (req.method === 'DELETE') return json(200, {});
          const rpc = JSON.parse(body);
          if (rpc.id === undefined) {
            res.writeHead(202);
            return res.end();
          }
          return json(200, {
            jsonrpc: '2.0',
            id: rpc.id,
            result:
              rpc.method === 'initialize'
                ? {
                    protocolVersion: '2025-03-26',
                    capabilities: { tools: {} },
                    serverInfo: { name: 'oauth-test', version: '1' },
                  }
                : { tools: [] },
          });
        }
        json(404, {});
      } catch (error) {
        res.writeHead(500);
        res.end('Mock assertion failed');
        remote.testError = error;
      }
    });
    remote.listen(0, '127.0.0.1');
    await once(remote, 'listening');
    remoteBase = `http://127.0.0.1:${remote.address().port}`;
    const probe = http.createServer().listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const port = probe.address().port;
    await new Promise((resolve) => probe.close(resolve));
    const child = spawn(process.execPath, ['server/index.mjs', '--production'], {
      env: { ...process.env, PORT: String(port), MCP_PUBLIC_MODE: 'false', PUBLIC_ORIGINS: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let output = '';
    child.stderr.on('data', (chunk) => {
      output += chunk;
    });
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Startup timed out: ${output}`)), 10000);
        child.once('exit', () => {
          clearTimeout(timer);
          reject(new Error(output));
        });
        child.stdout.on('data', (chunk) => {
          output += chunk;
          if (output.includes('MCP Debug →')) {
            clearTimeout(timer);
            resolve();
          }
        });
      });
      const base = `http://127.0.0.1:${port}`;
      const headers = { 'X-MCP-Debug': '1', 'Content-Type': 'application/json' };
      const init = await fetch(`${base}/api/oauth/nonexistent`, { headers });
      headers.Cookie = init.headers.get('set-cookie').split(';')[0];
      const api = (path, body, method = 'POST', identity = headers) =>
        fetch(`${base}/api${path}`, {
          method,
          headers: identity,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      const config = {
        authMode: 'oauth',
        transport: 'http',
        url: `${remoteBase}/mcp`,
        headers: { 'X-MCP-Secret': 'mcp-only' },
        oauth: {},
      };
      const begin = async (target = config) => {
        const response = await api('/connect', target);
        const data = await response.json();
        assert.equal(response.status, 202, JSON.stringify(data));
        assert.ok(data.authRequired);
        assert.equal(Object.keys(data).length, 3, 'no credentials exposed');
        return data;
      };
      const pending = await begin();
      assert.equal(registrations, 1);
      const status = await api(`/oauth/${pending.authorizationId}`, undefined, 'GET', {
        'X-MCP-Debug': '1',
      });
      assert.equal(status.status, 404);
      const callbackResponse = await fetch(pending.authorizationUrl, { redirect: 'manual' });
      const callback = callbackResponse.headers.get('location');
      assert.ok(callback);
      assert.equal((await fetch(callback)).status, 400, 'other browser cannot consume state');
      assert.equal(tokenCalls, 0);
      const tampered = new URL(callback);
      tampered.searchParams.set('state', 'invalid');
      assert.equal((await fetch(tampered, { headers: { Cookie: headers.Cookie } })).status, 400);
      const callbacks = await Promise.all(
        [1, 2].map(() => fetch(callback, { headers: { Cookie: headers.Cookie } })),
      );
      assert.deepEqual(
        callbacks.map((response) => response.status).sort(),
        [200, 400],
        'concurrent callback replay rejected',
      );
      const authorized = callbacks.find((response) => response.status === 200);
      assert.equal(authorized.status, 200);
      assert.match(authorized.headers.get('content-security-policy'), /default-src 'none'/);
      assert.equal(authorized.headers.get('cache-control'), 'no-store');
      assert.equal(tokenCalls, 1);
      assert.equal(
        (await fetch(callback, { headers: { Cookie: headers.Cookie } })).status,
        400,
        'callback replay rejected',
      );
      assert.equal(tokenCalls, 1);
      assert.equal(
        (await (await api(`/oauth/${pending.authorizationId}`, undefined, 'GET')).json()).status,
        'authorized',
      );
      const connected = await api('/connect', config);
      const connection = await connected.json();
      assert.equal(connected.status, 200, JSON.stringify(connection));
      assert.equal(connection.server.name, 'oauth-test');
      const events = await (
        await api(`/sessions/${connection.sessionId}/events`, undefined, 'GET')
      ).text();
      assert.doesNotMatch(events, /access-one|refresh-secret|code_verifier/);
      // Expire the access token at the resource server, forcing the SDK refresh flow.
      accessToken = 'expired-at-server';
      const refreshed = await api(`/sessions/${connection.sessionId}/request`, {
        method: 'tools/list',
      });
      assert.equal(refreshed.status, 200, await refreshed.text());
      assert.equal(tokenCalls, 2);
      const customScope = await begin({
        ...config,
        oauth: { clientId: 'pre-registered', scope: 'profile:read' },
      });
      assert.equal(new URL(customScope.authorizationUrl).searchParams.get('scope'), 'profile:read');
      const wrongIssuer = new URL(`${base}/oauth/callback`);
      wrongIssuer.searchParams.set(
        'state',
        new URL(customScope.authorizationUrl).searchParams.get('state'),
      );
      wrongIssuer.searchParams.set('code', 'unused');
      wrongIssuer.searchParams.set('iss', 'https://different.example.com');
      assert.equal((await fetch(wrongIssuer, { headers: { Cookie: headers.Cookie } })).status, 400);
      assert.equal(tokenCalls, 2, 'issuer mismatch must not exchange the code');
      assert.equal(accessToken, 'access-refreshed');
      await api(`/oauth/${pending.authorizationId}`, undefined, 'DELETE', { 'X-MCP-Debug': '1' });
      assert.equal(
        (await api(`/oauth/${pending.authorizationId}`, undefined, 'GET')).status,
        200,
        'foreign clear cannot delete grant',
      );
      assert.equal((await api('/oauth/clear', config)).status, 200);
      assert.equal((await api(`/oauth/${pending.authorizationId}`, undefined, 'GET')).status, 404);
      assert.equal(
        (await api(`/sessions/${connection.sessionId}/events`, undefined, 'GET')).status,
        404,
        'clear closes authorized MCP connections',
      );
      const manual = { ...config, oauth: { clientId: 'pre-registered' } };
      const manualPending = await begin(manual);
      assert.equal(
        new URL(manualPending.authorizationUrl).searchParams.get('client_id'),
        'pre-registered',
      );
      assert.equal(registrations, 1, 'pre-registered client bypasses DCR');
      const cancel = new URL(`${base}/oauth/callback`);
      cancel.searchParams.set(
        'state',
        new URL(manualPending.authorizationUrl).searchParams.get('state'),
      );
      cancel.searchParams.set('error', 'access_denied');
      cancel.searchParams.set('error_description', '<script>evil</script>');
      const denied = await fetch(cancel, { headers: { Cookie: headers.Cookie } });
      assert.equal(denied.status, 400);
      assert.doesNotMatch(await denied.text(), /<script>|evil/);
      assert.equal(
        (await (await api(`/oauth/${manualPending.authorizationId}`, undefined, 'GET')).json())
          .status,
        'failed',
      );
      assert.equal(tokenCalls, 2);
      const metadata = await (await fetch(`${base}/oauth/client-metadata.json`)).json();
      assert.deepEqual(metadata.redirect_uris, [`${base}/oauth/callback`]);
      if (remote.testError) throw remote.testError;
    } finally {
      const exit = once(child, 'exit');
      child.kill();
      await exit;
      remote.closeAllConnections();
      await new Promise((resolve) => remote.close(resolve));
    }
  },
);
