import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { once } from 'node:events';
import http from 'node:http';

test(
  'local proxy: origin protection, session lifecycle, requests, cancellation, and errors',
  { timeout: 25000 },
  async () => {
    const probe = net.createServer().listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const port = probe.address().port;
    await new Promise((resolve) => probe.close(resolve));
    const child = spawn(process.execPath, ['server/index.mjs', '--production'], {
      env: { ...process.env, PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let output = '';
    child.stderr.on('data', (data) => {
      output += data;
    });
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`Proxy startup timed out: ${output}`)),
          12000,
        );
        child.once('exit', (code) => {
          clearTimeout(timer);
          reject(new Error(`Proxy exited (${code}): ${output}`));
        });
        child.stdout.on('data', (data) => {
          output += data;
          if (output.includes('MCP Debug →')) {
            clearTimeout(timer);
            resolve();
          }
        });
      });
      const base = `http://127.0.0.1:${port}`;
      const headers = { 'X-MCP-Debug': '1', 'Content-Type': 'application/json' };
      // Health remains stateless; bootstrap a browser identity through an API route.
      const browser = await fetch(`${base}/api/oauth/nonexistent`, { headers });
      headers.Cookie = browser.headers.get('set-cookie').split(';')[0];
      const call = (url, body, method = 'POST') =>
        fetch(`${base}/api${url}`, {
          method,
          headers,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      assert.equal((await fetch(`${base}/api/health`)).status, 403);
      assert.equal(
        (
          await fetch(`${base}/api/health`, {
            headers: { ...headers, Origin: 'https://untrusted.example' },
          })
        ).status,
        403,
      );
      const badHostStatus = await new Promise((resolve, reject) => {
        const req = http.get(
          `${base}/api/health`,
          { headers: { ...headers, Host: 'untrusted.example' } },
          (res) => {
            res.resume();
            resolve(res.statusCode);
          },
        );
        req.on('error', reject);
      });
      assert.equal(badHostStatus, 403);
      assert.equal((await call('/health', undefined, 'GET')).status, 200);
      const home = await fetch(base);
      assert.equal(home.status, 200);
      assert.match(await home.text(), /MCP Debug/);
      const response = await call('/connect', { transport: 'demo' });
      assert.equal(response.status, 200);
      const { sessionId, server, capabilities } = await response.json();
      for (const [suffix, method, body] of [
        ['/events', 'GET'],
        ['/request', 'POST', { method: 'tools/list' }],
        ['/cancel', 'POST', { requestId: 'test' }],
        ['', 'DELETE'],
      ]) {
        const foreign = await fetch(`${base}/api/sessions/${sessionId}${suffix}`, {
          method,
          headers: { 'X-MCP-Debug': '1', 'Content-Type': 'application/json' },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        assert.equal(foreign.status, 404, `other browser must not access ${method} ${suffix}`);
      }
      assert.equal(
        (
          await fetch(`${base}/api/sessions/${sessionId}/close`, {
            method: 'POST',
            headers: { 'X-MCP-Debug': '1' },
          })
        ).status,
        204,
      );
      assert.equal(server.name, 'playground-server');
      assert.ok(capabilities.tools);
      try {
        const listed = await call(`/sessions/${sessionId}/request`, { method: 'tools/list' });
        assert.equal((await listed.json()).result.tools.length, 5);
        const called = await call(`/sessions/${sessionId}/request`, {
          method: 'tools/call',
          params: { name: 'echo', arguments: { message: '真实 API 调用' } },
        });
        assert.equal((await called.json()).result.content[0].text, '真实 API 调用');
        assert.equal(
          (await call(`/sessions/${sessionId}/request`, { method: 'constructor' })).status,
          400,
        );
        const pending = call(`/sessions/${sessionId}/request`, {
          method: 'tools/call',
          params: { name: 'simulate_delay', arguments: { seconds: 30 } },
          requestId: 'cancel-api',
        });
        await new Promise((resolve) => setTimeout(resolve, 100));
        assert.equal(
          (await call(`/sessions/${sessionId}/cancel`, { requestId: 'cancel-api' })).status,
          200,
        );
        const cancelled = await pending;
        assert.equal(cancelled.status, 400);
        assert.match((await cancelled.json()).error, /abort|cancel/i);
        const events = await (await call(`/sessions/${sessionId}/events`, undefined, 'GET')).json();
        assert.ok(events.events.some((event) => event.message.method === 'initialize'));
        assert.ok(
          events.events.some((event) => event.message.method === 'notifications/cancelled'),
        );
        const latest = events.events.at(-1).seq;
        assert.equal(
          (
            await (
              await call(`/sessions/${sessionId}/events?after=${latest}`, undefined, 'GET')
            ).json()
          ).events.length,
          0,
        );
      } finally {
        assert.equal((await call(`/sessions/${sessionId}`, undefined, 'DELETE')).status, 200);
        assert.equal((await call(`/sessions/${sessionId}/events`, undefined, 'GET')).status, 404);
      }
    } finally {
      const exited = once(child, 'exit');
      child.kill();
      await Promise.race([
        exited,
        new Promise((resolve) => {
          const timer = setTimeout(() => {
            child.kill('SIGKILL');
            resolve();
          }, 3000);
          timer.unref();
        }),
      ]);
    }
  },
);
