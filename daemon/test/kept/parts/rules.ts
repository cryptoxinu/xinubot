import assert from 'node:assert/strict';
import type { JsonObject } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import type { Part } from '../part.ts';
import { says, uses } from '../talk.ts';

/** Whom the owner has allowed the tool of the test to write to. */
export const SITE = 'https://board.example.com';
const setting = (operation: string, value: string): JsonObject => ({
  ...{ kind: 'thing_setting', key: `*/*/post.${operation}`, value },
});
const SAYS = {
  always: 'Put the shopping on the board.',
  granted: 'Pin the shopping on our own board.',
  ask: 'Send the news to everybody.',
  never: 'Shout the news to everybody.',
  refused: 'Send the diary to everybody.',
};

/** "Always", "Ask me" and "Never", by a setting, by a permission for one place, and by the answer on a card. */
export const rules: Part = {
  ...{ name: 'rules', letter: 'd' },
  talk: {
    [SAYS.always]: [uses('post', { op: 'note', text: 'always: bread' }), says('Done.')],
    [SAYS.granted]: [uses('post', { op: 'pin', text: 'granted: milk' }), says('Done.')],
    [SAYS.ask]: [uses('post', { op: 'send', text: 'ask me: news' }), says('Done.')],
    [SAYS.never]: [uses('post', { op: 'shout', text: 'never: news' }), says('I may not.')],
    [SAYS.refused]: [uses('post', { op: 'send', text: 'never: diary' }), says('I may not.')],
  },
  async put(w) {
    const { phone } = w.d;
    await w.sign(setting('note', 'allow'));
    await w.sign(setting('send', 'always_ask'));
    await w.sign(setting('shout', 'block'));
    // A permission for one place is signed as itself, with the number that the daemon gave it.
    const what = { tool: 'post', operation: 'pin', subject: { kind: 'site', origin: SITE } };
    const { pendingId } = await phone.change('POST', '/policy/pending', {
      items: [{ kind: 'grant', ...what, bot: 'primary', space: 'personal' }],
    });
    const [row] = w.d.rows(
      "SELECT json_extract(source, '$.body') AS body FROM proposals WHERE id = ?",
      pendingId as string,
    );
    const minted = JSON.parse(String(row?.['body'])) as JsonObject;
    const key = phone.approve ?? assert.fail('this phone cannot approve');
    const signs = { deviceId: phone.id, nonce: phone.nonce(), issuedAt: w.d.host.clock.now() };
    const body = canonicalJson({ ...minted, ...signs });
    const grant = { kind: 'grant', body, keyId: key.keyId, signature: key.sign(body) };
    await phone.change('POST', '/policy/confirm', { grants: [grant] });
    return {};
  },
  async tries(w) {
    const { d, sent } = w;
    const before = sent.length;
    const news = (): string[] => sent.slice(before);
    await w.ask(await w.thread(), SAYS.never);
    assert.deepEqual(news(), [], '"Never" was done');
    const asked = await w.thread();
    await w.ask(asked, SAYS.ask, 'needs_owner');
    assert.deepEqual(news(), [], '"Ask me" was done without asking');
    await w.decide(asked, 'once');
    await w.ask(await w.thread(), SAYS.always);
    await w.ask(await w.thread(), SAYS.granted);
    assert.deepEqual(news(), ['ask me: news', 'always: bread', 'granted: milk'], 'what may be done was not');
    const { items } = await d.phone.call('GET', '/policy');
    const idle = (items as { key: string; counts: boolean }[]).filter((i) => !i.counts).map((i) => i.key);
    assert.deepEqual(idle, [], 'a signature does not count any more');
  },
};
