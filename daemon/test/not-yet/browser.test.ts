import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { browserModule } from '../../src/browser/module.ts';
import { testChrome } from '../support/browser-lab.ts';
import { onRealTime, words } from '../support/core-tools.ts';
import { webLab } from '../support/web-lab.ts';

test('notyet.kinds: what the browser cannot do says whether the owner can help, and what can be done now', async (t) => {
  const x = await webLab(t, {
    more: (root, web) => [onRealTime(browserModule({ folder: root, ...testChrome(web), app: () => null }))],
  });
  const w = await x.p.atWork();
  const opened = await x.call(w, 'browser', { op: 'open', url: 'https://shop.example.com/' });
  assert.equal(opened.unsupported?.kind, 'needs_you', words(opened));
  assert.match(words(opened), /^unsupported \(needs_you\): Google Chrome is not on this Mac\. Install it/);
  assert.match(words(opened), /The nearest thing: /);
  // No part here keeps connections to sites.
  const signed = await x.call(w, 'sign_in', { op: 'sign_in', site: 'https://shop.example.com' });
  assert.equal(signed.unsupported?.kind, 'not_built', words(signed));
  assert.match(words(signed), /The nearest thing: It can open what the site shows to everybody\./);
  await w.end();

  // A name that is in no table would make of every refusal a "not built", and a wish of what the owner has at hand.
  const table =
    x.p
      .port('toolRegistry')
      .all()
      .find((o) => o.name === 'browser')?.notYet ?? {};
  const folder = join(import.meta.dirname, '../../src/browser');
  const named = globSync('**/*.ts', { cwd: folder }).flatMap((f) =>
    [...readFileSync(join(folder, f), 'utf8').matchAll(/\bnotYet: '(\w+)'/g)].map((m) => m[1] ?? ''),
  );
  assert.ok(named.length >= 5, `${named.length} rows are named`);
  assert.deepEqual(
    named.filter((n) => !Object.hasOwn(table, n)),
    [],
  );
});
