import assert from 'node:assert/strict';
import { test } from 'node:test';
import { wholeDaemon } from '../../../daemon/test/support/whole-daemon.ts';
import { wiredBy } from '../../src/world/planted.ts';

/** Off in a checkout, and why: what they need is no dependency of ours. */
const OFF: Readonly<Record<string, RegExp>> = { 'claude-plan': /Claude Agent SDK is not installed/ };

test('modules.real: the list that ships starts with no stand-in, every extension ran, and nothing is off that need not be', async (t) => {
  const wanted: { module: string; port: string; ran: boolean }[] = [];
  const names: string[] = [];
  const d = await wholeDaemon(t, [], {
    swap: (m) => {
      names.push(m.name);
      return wiredBy(m, (h) => ({
        extend: (port, fn) => {
          const mine = { module: m.name, port, ran: false };
          wanted.push(mine);
          h.extend(port, (p) => {
            fn(p);
            mine.ran = true;
          });
        },
      }));
    },
  });
  const states = await d.host.settled(names);
  assert.ok(wanted.length > 0);
  assert.deepEqual(
    wanted.filter((w) => !w.ran),
    [],
    'an extension was dropped, because nobody provides its port',
  );
  const off = d.host.health().filter((h) => states[h.module] === 'off');
  assert.deepEqual(
    off.map((h) => h.module),
    Object.keys(OFF),
  );
  for (const h of off) assert.match(h.reason ?? '', OFF[h.module] ?? /^$/);
});
