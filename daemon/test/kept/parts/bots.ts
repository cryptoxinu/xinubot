import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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

/** The owner makes this one only after the update. A starter makes one bot, for its name is taken then. */
const LEFT = 'research';
/** The owner puts this one away in the later build, before they go back. */
const AWAY = 'life-admin';
/** What they write by hand there into the file of one that they keep. */
const BY_HAND = 'Ada never names a price without its date.';

const OTHERS = starters().filter((s) => s !== FIRST);
const fromStarter = (s: string): JsonObject => ({ slug: s, spaces: ['personal'], starter: s });
const wants: Record<string, JsonObject> = {
  ...Object.fromEntries(OTHERS.filter((s) => s !== LEFT).map((s) => [s, fromStarter(s)])),
  [HAND]: { slug: HAND, spaces: ['personal'], name: 'Ada', soul: HANDS_SOUL },
};
const soulOf = async (w: World, slug: string): Promise<JsonObject> =>
  w.d.phone.call('GET', `/home/file?path=${encodeURIComponent(`bots/${slug}/SOUL.md`)}`);
async function make(w: World, slug: string): Promise<void> {
  const asked = await w.thread();
  await w.ask(asked, asksFor(slug), 'needs_owner');
  await w.decide(asked, 'once');
}
/** Which bots came from a starter, and of which release each was given what it has. */
const givenTo = (w: World): { bot: string; version: string }[] =>
  w.d
    .rows('SELECT DISTINCT bot, version FROM shipped_parts ORDER BY bot, version')
    .map((r) => ({ bot: String(r['bot']), version: String(r['version']) }));

/** All of them do as before, but for those that the owner has put away. */
async function triesAll(w: World, { talks, given: were }: JsonObject, away: string[]): Promise<void> {
  const { bots: list } = await w.d.phone.call('GET', '/bots');
  const state = new Map((list as { slug: string; state: string }[]).map((b) => [b.slug, b.state]));
  const given = w.d.rows('SELECT bot, given FROM shipped_parts WHERE part = ?', 'SOUL.md');
  for (const [slug, talk] of Object.entries(talks as Record<string, string>)) {
    const isAway = away.includes(slug);
    assert.equal(state.get(slug), isAway ? 'archived' : 'active', `the bot ${slug}`);
    if (isAway) continue;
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
  // What we gave is known for each bot from a starter of then, and for no other (R-567). There may be more starters now.
  // A later release gives them what is new, once it has been called good.
  const now = givenTo(w);
  const then = were as { bot: string; version: string }[];
  const isKnown = (g: (typeof now)[number]): boolean =>
    g.version === w.version || g.version === then.find((x) => x.bot === g.bot)?.version;
  assert.deepEqual([now.map((g) => g.bot), now.filter((g) => !isKnown(g))], [then.map((g) => g.bot), []]);
  await make(w, LEFT);
  assert.deepEqual(
    givenTo(w).filter((g) => g.bot === LEFT),
    [{ bot: LEFT, version: w.version }],
  );
  const { tasks } = await w.d.phone.call('GET', '/tasks');
  const task = (tasks as { toBot: string; state: string }[]).find((x) => x.toBot === HAND);
  assert.equal(task?.state, 'done', 'what one bot gave to another');
}

/** Bots from the starters and one by hand: each is there, knows who it is and answers in the old talk and in a new one. */
export const bots: Part = {
  ...{ name: 'bots', letter: 'b' },
  talk: {
    ...Object.fromEntries(
      Object.entries({ ...wants, [LEFT]: fromStarter(LEFT) }).map(([slug, args]) => [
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
    for (const slug of Object.keys(wants)) await make(w, slug);
    const given = givenTo(w);
    // It is kept for good, so a wrong number is refused before.
    assert.deepEqual(
      given,
      ['primary', ...OTHERS.filter((s) => s !== LEFT)].sort().map((bot) => ({ bot, version: w.version })),
    );
    assert.notEqual(starter(CHANGED).profile.soul, CHANGED_SOUL);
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
    return { talks, given };
  },
  tries: (w, found) => triesAll(w, found, []),
  async between(w) {
    const { d } = w;
    await d.phone.change('POST', `/bots/${AWAY}/archive`, { archived: true });
    const path = join(d.root, 'home', 'bots', HAND, 'SOUL.md');
    writeFileSync(path, `${readFileSync(path, 'utf8')}${BY_HAND}\n`);
    return { away: [AWAY] };
  },
  /** One that was put away does not work again by itself, and what was written by hand is asked about and not lost. */
  async returns(w, found) {
    const { between } = found;
    await triesAll(w, found, between === undefined ? [] : [AWAY]);
    if (between === undefined) return;
    const { proposals } = await w.d.phone.call('GET', '/proposals?state=open');
    const waits = (proposals as { target: string; diff: string }[]).filter(
      (p) => p.target === `bots/${HAND}/SOUL.md`,
    );
    assert.equal(waits.length, 1, 'what the owner wrote by hand is lost');
    assert.ok(waits[0]?.diff.includes(`+${BY_HAND}`));
  },
};
