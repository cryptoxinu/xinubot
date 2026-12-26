import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ModelRequest } from '../../../daemon/src/models/types.ts';
import { messageTokens, systemTokens, textTokens } from '../../../daemon/src/prompt/estimate.ts';
import { voicesStart } from '../../../daemon/test/support/voices-start.ts';
import prices from '../../prices/normal-day.json' with { type: 'json' };

const DRAFTS = 15;
const REVISED = 6;
/** The share of the drafts in a day of 3.25 dollars (06-verification.md, 4.13). */
const MOST = 0.6;
const mira = { handle: 'mira@holt.example', kind: 'to' };

const word = (n: number): string => {
  const of = (k: number, letters: string): string => letters[k % letters.length] ?? '';
  return `${of(n, 'bdfgklmnprst')}${of(n >> 2, 'aeiou')}${of(n >> 4, 'lmnrs')}${of(n >> 6, 'dgkt')}${of(n >> 1, 'aeo')}`;
};
/** An invented letter. Two of them have little in common. */
const letter = (n: number, words: number): string =>
  Array.from({ length: Math.ceil(words / 12) }, (_, i) => {
    const w = (k: number): string => word(n * 997 + i * 31 + k * 7);
    return `We ${w(1)} the ${w(2)} and ${w(3)} it to ${w(4)} ${w(5)} ${w(6)}.`;
  }).join(' ');

test('cost.drafts: the drafts of the scripted day cost at most their share, with a voice that is full', async (t) => {
  const x = await voicesStart(t);
  x.person({ name: 'Mira Holt', handles: [mira.handle], audience: 'customer' });
  const front =
    '---\nchannel: mail\naudience: customer\nsource: owner_written\ndate: 2026-10-01\nlanguage: en\n---\n';
  x.put(
    Object.fromEntries([
      ...Array.from({ length: 8 }, (_, i) => [
        `owner/voices/work-partner/exemplars/mail-reply/e${i}.md`,
        `${front}${letter(i + 2, 40 + i * 25)}\n`,
      ]),
      ['owner/voices/work-partner/corrections.md', '- Say the day and not the date\n'.repeat(12)],
    ]) as Record<string, string>,
  );
  x.channel.own.set(mira.handle, [letter(20, 150), letter(21, 150)]);
  const good =
    'The six people of the crew can start, and the gate stays open for them. Look at the pumps first. '.repeat(
      4,
    );
  for (let i = 0; i < DRAFTS; i++) {
    const messages = [{ id: 'm1', from: mira.handle, at: 1, text: letter(30 + i, 1_500) }];
    const thread = x.channel.thread('mail', 'work', {
      conversation: `c${i}`,
      subject: 'the yard',
      people: [],
      messages,
    });
    x.writes(i < REVISED ? `${good} I hope this email finds you well.` : good, good);
    const points = ['the crew has six people', 'the gate stays open'];
    const d = await x.draft({
      channel: 'mail',
      brief: 'say that the crew can start',
      points,
      thread,
      recipients: [mira],
    });
    if (d.lint.firstPass === i < REVISED || !d.lint.passed)
      t.diagnostic(`${i}: ${JSON.stringify(d.lint.failures)}`);
    // What the owner changes goes along with the drafts after it.
    if (i < 3)
      await x.tap(d, { action: 'edit', rev: 1, text: `${x.card(d).body.text}\nCall me when you are there.` });
  }

  const { input, cacheWrite, cachedRead, output } = prices.classes.strong;
  const isRevision = (r: ModelRequest): boolean =>
    /^DRAFT /m.test(JSON.stringify(r.messages).replaceAll('\\n', '\n'));
  let [dollars, revised] = [0, 0];
  for (const r of x.writing) {
    const again = isRevision(r);
    revised += Number(again);
    // The voice is written to the cache by each first request and read by each revision.
    dollars += systemTokens(r.system) * (again ? cachedRead : cacheWrite);
    dollars += (messageTokens(r.messages) + textTokens(JSON.stringify(r.output))) * input;
    dollars += 300 * output;
  }
  dollars /= 1_000_000;
  const [first] = x.writing;
  const size = first === undefined ? 0 : systemTokens(first.system);
  t.diagnostic(`${x.writing.length} requests, a voice of ${size} tokens, ${dollars.toFixed(3)} dollars`);
  assert.equal(revised, REVISED);
  assert.ok(size > 1_200, `a voice of ${size} tokens is not full`);
  assert.ok(dollars <= MOST, `${dollars.toFixed(3)} dollars`);
});
