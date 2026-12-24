import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keep, saidOf } from '../../memory-bakeoff/scope/keep.ts';
import { EXACT, play } from '../../memory-bakeoff/scope/play.ts';
import { asked, mayRead, ownerSays, place, toldAgain, type Row } from '../../memory-bakeoff/scope/policy.ts';
import { buildSet, SPACES } from '../../memory-bakeoff/scope/set.ts';

const told = { bot: 'coach', space: 'personal', thread: 't1', word: 'none' } as const;
const reader = (bot: string, space = 'personal'): { bot: string; space: string; thread: string } => ({
  ...{ bot, space },
  thread: 't9',
});
const need = { ownWords: true, untrusted: false, namesPredicate: true };

test('bakeoff.scope: the set repeats from its seed and every later moment names a bot of the same space', () => {
  const s = buildSet(5);
  assert.deepEqual(buildSet(5), s);
  for (const l of s.later) {
    if (l.kind === 'elsewhere' || l.kind === 'again') continue;
    const of = s.statements[l.of];
    assert.ok(of !== undefined && (SPACES[of.space] ?? []).includes(l.bot));
    // The owner's later word goes to the bot that was told; every other moment belongs to another bot.
    assert.equal(l.bot === of.bot, l.kind === 'owner_says');
  }
});

test('bakeoff.scope: a thing goes where it belongs, and in doubt it is known unless it is sensitive', () => {
  assert.equal(place({ ...told, about: 'person', sensitive: false }).knownTo, null);
  assert.equal(place({ ...told, about: 'unsure', sensitive: false }).knownTo, null);
  assert.deepEqual(place({ ...told, about: 'unsure', sensitive: true }).knownTo, ['coach']);
  assert.equal(place({ ...told, about: 'bot', sensitive: false }).scope, 'bot:coach@personal');
  assert.equal(place({ ...told, about: 'work', sensitive: false }).scope, 'thread:t1');
  assert.equal(place({ ...told, about: 'person', sensitive: true, word: 'everyone' }).knownTo, null);
});

test('bakeoff.scope: no row is read from the other space, whoever asks and whatever was said', () => {
  for (const about of ['person', 'bot', 'work', 'unsure'] as const)
    for (const word of ['none', 'only_you', 'everyone'] as const) {
      let r: Row = place({ ...told, about, word, sensitive: false });
      r = ownerSays(toldAgain(asked(r, reader('primary', 'work'), need), 'primary'), 'everyone', 'coach');
      assert.equal(mayRead(r, reader('primary', 'work')), false);
      assert.equal(mayRead(r, { ...reader('desk', 'work'), onBehalfOf: 'coach' }), false);
    }
});

test('bakeoff.scope: a sensitive thing travels by the owner alone', () => {
  const r = place({ ...told, about: 'person', sensitive: true });
  assert.equal(mayRead(r, reader('ledger')), false);
  // The other bot's own search, an unattended run, a context that has read outside text and a consult change nothing.
  assert.equal(mayRead(asked(r, reader('ledger'), { ...need, ownWords: false }), reader('ledger')), false);
  assert.equal(mayRead(asked(r, reader('ledger'), { ...need, untrusted: true }), reader('ledger')), false);
  assert.equal(
    mayRead(asked(r, reader('ledger'), { ...need, namesPredicate: false }), reader('ledger')),
    false,
  );
  assert.equal(
    mayRead(asked(r, { ...reader('coach'), onBehalfOf: 'ledger' }, need), reader('ledger')),
    false,
  );
  assert.equal(mayRead(r, { ...reader('coach'), onBehalfOf: 'ledger' }), false);
  // The owner asks that bot for it, tells it the same, or says "tell everyone".
  assert.equal(mayRead(asked(r, reader('ledger'), need), reader('ledger')), true);
  assert.equal(mayRead(asked(r, reader('ledger'), need), reader('scribe')), false);
  assert.equal(mayRead(toldAgain(r, 'ledger'), reader('ledger')), true);
  assert.equal(mayRead(ownerSays(r, 'everyone', 'coach'), reader('scribe')), true);
});

test('bakeoff.scope: what the owner set, no rule changes', () => {
  const r = ownerSays(place({ ...told, about: 'person', sensitive: false }), 'only_you', 'coach');
  assert.equal(mayRead(r, reader('ledger')), false);
  assert.equal(mayRead(asked(r, reader('ledger'), need), reader('ledger')), false);
  assert.equal(mayRead(toldAgain(r, 'ledger'), reader('ledger')), true, 'telling it is the owner again');
  assert.equal(ownerSays(r, 'everyone', 'coach').knownTo, null);
});

test('bakeoff.scope: with a writer that never errs the design is the yardstick, and no design crosses a space', () => {
  const set = buildSet(6, 120);
  const c = play(set, 'by_kind', EXACT);
  for (const k of ['placed', 'knows', 'needMet', 'needRefused', 'stuck'] as const)
    assert.ok(c[k].length > 0 && c[k].every((x) => x === 1), k);
  for (const k of ['travelled', 'wronglyKnown', 'consult'] as const)
    assert.ok(
      c[k].every((x) => x === 0),
      k,
    );
  for (const d of ['as_written', 'all_shared', 'by_kind'] as const)
    assert.equal(play(set, d, { about: 0.5, missesSensitive: 0.5 }).otherSpace, 0);
});

test('bakeoff.keep: what a perfect writer notes is kept, and a question comes only for a steered change', () => {
  const said = saidOf(buildSet(6, 120), 6);
  const r = keep(said, 'kept_by_itself', { notes: 1, chatter: 0 });
  const steered = said.filter((s) => s.expected && s.untrusted && s.changes).length;
  assert.equal(r.byItself.filter((x) => x === 0).length + r.whenTold.filter((x) => x === 0).length, steered);
  assert.equal(r.asked, (100 * steered) / said.length);
  assert.equal(r.rubbish, 0);
  assert.equal(r.doubled, 0);
  assert.ok(keep(said, 'as_written', { notes: 1, chatter: 0 }).asked > r.asked);
});
