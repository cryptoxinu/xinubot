import assert from 'node:assert/strict';
import type { JsonObject } from '@xinu/proto';
import { starter, starters } from '../../../src/bots/starters.ts';
import type { Part, World } from '../part.ts';
import { finds, says, uses } from '../talk.ts';

const HAND = 'ada';
const HANDS_SOUL = 'Ada compares offers and names the best one.\n';
/** The first bot comes from this one, so nobody makes another of it. */
const FIRST = 'chief-of-staff';
/** The owner has changed what this one was given, so an update must not give it back. */
const CHANGED = 'travel';
const CHANGED_SOUL = 'Trains before planes, always.\n';
const asksFor = (slug: string): string => `Make me the bot ${slug}, please.`;
const HELLO = 'Are you there?';
const GIVES = 'Have Ada compare the three offers.';

const OTHERS = starters().filter((s) => s !== FIRST);
const wants: Record<string, JsonObject> = {
  ...Object.fromEntries(OTHERS.map((s) => [s, { slug: s, spaces: ['personal'], starter: s }])),
  [HAND]: { slug: HAND, spaces: ['personal'], name: 'Ada', soul: HANDS_SOUL },
};
const soulOf = async (w: World, slug: string): Promise<JsonObject> =>
  w.d.phone.call('GET', `/home/file?path=${encodeURIComponent(`bots/${slug}/SOUL.md`)}`);

/** Bots from all starters and one by hand: each is there, knows who it is and answers in the old talk and in a new one. */
export const bots: Part = {
  ...{ name: 'bots', letter: 'b' },
  talk: {
    ...Object.fromEntries(
      Object.entries(wants).map(([slug, args]) => [
        asksFor(slug),
        [finds('bot_admin', 'create', { ...args, reason: 'You asked for it' }), says('It is there.')],
      ]),
    ),
    [HELLO]: [says('I am here.')],
    [GIVES]: [
      uses('task', { op: 'handoff', bot: HAND, body: 'Compare the three offers.' }),
      says('Ada has them.'),
    ],
    'Compare the three offers.': [says('The second one is the best.')],
  },
  async put(w) {
    const { d } = w;
    for (const slug of Object.keys(wants)) {
      const asked = await w.thread();
      await w.ask(asked, asksFor(slug), 'needs_owner');
      await w.decide(asked, 'once');
    }
    const { commit = '' } = await soulOf(w, CHANGED);
    await d.phone.change('POST', `/bots/${CHANGED}/files`, {
      ...{ path: 'SOUL.md', text: CHANGED_SOUL, baseCommit: commit },
    });
    const talks: Record<string, string> = {};
    for (const slug of ['primary', ...Object.keys(wants)]) {
      talks[slug] = await w.thread(slug);
      await w.ask(talks[slug], HELLO);
    }
    await w.ask(await w.thread(), GIVES);
    return { talks };
  },
  async tries(w, { talks }) {
    const { bots: list } = await w.d.phone.call('GET', '/bots');
    const state = new Map((list as { slug: string; state: string }[]).map((b) => [b.slug, b.state]));
    const given = w.d.rows('SELECT bot, given FROM shipped_parts WHERE part = ?', 'SOUL.md');
    for (const [slug, talk] of Object.entries(talks as Record<string, string>)) {
      assert.equal(state.get(slug), 'active', `the bot ${slug} is gone`);
      const its = String(given.find((g) => g['bot'] === slug)?.['given']);
      const soul = { [HAND]: HANDS_SOUL, [CHANGED]: CHANGED_SOUL }[slug] ?? its;
      assert.equal((await soulOf(w, slug))['text'], soul, `the bot ${slug} is another one`);
      const [line = ''] = soul.split('\n').filter((l) => l.length > 20);
      for (const thread of [talk, await w.thread(slug)]) {
        await w.ask(thread, HELLO);
        assert.ok(
          w.shown().includes(line.replaceAll('"', '\\"').replaceAll('\\', '')),
          `${slug} forgot who it is`,
        );
      }
    }
    // What we gave is known for each bot from a starter, and for no other (R-567).
    assert.deepEqual(given.map((g) => g['bot']).sort(), ['primary', ...OTHERS].sort());
    assert.notEqual(starter(CHANGED).profile.soul, CHANGED_SOUL);
    const { tasks } = await w.d.phone.call('GET', '/tasks');
    const task = (tasks as { toBot: string; state: string }[]).find((x) => x.toBot === HAND);
    assert.equal(task?.state, 'done', 'what one bot gave to another');
  },
};
