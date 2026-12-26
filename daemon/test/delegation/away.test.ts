import assert from 'node:assert/strict';
import { test } from 'node:test';
import { delegationLab, handoff, slowly, spawn } from '../support/delegation-lab.ts';
import { soon } from '../support/engine-start.ts';
import { says } from '../support/loop-lab.ts';

const MINUTE = 60_000;

test('bot.put_away: what its ended runs have left at work ends with it, and nothing wakes it again', async (t) => {
  const x = await delegationLab(t, { bots: { research: ['work'], third: ['work'] } });
  x.plays('research', spawn('A', ['memory'], { bot: 'third' }), says('Started.'));
  x.plays('third/child', slowly(5 * MINUTE, says('Late.')));
  const thread = x.chat({ bot: 'research' });
  await x.talk(thread, 'Split it.');
  await soon(x, 'the part is at work', () => x.runs("link = 'spawn' AND state = 'running'").length === 1);
  const asked = x.requests('research').length;
  await x.route('POST /bots/{slug}/archive', { slug: 'research' }, { archived: true });
  await soon(x, 'it has ended', () => x.runs("link = 'spawn'")[0]?.state === 'cancelled', 20);
  await x.wait(10 * MINUTE);
  await x.quiet();
  assert.equal(x.runs("link = 'result'").length, 0);
  assert.equal(x.requests('research').length, asked);
});

test('bot.put_away: a task that it has given goes on, and its talk gets the state and no run', async (t) => {
  const x = await delegationLab(t, { bots: { research: ['work'], third: ['work'] } });
  x.plays('research', handoff('third', { title: 'It', body: 'Do it.' }), says('Given.'));
  x.plays('third/task', slowly(MINUTE, says('Done.')));
  const thread = x.chat({ bot: 'research' });
  await x.talk(thread, 'Give it to the third.');
  await x.route('POST /bots/{slug}/archive', { slug: 'research' }, { archived: true });
  await x.wait(2 * MINUTE);
  await x.quiet();
  assert.equal(x.tasks()[0]?.state, 'done');
  assert.equal(x.runs("link = 'report'").length, 0);
  assert.equal(x.messages(thread).at(-1)?.text, '"It", given to Third, is done.');
});
