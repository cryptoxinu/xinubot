import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toolTokens } from '../../src/prompt/estimate.ts';
import { argsFault, modelSchema } from '../../src/tools/schema.ts';
import { webLab } from '../support/web-lab.ts';

test('schemas: the two web tools that every prompt has take little of it, and no field that is not theirs', async (t) => {
  const x = await webLab(t);
  const all = x.tools.all().filter((tool) => tool.name.startsWith('web_') && tool.load === 'always');
  assert.deepEqual(
    all.map((tool) => [tool.name, tool.load, Object.keys(tool.operations)]),
    [
      ['web_search', 'always', ['search', 'x_search']],
      ['web_fetch', 'always', ['fetch']],
    ],
  );
  const tokens = toolTokens(all.map(modelSchema));
  t.diagnostic(`${tokens} tokens`);
  assert.ok(tokens <= 320, `${tokens} tokens`);
  const fetch = all[1]?.operations['fetch']?.schema ?? {};
  const url = 'https://example.com/';
  assert.equal(argsFault(fetch, { urls: [url], offset: 0, maxAgeSeconds: 86_400 }), null);
  for (const wrong of [
    {},
    { urls: [] },
    { urls: Array(6).fill(url) as string[] },
    { urls: [`${url}${'a'.repeat(2048)}`] },
    { urls: [url], offset: -1 },
    { urls: [url], maxAgeSeconds: 86_401 },
    { urls: [url], headers: {} },
    { urls: url },
  ])
    assert.notEqual(argsFault(fetch, wrong), null, JSON.stringify(wrong).slice(0, 80));
});
