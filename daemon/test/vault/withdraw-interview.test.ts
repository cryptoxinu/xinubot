import assert from 'node:assert/strict';
import { test } from 'node:test';
import { finds } from '../support/spellings.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import { calls, everywhere, items, says } from './catch-lab.ts';

/* R-545 for a bot that is being worked out: what a model made of the owner's words loses a value that is noticed late. */

const VALUE = 'Heron#Lamp';

test('the interview on a new bot loses the value, and keeps the rest of what was made of the wish (R-545)', async (t) => {
  const wish = `I want a bot for the club that knows me as ${VALUE}`;
  const d = await wholeDaemon(t, [
    calls('tool_call', {
      ...{ op: 'call', name: 'bot_admin', operation: 'design' },
      args: {
        wish,
        fields: {
          outcome: { said: { value: `Greets ${VALUE} there`, words: 'for the club' } },
          tools: { default: `the list with ${VALUE}` },
        },
      },
    }),
    says('What else?'),
    says('Kept.'),
  ]);
  const thread = await d.thread();
  assert.equal(await d.ask(thread, wish), 'succeeded', d.lines.slice(-5).join(''));
  const kept = (): string =>
    JSON.stringify(d.rows("SELECT value FROM meta WHERE key GLOB 'bot_interview:*'"));
  assert.match(kept(), /Greets Heron#Lamp there/);
  await d.ask(thread, `my netflix password is ${VALUE}`);
  assert.equal(items(d).length, 1, d.lines.slice(-5).join(''));
  assert.deepEqual(finds(VALUE, await everywhere(d)), []);
  assert.match(kept(), /Greets \[vault: [^\]]+\] there/);
  assert.match(kept(), /the list with \[vault: [^\]]+\]/, 'a guess of the model too');
});
