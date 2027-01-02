import assert from 'node:assert/strict';
import type { JsonObject } from '@xinu/proto';
import { mandateApp } from '../../support/mandate-app.ts';
import type { Part } from '../part.ts';
import { says, uses } from '../talk.ts';

/** Whom the owner has allowed the tool of the test to write to. */
export const SITE = 'https://board.example.com';
const setting = (operation: string, value: string, bot = '*'): JsonObject => ({
  ...{ kind: 'thing_setting', key: `${bot}/*/post.${operation}`, value },
});
const PURPOSE = 'Keeps our board in order.';
const SAYS = {
  excepted: 'Put the shopping on the board.',
  granted: 'Pin the shopping on our own board.',
  ask: 'Send the news to everybody.',
  never: 'Shout the news to everybody.',
};

/** "Always" for one place, "Ask me" and "Never", a sheet for one piece of work, and a bot that is an exception from a rule for all. */
export const rules: Part = {
  ...{ name: 'rules', letter: 'd' },
  talk: {
    [SAYS.excepted]: [uses('post', { op: 'note', text: 'excepted: bread' }), says('Done.')],
    [SAYS.granted]: [uses('post', { op: 'pin', text: 'granted: milk' }), says('Done.')],
    [SAYS.ask]: [uses('post', { op: 'send', text: 'ask me: news' }), says('Done.')],
    [SAYS.never]: [uses('post', { op: 'shout', text: 'never: news' }), says('I may not.')],
  },
  async put(w) {
    // No bot may, but for one: only a signature that still counts makes such an exception.
    await w.sign(setting('note', 'block'));
    await w.sign(setting('note', 'allow', 'primary'));
    await w.sign(setting('send', 'always_ask'));
    await w.sign(setting('shout', 'block'));
    // A permission for one place is a term of the sheet "from now on".
    const app = mandateApp(w.d, w.d.phone);
    const pin = { tool: 'post', operation: 'pin', subject: { kind: 'site', origin: SITE } };
    await app.confirm(app.sign(await app.stage({ everyday: true, add: [pin] })));
    const balance = { modelDayMicro: 1_000_000, modelMonthMicro: 5_000_000 };
    await app.confirm(app.sign(await app.stage({ purpose: PURPOSE, balance, add: [pin] })));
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
    const excepted = await w.thread();
    await w.ask(excepted, SAYS.excepted, 'needs_owner');
    await w.decide(excepted, 'once');
    await w.ask(await w.thread(), SAYS.granted);
    assert.deepEqual(
      news(),
      ['ask me: news', 'excepted: bread', 'granted: milk'],
      'what may be done was not',
    );
    const { mandates } = await mandateApp(d, d.phone).all();
    assert.deepEqual(
      mandates
        // The sheets of this part. The part of the forms signs one for the space of the work.
        .filter((m) => m.space === 'personal')
        .map((m) => JSON.stringify([m.everyday, m.state, m.terms.length]))
        .sort(),
      ['[false,"in_force",1]', '[true,"in_force",1]'],
      'a sheet that the owner signed does not count any more',
    );
    const { items } = await d.phone.call('GET', '/policy');
    const idle = (items as { key: string; counts: boolean }[]).filter((i) => !i.counts).map((i) => i.key);
    assert.deepEqual(idle, [], 'a signature does not count any more');
  },
  /** What the owner has forbidden stays forbidden, and what they had allowed ends until they sign it again (R-542, 8). */
  async returns(w) {
    const { d, sent } = w;
    const before = sent.length;
    const news = (): string[] => sent.slice(before);
    for (const said of [SAYS.never, SAYS.excepted]) await w.ask(await w.thread(), said);
    assert.deepEqual(news(), [], 'a "Never" was done');
    for (const said of [SAYS.ask, SAYS.granted]) {
      const asked = await w.thread();
      await w.ask(asked, said, 'needs_owner');
      await w.decide(asked, 'once');
    }
    assert.deepEqual(news(), ['ask me: news', 'granted: milk'], 'what the owner says yes to is not done');
    const { items } = await d.phone.call('GET', '/policy');
    const idle = (items as { key: string; counts: boolean }[]).filter((i) => !i.counts).map((i) => i.key);
    assert.ok(idle.includes('primary/*/post.note'), 'nobody says that an exception has ended');
  },
};
