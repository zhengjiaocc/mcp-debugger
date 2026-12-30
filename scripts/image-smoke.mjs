import { spawn } from 'node:child_process';
import { once } from 'node:events';
import assert from 'node:assert/strict';

const child = spawn(process.execPath, ['server/index.mjs', '--production'], { stdio: 'inherit' });
const exit = once(child, 'exit');
const base = 'http://127.0.0.1:3100';
const headers = { 'X-MCP-Debug': '1', 'Content-Type': 'application/json' };
try {
  let ready = false;
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      const response = await fetch(`${base}/api/health`, { headers });
      ready = response.ok && (await response.json()).publicMode === true;
      if (ready) break;
    } catch {
      /* Wait for the server to bind its port. */
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.ok(ready, 'Public production server must become healthy');
  for (const transport of ['stdio', 'demo']) {
    const response = await fetch(`${base}/api/connect`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ transport, command: 'node', args: [] }),
    });
    assert.equal(response.status, 403);
  }
  const html = await (await fetch(base)).text();
  const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^\"]+)"/g)].map((match) => match[1]);
  assert.ok(assets.length >= 2);
  for (const asset of assets) assert.equal((await fetch(base + asset)).status, 200);
  assert.match(await (await fetch(`${base}/app-config.js`)).text(), /"publicMode":true/);
  const identity = await fetch(`${base}/api/oauth/nonexistent`, { headers });
  const cookie = identity.headers.get('set-cookie');
  assert.match(cookie, /^__Host-mcp-debug=/);
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/'])
    assert.ok(cookie.includes(flag));
  for (const url of [
    'http://mcp.example.com/mcp',
    'https://127.0.0.1/mcp',
    'https://10.0.0.1/mcp',
  ]) {
    const response = await fetch(`${base}/api/connect`, {
      method: 'POST',
      headers: { ...headers, Origin: 'https://mcp.example.com', Host: 'mcp.example.com' },
      body: JSON.stringify({ transport: 'http', url, authMode: 'oauth', oauth: {} }),
    });
    assert.equal(response.status, 400, 'public OAuth must reject non-HTTPS and private endpoints');
  }
  const metadata = await (
    await fetch(`${base}/oauth/client-metadata.json`, { headers: { Host: 'mcp.example.com' } })
  ).json();
  assert.deepEqual(metadata.redirect_uris, ['https://mcp.example.com/oauth/callback']);
  const callback = await fetch(`${base}/oauth/callback?state=forged&code=forged`, {
    headers: { Host: 'mcp.example.com' },
  });
  assert.equal(callback.status, 400);
  assert.match(callback.headers.get('content-security-policy'), /default-src 'none'/);
  console.log('Production image: frontend, assets, health and remote-only mode passed.');
} finally {
  child.kill('SIGTERM');
  await exit;
}
