import assert from 'node:assert/strict';
import { test } from 'node:test';
import { noChrome } from '../support/chrome-lab.ts';
import { errandDay, says } from './support/day.ts';
import { SITE } from './support/forms.ts';

test(
  'account.chrome: a real page takes the new password in both of its fields, and the account is made by one press',
  { skip: noChrome },
  async (t) => {
    const d = await errandDay(t, (bot) => [
      bot.open(`${SITE}/join`),
      bot.ask(),
      bot.fill(),
      bot.press('submit', 'Create account'),
      says('You have the account.'),
    ]);
    await d.ask(await d.thread(), 'Sign me up there');
    assert.deepEqual(
      d.card().gaps.map((g) => g.label),
      ['Email'],
      d.story(),
    );
    await d.fills({ Email: { text: 'robin@example.net' } }, true);
    const run = d.run();
    await d.signs();
    assert.equal(await d.ends(run), 'succeeded', d.story());
    const sent = d.web.asked
      .filter((a) => a.path === '/join/sent' && a.method === 'POST')
      .map((a) => new URLSearchParams(a.body));
    assert.equal(sent.length, 1);
    const [word = '', again] = [sent[0]?.get('word') ?? '', sent[0]?.get('again')];
    assert.equal(sent[0]?.get('mail'), 'robin@example.net');
    assert.match(word, /^[\w-]{16}$/, 'as long as the page takes it');
    assert.equal(word, again);
    assert.equal(d.errand()['state'], 'accepted', d.story());
    assert.equal(d.rows("SELECT 1 FROM vault_items WHERE kind = 'login'").length, 1);
    assert.equal(d.rows("SELECT 1 FROM cards WHERE kind = 'approval'").length, 0);
    assert.ok(!d.lines.join('').includes(word) && !JSON.stringify(d.server.calls()).includes(word));
  },
);
