import assert from 'node:assert/strict';
import { test } from 'node:test';
import { wholeDaemon } from '../../../daemon/test/support/whole-daemon.ts';
import { ROOT } from '../../../tools/src/lib.ts';
import { forgotten } from '../../src/suites.ts';
import { wiredBy } from '../../src/world/planted.ts';

/**
 * Off in a checkout, and why: what they need is no dependency of ours. Nothing ships off: the `claude-plan`
 * lane no longer goes off when its runtime is absent (that was the eager-import contract). It installs its
 * pinned runtime on the owner's go-ahead and, until then, stays up with a null transport so the `runtime`
 * lane maker refuses and the planner keeps those bots on their native model (R-147, L39).
 */
const OFF: Readonly<Record<string, RegExp>> = {};

/** An extension of a port that a later lane provides, and the lane. Its row goes when the port is there. */
const WAITS: Readonly<Record<string, string>> = {};
/** A journey whose tools are there and whose lane still works on it. Its row goes when the journey is whole. */
const OWED: Readonly<Record<string, string>> = {
  S12: 'L46b: its tool is there since the switch of the forms is on, and the journey has no test yet',
};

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
    wanted.filter((w) => !w.ran).map((w) => `${w.module}.${w.port}`),
    Object.keys(WAITS),
    'an extension was dropped, because nobody provides its port, or one of WAITS runs by now',
  );
  const off = d.host.health().filter((h) => states[h.module] === 'off');
  assert.deepEqual(
    off.map((h) => h.module),
    Object.keys(OFF),
  );
  for (const h of off) assert.match(h.reason ?? '', OFF[h.module] ?? /^$/);

  const all = d.host.port('toolRegistry').all();
  // What a card calls it that says how a look-up ended (L03, rule 15).
  assert.deepEqual(
    Object.fromEntries(all.flatMap((x) => (x.lookup === undefined ? [] : [[x.name, x.about]]))),
    {
      ...{ bot_admin: 'your bots', buy: 'your order at the shop', calendar: 'your calendar' },
      doc: 'a document of yours',
      ...{ document: 'your files', errand: 'a form on the web' },
      ...{ file_job: 'your files', files_write: 'your files', house: 'the description of your home' },
      own_mac: "the bot's own Mac",
      ...{ mail: 'your mail', schedule: 'your reminders and planned work', sheet: 'a table of yours' },
      ...{ slack: 'your Slack', system: 'the systems that your bots have built', task: 'your tasks' },
      x: 'your posts on X',
    },
  );
  const tools = all.flatMap((x) => [
    x.name,
    ...Object.entries(x.operations).flatMap(([op, how]) => ('notYet' in how ? [] : [`${x.name}.${op}`])),
  ]);
  assert.ok(tools.includes('files.read'));
  assert.deepEqual(
    forgotten(new Set(tools), ROOT),
    Object.keys(OWED),
    'its tools are there and its lane left the journey undone, or one of OWED is whole by now',
  );
});
