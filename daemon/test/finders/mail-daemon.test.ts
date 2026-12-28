import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FindCard, FindStateAnswer, FindsAnswer, Today } from '@xinu/proto';
import { mailDaemon } from '../support/mail-daemon.ts';
import { until } from '../support/model-lab.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const sam = { id: 'sam', email: 'sam@home.example' };
const PASSED: [string, string][] = [
  [
    'Authentication-Results',
    'mx.google.com; dkim=pass header.i=@power.example; spf=pass; dmarc=pass header.from=power.example',
  ],
];
const inWords = (at: number): string =>
  new Date(at).toLocaleString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

test('finders.daemon: a bill that lay in the mailbox and one that comes are found, told, reminded of and closed', async (t) => {
  const x = await mailDaemon(t, []);
  const { d } = x;
  assert.equal(await d.host.need('finders'), 'ready', d.lines.slice(-8).join(''));
  const now = (): number => d.host.clock.now();
  const power = { from: 'Northern Power <billing@power.example>', headers: PASSED };
  const box = x.mails.box(sam);
  const bill = (n: number, due: number) => ({
    ...{ ...power, subject: 'Your bill', at: now() - 2 * MINUTE },
    text: `Your bill is ready.\nInvoice no. INV-${n}\nAmount due: €${n}.00\nPlease pay by ${inWords(due)}.`,
  });
  box.put({ ...power, subject: 'Welcome', text: 'Welcome to your new contract.', at: now() - 60 * DAY });
  box.put({ ...bill(410, now() + 10 * DAY), at: now() - 2 * DAY });
  box.put({ subject: 'Lunch', text: 'It was nice. See you.', at: now() - 3 * DAY });
  // Nothing here reads these, and what comes after them is found all the same.
  box.put({ ...power, subject: '账单', text: '请支付 €70.00。INV-70 你能来吗？', at: now() - 3 * DAY });
  box.put({ ...power, subject: 'فاتورة', text: 'هل يمكنك الدفع؟ ✅ \u202e INV-71', at: now() - 3 * DAY });

  await x.connect('google', sam);
  const looked = (): { first?: unknown; at: number } | null => {
    const row = d.rows("SELECT position FROM cursors WHERE stream = 'finders'")[0];
    return row === undefined
      ? null
      : (JSON.parse(String(row['position'])) as { first?: unknown; at: number });
  };
  const look = async (): Promise<void> => {
    const before = looked()?.at ?? 0;
    await d.waited(16 * MINUTE);
    await until('it has looked', () => (looked()?.at ?? 0) > before && looked()?.first === undefined).catch(
      (e: unknown) => {
        throw new Error(
          d.lines
            .filter((l) => l.includes('finders'))
            .slice(-5)
            .join('') || String(e),
        );
      },
    );
  };
  await look();
  // The first look says what it found in one card, and not one by one.
  const cards = (kind: string) =>
    d.rows('SELECT body, state FROM cards WHERE kind = ? ORDER BY created_at, id', kind).map((c) => ({
      state: c['state'],
      body: JSON.parse(String(c['body'])) as FindCard & { items: { title: string }[] },
    }));
  assert.equal(cards('find').length, 0);
  assert.deepEqual(
    cards('digest').map((c) => c.body.items.map((i) => i.title.replace(/ by .*/, ''))),
    [['1 bill', 'Pay €410.00 to Northern Power']],
  );
  const today = async (): Promise<string[]> => {
    const day = (await d.phone.call('GET', '/today')) as unknown as Today;
    return day.parts.flatMap((p) =>
      p.name === 'due' ? p.rows.map((r) => r.title.replace(/ by .*/, '')) : [],
    );
  };
  assert.deepEqual(await today(), ['Pay €410.00 to Northern Power']);

  // One that comes now is a card of its own.
  box.put(bill(520, now() + 5 * DAY));
  await look();
  await until('it is told', () => cards('find').length === 1);
  const { body } = cards('find')[0] ?? assert.fail('there is no card');
  assert.match(body.title, /^Pay €520\.00 to Northern Power by /);
  const talk = d.rows(
    "SELECT title FROM threads WHERE id = (SELECT thread_id FROM cards WHERE kind = 'find')",
  );
  assert.deepEqual(
    talk.map((r) => r['title']),
    ['What I noticed'],
  );

  const answer = (await d.phone.change('POST', `/finds/${body.findId}/state`, {
    ...{ state: 'yes', act: 'remind' },
  })) as unknown as FindStateAnswer;
  assert.equal(answer.find.state, 'yes');
  assert.equal(answer.find.prepared[0]?.kind, 'reminder');
  assert.equal(d.rows("SELECT 1 FROM automations WHERE enabled = 1 AND substr(slug, 1, 2) = 'r-'").length, 1);

  box.put({
    ...power,
    subject: 'Payment received',
    text: 'Thank you for your payment of €520.00 for invoice INV-520.',
    at: now(),
  });
  await look();
  const { finds } = (await d.phone.call('GET', '/finds?state=all')) as unknown as FindsAnswer;
  assert.deepEqual(finds.map((f) => [f.title.replace(/ to .*/, ''), f.state]).sort(), [
    ['Pay €410.00', 'told'],
    ['Pay €520.00', 'closed'],
  ]);
  assert.equal(d.rows("SELECT 1 FROM automations WHERE enabled = 1 AND substr(slug, 1, 2) = 'r-'").length, 0);
  assert.equal(d.script.seen.length, 0, 'no model had a word in it');
});
