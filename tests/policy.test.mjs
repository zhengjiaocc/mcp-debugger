import test from 'node:test';
import assert from 'node:assert/strict';
import { isPublicAddress, validatePublicUrl, createPublicFetch } from '../server/policy.mjs';
import { connect } from '../server/connection.mjs';

test('public mode blocks loopback, private networks, mapped IPv6, metadata and reserved IPs', () => {
  for (const ip of [
    '127.0.0.1',
    '10.0.0.1',
    '172.16.1.1',
    '192.168.0.1',
    '169.254.169.254',
    '100.100.100.200',
    '0.0.0.0',
    '::1',
    'fc00::1',
    'fe80::1',
    '::ffff:127.0.0.1',
    '224.0.0.1',
    '192.0.2.1',
  ]) {
    assert.equal(isPublicAddress(ip), false, ip);
    const host = ip.includes(':') ? `[${ip}]` : ip;
    assert.throws(() => validatePublicUrl(`http://${host}/mcp`));
  }
  for (const ip of ['1.1.1.1', '8.8.8.8', '2606:4700:4700::1111'])
    assert.equal(isPublicAddress(ip), true);
  assert.throws(() => validatePublicUrl('http://localhost/mcp'));
  assert.throws(() => validatePublicUrl('http://a.local/mcp'));
  assert.throws(() => validatePublicUrl('https://user:password@example.com/mcp'));
  assert.equal(validatePublicUrl('https://mcp.example.com/mcp').host, 'mcp.example.com');
});

test('public mode rejects stdio and demo before starting any child process', async () => {
  const previous = process.env.MCP_PUBLIC_MODE;
  process.env.MCP_PUBLIC_MODE = 'true';
  try {
    await assert.rejects(connect({ transport: 'stdio', command: 'node', args: [] }), /禁用/);
    await assert.rejects(connect({ transport: 'demo' }), /禁用/);
    await assert.rejects(connect({ transport: 'http', url: 'http://127.1/mcp' }), /不允许/);
    await assert.rejects(connect({ transport: 'http', url: 'http://2130706433/mcp' }), /不允许/);
    await assert.rejects(
      connect({ transport: 'http', url: 'http://[::ffff:127.0.0.1]/mcp' }),
      /不允许/,
    );
  } finally {
    if (previous === undefined) delete process.env.MCP_PUBLIC_MODE;
    else process.env.MCP_PUBLIC_MODE = previous;
  }
});

test('public fetch guards DNS resolution at the actual network connection', async () => {
  const network = createPublicFetch();
  try {
    await assert.rejects(network.fetch('http://127.0.0.1.nip.io/mcp'), /fetch failed|公开模式/);
  } finally {
    await network.close();
  }
});
