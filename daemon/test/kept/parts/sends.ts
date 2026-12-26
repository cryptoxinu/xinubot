import assert from 'node:assert/strict';
import { until } from '../../support/model-lab.ts';
import type { AddressFacts } from '../../../src/policy/types.ts';
import type { Part, World } from '../part.ts';
import { says, uses } from '../talk.ts';

/** The text whose sending never ends, so that the Mac can lose its power in the middle of it. */
export const CUT = 'cut off while it was sent';
const [SENT, WAITS] = ['sent before the update', 'waits for the owner'];
const ASKS = {
  [SENT]: 'Tell them the first news.',
  [CUT]: 'Tell them the second news.',
  [WAITS]: 'Tell them the third news.',
};

/** A page that a letter named. Its bot knows private things, so how many of these it opens is counted. */
const LETTER_FROM = 'https://mail.example.com';
export const NEWS_PAGE: AddressFacts = {
  ...{ url: 'https://news.example.com/?page=2', unchanged: true, siteGiven: true, ownerNamed: false },
  ...{ composedLength: 0, masked: false, learnedFrom: LETTER_FROM },
};

const stateOf = ({ d }: World, thread: string): unknown =>
  d.rows(
    'SELECT a.state FROM actions a JOIN runs r ON r.id = a.run_id WHERE r.thread_id = ? ORDER BY a.created_at DESC',
    thread,
  )[0]?.['state'];

/** What was sent, what waits for the owner, and what was on its way when the Mac went off. */
export const sends: Part = {
  ...{ name: 'sends', letter: 'e' },
  talk: Object.fromEntries(
    Object.entries(ASKS).map(([text, asks]) => [
      asks,
      [
        ...(text === WAITS ? [uses('post', { op: 'letter' }), uses('post', { op: 'look' })] : []),
        ...[uses('post', { op: 'send', text }), says('They know.')],
      ],
    ]),
  ),
  async put(w) {
    const [sent, waits, cut] = [await w.thread(), await w.thread(), await w.thread()];
    await w.ask(sent, ASKS[SENT] ?? '', 'needs_owner');
    await w.decide(sent, 'once');
    await w.ask(waits, ASKS[WAITS] ?? '', 'needs_owner');
    await w.ask(cut, ASKS[CUT] ?? '', 'needs_owner');
    void w.decide(cut, 'once').catch(() => undefined);
    await until('it is on its way', () => w.sent.includes(CUT));
    return { sent, waits, cut };
  },
  async tries(w, found) {
    const { sent, waits, cut } = found as Record<'sent' | 'waits' | 'cut', string>;
    const { d } = w;
    // Told, and not done again.
    await until('the owner is told of what was cut off', () => stateOf(w, cut) === 'unconfirmed');
    const { cards } = await d.phone.call('GET', '/inbox');
    assert.match(JSON.stringify(cards), new RegExp(cut), 'nobody is told of what was cut off');
    assert.equal(stateOf(w, sent), 'confirmed');
    assert.deepEqual(
      w.sent.filter((x) => x === SENT || x === CUT),
      [],
      'it was sent again',
    );
    // What waited waits still, and goes with the yes of the owner, once.
    assert.equal(stateOf(w, waits), 'proposed', 'what waited waits no more');
    assert.deepEqual(
      d.rows('SELECT how, learned_from FROM outward_text').map((r) => [r['how'], r['learned_from']]),
      [['learned', LETTER_FROM]],
      'how many links of a stranger it has opened is counted from the start again',
    );
    await w.decide(waits, 'once');
    assert.deepEqual(
      w.sent.filter((x) => x === WAITS),
      [WAITS],
    );
  },
  /** The owner says yes in the later build, so it is out, and the older data still has it as waiting. */
  async between(w, { waits }) {
    await w.decide(waits as string, 'once');
    assert.ok(w.sent.includes(WAITS));
    return {};
  },
  /** What waited has ended with the epoch and what was cut off is told. The set of a backup is older than all three. */
  async returns(w, found, way) {
    if (way === 'back') {
      const { sent, waits, cut } = found as Record<'sent' | 'waits' | 'cut', string>;
      assert.deepEqual(
        [sent, waits, cut].map((thread) => stateOf(w, thread)),
        ['confirmed', 'expired', 'unconfirmed'],
      );
      const { cards } = await w.d.phone.call('GET', '/inbox');
      assert.match(JSON.stringify(cards), new RegExp(cut), 'nobody is told of what was cut off');
    }
    const again = w.sent.filter((x) => [SENT, CUT, WAITS].includes(x));
    assert.deepEqual(again, [], 'it was sent again');
  },
};
