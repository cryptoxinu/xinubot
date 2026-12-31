import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { VAULT_EXPIRY, endOf, runningOut } from '../../src/vault/expiry.ts';
import { gives, onlyIn, says, useLab } from '../support/vault-use-lab.ts';

/* L84, rule 27: a paper or a card past its date is told once, and nothing asks. All of them are made up. */

const DAY = 86_400_000;

test('expiry.reads: the ways in which people write a date, and none where nobody can be sure', () => {
  const day = (words: string): string | null => {
    const end = endOf(words);
    return end === null ? null : new Date(end - 1).toISOString().slice(0, 10);
  };
  for (const [words, last] of [
    ['03/27', '2027-03-31'],
    ['3 / 2027', '2027-03-31'],
    ['2031-02-28', '2031-02-28'],
    ['2031-02', '2031-02-28'],
    ['28.2.2031', '2031-02-28'],
    ['2/28/2031', '2031-02-28'],
    ['28/2/2031', '2031-02-28'],
    ['28 Feb 2031', '2031-02-28'],
    ['February 28, 2031', '2031-02-28'],
    ['Feb 2031', '2031-02-28'],
  ])
    assert.equal(day(words ?? ''), last, words);
  for (const words of ['', 'soon', '13/27', '2031-02-30', '4711', 'Moon 2031'])
    assert.equal(day(words), null, words);
});

test('expiry.line: one line before the day and one after it, on the morning card and on the card of a use', async (t) => {
  VAULT_EXPIRY.open = true;
  t.after(() => (VAULT_EXPIRY.open = false));
  const at = { item: '', n: 0 };
  const turns = [
    () => gives({ item: at.item, request: { url: 'https://api.example.com/v1/me', header: 'X-Number' } }),
    () => says('Then not.'),
  ];
  const x = await useLab(t, () => turns[at.n++]?.());
  const keep = async (title: string, number: string, expiry: string, kind = 'identity'): Promise<string> => {
    const item: JsonObject = {
      ...{ space: 'personal', kind, title },
      fields: [
        { name: 'number', value: number },
        { name: 'expiry', value: expiry },
      ],
    };
    const { chip } = await x.d.phone.change('POST', '/secrets/vault', { item });
    return (chip as { item: string }).item;
  };
  const now = x.d.host.clock.now();
  const iso = (days: number): string => new Date(now + days * DAY).toISOString().slice(0, 10);
  at.item = await keep('Passport', 'L898902C36', iso(-3));
  await keep('Identity card', 'EXAMPLE-2', iso(400));
  const hidden = await keep('Badge', 'EXAMPLE-3', iso(-3));
  onlyIn(x, hidden, await x.d.thread());

  const { card } = await x.d.host.port('brief').compose();
  assert.deepEqual(
    card.items
      .filter((i) => i.id.startsWith('vault/'))
      .map((i) => [i.title, i.summary, i.asksOwner, i.actions]),
    [['Passport', `It ran out: ${iso(-3)}.`, false, []]],
  );
  const later = (days: number): string[] =>
    x.d.store
      .readTx((r) => runningOut(r, 'personal', now + days * DAY, now + (days - 1) * DAY))
      .items.map((i) => `${i.title}: ${i.summary}`);
  assert.deepEqual(later(2), [], 'the next card says it no more');
  const told = Array.from({ length: 420 }, (_, day) => later(day + 2)).flat();
  assert.deepEqual(told, [
    `Identity card: It runs out: ${iso(400)}.`,
    `Identity card: It ran out: ${iso(400)}.`,
  ]);
  assert.deepEqual(x.d.rows("SELECT id FROM cards WHERE kind <> 'digest'"), [], 'nothing asks');

  const run = (await x.d.phone.send(await x.d.thread(), 'Send my passport number there.'))['runId'] as string;
  assert.equal(await x.d.settled(run), 'needs_owner', x.d.lines.slice(-6).join(''));
  assert.match(x.card().summary, new RegExp(`It ran out: ${iso(-3)}\\.`));
});
