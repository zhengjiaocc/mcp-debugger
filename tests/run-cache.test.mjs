import test from 'node:test';
import assert from 'node:assert/strict';

function cacheRun(cache, run, max = 256) {
  const next = new Map(cache);
  const key = JSON.stringify([run.sessionId, run.method, run.name]);
  next.delete(key);
  next.set(key, run);
  while (next.size > max) next.delete(next.keys().next().value);
  return next;
}

function getRun(cache, sessionId, method, name) {
  return cache.get(JSON.stringify([sessionId, method, name])) ?? null;
}

test('switching tools and capability types restores the most recent response per session', () => {
  const first = {
    id: 'one',
    sessionId: 'session-a',
    method: 'tools/call',
    name: 'search',
    params: { name: 'search', arguments: { query: 'mcp' } },
    result: { content: [{ type: 'text', text: 'MCP' }] },
    duration: 4,
    failed: false,
  };
  const otherTool = {
    ...first,
    id: 'two',
    name: 'echo',
    params: { name: 'echo', arguments: { message: 'hello' } },
    result: { content: [{ type: 'text', text: 'hello' }] },
  };
  const resource = {
    ...first,
    id: 'three',
    method: 'resources/read',
    name: 'manual',
    params: { uri: 'mcp://manual' },
    result: { contents: [{ text: 'Guide' }] },
  };
  let cache = new Map();
  cache = cacheRun(cache, first);
  cache = cacheRun(cache, otherTool);
  cache = cacheRun(cache, resource);
  assert.equal(getRun(cache, 'session-a', 'tools/call', 'search'), first);
  assert.equal(getRun(cache, 'session-a', 'tools/call', 'echo'), otherTool);
  assert.equal(getRun(cache, 'session-a', 'resources/read', 'manual'), resource);
  assert.equal(getRun(cache, 'session-a', 'tools/call', 'manual'), null);
  assert.equal(getRun(cache, 'session-b', 'tools/call', 'search'), null);
  const refreshed = {
    ...first,
    id: 'four',
    result: { content: [{ type: 'text', text: 'new result' }] },
  };
  cache = cacheRun(cache, refreshed);
  assert.equal(cache.size, 3);
  assert.equal(getRun(cache, 'session-a', 'tools/call', 'search'), refreshed);
});

test('clearing one tool response leaves other tools and sessions untouched', () => {
  const first = { id: 'one', sessionId: 'a', method: 'tools/call', name: 'search' };
  const other = { id: 'two', sessionId: 'a', method: 'tools/call', name: 'echo' };
  const anotherSession = { id: 'three', sessionId: 'b', method: 'tools/call', name: 'search' };
  const cache = [first, other, anotherSession].reduce((acc, run) => cacheRun(acc, run), new Map());
  const cleared = new Map(cache);
  cleared.delete(JSON.stringify(['a', 'tools/call', 'search']));
  assert.equal(getRun(cleared, 'a', 'tools/call', 'search'), null);
  assert.equal(getRun(cleared, 'a', 'tools/call', 'echo'), other);
  assert.equal(getRun(cleared, 'b', 'tools/call', 'search'), anotherSession);
});

test('cache removes least-recently-run entries after its size limit', () => {
  const run = (index) => ({
    id: String(index),
    sessionId: 'session',
    method: 'tools/call',
    name: `tool-${index}`,
  });
  let cache = new Map();
  for (let index = 0; index < 3; index++) cache = cacheRun(cache, run(index), 2);
  assert.equal(cache.size, 2);
  assert.equal(getRun(cache, 'session', 'tools/call', 'tool-0'), null);
  assert.ok(getRun(cache, 'session', 'tools/call', 'tool-1'));
  assert.ok(getRun(cache, 'session', 'tools/call', 'tool-2'));
});
