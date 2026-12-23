import assert from 'node:assert/strict';
import { request } from 'node:http';
import { test } from 'node:test';
import { startLoopback, type TurnHandler } from '../../../src/runtime/claude-plan/loopback.ts';

const silentLog = { info: () => undefined, error: () => undefined };

/** POSTs to the loopback endpoint and resolves with the status and the full streamed body. */
function post(
  url: string,
  o: { path?: string; method?: string; token?: string; body?: string },
): Promise<{ status: number; body: string }> {
  const target = new URL(o.path ?? '/turn', url);
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (o.token !== undefined) headers['authorization'] = `Bearer ${o.token}`;
    const req = request(target, { method: o.method ?? 'POST', headers }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    if (o.body !== undefined) req.write(o.body);
    req.end();
  });
}

const echo: TurnHandler = async function* (prompt) {
  await Promise.resolve();
  yield 'a:';
  yield prompt;
};

test('claude-plan.loopback: a good token on 127.0.0.1 streams the turn back', async () => {
  const ctl = await startLoopback({ handle: echo, log: silentLog });
  try {
    assert.ok(ctl.url().startsWith('http://127.0.0.1:'), 'bound to loopback only');
    const res = await post(ctl.url(), { token: ctl.token(), body: JSON.stringify({ text: 'hi' }) });
    assert.equal(res.status, 200);
    assert.equal(res.body, 'a:hi');
  } finally {
    await ctl.stop();
  }
});

test('claude-plan.loopback: a missing or wrong token is rejected', async () => {
  const ctl = await startLoopback({ handle: echo, log: silentLog });
  try {
    assert.equal((await post(ctl.url(), { body: JSON.stringify({ text: 'hi' }) })).status, 401);
    assert.equal(
      (await post(ctl.url(), { token: 'wrong', body: JSON.stringify({ text: 'hi' }) })).status,
      401,
    );
  } finally {
    await ctl.stop();
  }
});

test('claude-plan.loopback: only POST /turn is served, and the body must carry text', async () => {
  const ctl = await startLoopback({ handle: echo, log: silentLog });
  try {
    const t = ctl.token();
    assert.equal((await post(ctl.url(), { token: t, method: 'GET' })).status, 404);
    assert.equal((await post(ctl.url(), { token: t, path: '/other', body: '{}' })).status, 404);
    assert.equal((await post(ctl.url(), { token: t, body: 'not json' })).status, 400);
    assert.equal((await post(ctl.url(), { token: t, body: JSON.stringify({ nope: 1 }) })).status, 400);
  } finally {
    await ctl.stop();
  }
});

test('claude-plan.loopback: a fresh token is minted at each start and discarded at stop', async () => {
  const a = await startLoopback({ handle: echo, log: silentLog });
  const tokenA = a.token();
  await a.stop();
  const b = await startLoopback({ handle: echo, log: silentLog });
  try {
    assert.notEqual(b.token(), tokenA, 'a new start mints a new token');
  } finally {
    await b.stop();
  }
});
