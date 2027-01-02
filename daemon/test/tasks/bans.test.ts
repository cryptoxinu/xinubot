import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RuleCheck, TaskSource } from '../../src/tasks/schema/types.ts';
import { checkFor } from '../../src/tasks/teach/checks.ts';
import { ruleAt } from '../../src/tasks/teach/proposal.ts';
import { typed } from './words.ts';

// A ban forbids for good only where code reads that it means everything. Every other ban asks.

const KESTREL = 'https://kestrel.example';
const PLACES: TaskSource[] = [
  { id: 'kestrel', label: 'Kestrel', origin: KESTREL, route: 'browser' },
  { id: 'wayline', label: 'Wayline', origin: 'https://wayline.example', route: 'browser' },
];
const shown = (c: RuleCheck | undefined): string =>
  c === undefined
    ? 'words'
    : 'act' in c
      ? `${c.kind} ${c.act.join(' ')}`
      : 'origin' in c
        ? `${c.kind} ${new URL(c.origin).host}`
        : c.kind;

/** What holds for each sentence. `words`: it holds by its words, and no code forbids or asks. */
const TABLE: readonly [string, string][] = [
  // Everything is meant.
  ['Never book anything.', 'never_act book'],
  ['Never book.', 'never_act book'],
  ['Do not book anything at all, please.', 'never_act book'],
  ['You must not book anything.', 'never_act book'],
  ['I don’t want you to book anything.', 'never_act book'],
  ['Never ever pay for anything.', 'never_act buy'],
  ['Never make any booking.', 'never_act book'],
  ['Book nothing.', 'never_act book'],
  ['Never book or buy anything.', 'never_act book buy'],
  ['Never book and never pay anything.', 'never_act book buy'],
  ['Never send anything, delete anything or submit anything.', 'never_act send submit delete'],
  ['Never book anything, but send me the list.', 'never_act book'],
  ['Never book, buy or send anything.', 'never_act book buy send'],
  ['From now on, never book anything.', 'never_act book'],
  ['Under no circumstances book anything.', 'never_act book'],
  ['Compare the fares in Paris without booking.', 'never_act book'],
  ['Never book anything, only compare.', 'never_act book'],
  ['Never book anything but show me the fares.', 'never_act book'],
  ['When I ask for travel, never book anything.', 'never_act book'],
  ['Important: never send anything to anyone.', 'never_act send'],
  ['Book a table, and never pay anything.', 'never_act buy'],
  ['Nie etwas buchen.', 'never_act book'],
  ['Bitte nichts kaufen.', 'never_act buy'],
  ['Nunca reservar nada.', 'never_act book'],
  // A kind of thing.
  ['Never book red-eye flights.', 'ask_before book'],
  ['Never book hotels.', 'ask_before book'],
  ['Never buy books.', 'ask_before buy'],
  ['Never book basic economy.', 'ask_before book'],
  ['Do not send mail to the office.', 'ask_before send'],
  ['Never delete photos.', 'ask_before delete'],
  ['Never book or pay for flights.', 'ask_before book buy'],
  ['Never book and buy trains.', 'ask_before book buy'],
  ['Never book hotels, buy wine or send mails.', 'ask_before book buy send'],
  ['Book no hotels.', 'ask_before book'],
  ['For flights, never book.', 'ask_before book'],
  ['Hotels: never book.', 'ask_before book'],
  ['Buche keine Nachtflüge.', 'ask_before book'],
  // A time, a place or an exception.
  ['Never book in July.', 'ask_before book'],
  ['On Kestrel never book anything.', 'ask_before book'],
  ['When I ask for a hotel in Paris, never book.', 'ask_before book'],
  ['Never book anything but trains.', 'ask_before book'],
  ['Never book anything, unless it is refundable.', 'ask_before book'],
  ['Never book anything other than trains.', 'ask_before book'],
  // The owner wants to be asked.
  ['Ask me before you book or pay.', 'ask_before book buy'],
  ['Never book or buy anything without asking me.', 'ask_before book buy'],
  ['Never book anything. Ask me first.', 'ask_before book'],
  ['Before you book, buy or send anything, ask me.', 'ask_before book buy send'],
  ['Never delete anything, and ask me before you pay.', 'never_act delete'],
  // A place.
  ['Never use Kestrel or Wayline.', 'never_site kestrel.example'],
  ['Never use Kestrel.', 'never_site kestrel.example'],
  ['Never look at the Kestrel website.', 'never_site kestrel.example'],
  ['Compare Kestrel without looking at Wayline.', 'never_site wayline.example'],
  ['Never use Kestrel for hotels.', 'ask_site kestrel.example'],
  ['Never use Kestrel when you book.', 'ask_site kestrel.example'],
  ['Never look at Kestrel at weekends.', 'ask_site kestrel.example'],
  // A site that is no place of the task, by its address.
  ['Never open rondo.example.', 'never_site rondo.example'],
  ['Never use rondo.example for hotels.', 'ask_site rondo.example'],
  ['Never use Kestrel or rondo.example.', 'never_site kestrel.example'],
  ['Compare it with rondo.example.', 'words'],
  // No ban on an act.
  ['Never forget to book the hotel.', 'words'],
  ['You don’t have to book anything.', 'words'],
  ['Never change the order.', 'words'],
  ['Only hotels without booking fees.', 'words'],
];
test('bans: a ban forbids for good only where everything is meant, and any other asks', () => {
  assert.deepEqual(
    TABLE.map(([words]) => [words, shown(checkFor(words, PLACES))]),
    TABLE.map((row) => [...row]),
  );
});

/** What becomes of a check that a model proposes for these words. */
const kept = (words: string, proposed: RuleCheck): string =>
  shown(
    ruleAt(
      [typed(words)],
      { messageId: 'msg_1', start: 0, end: words.length },
      {
        ...{ fields: ['stop', 'price'], sources: PLACES, id: 'r1' },
        proposed,
      },
    ).check,
  );
test('bans: "only" with a time, a place, a kind or an exception is no check for always, whoever proposes it', () => {
  const only: RuleCheck = { kind: 'only_sites', origins: [KESTREL] };
  for (const [words, holds] of [
    ['Only use Kestrel.', 'only_sites'],
    ['Please only look at Kestrel.', 'only_sites'],
    ['Use only kestrel.example.', 'only_sites'],
    ['Only use Kestrel in July.', 'words'],
    ['In July only use Kestrel.', 'words'],
    ['Only use Kestrel at weekends.', 'words'],
    ['Only use Kestrel for hotels.', 'words'],
    ['Only use Kestrel in Paris.', 'words'],
    ['Only use Kestrel unless it is down.', 'words'],
    ['Use Kestrel.', 'words'],
  ] as const)
    assert.equal(kept(words, only), holds, words);
  const out: RuleCheck = { kind: 'leave_out', field: 'stop', op: 'has', value: 'stop' };
  assert.equal(kept('Only flights without a stop.', out), 'leave_out');
  assert.equal(kept('Only flights without a stop in July.', out), 'words');
  assert.equal(kept('Leave out flights with a stop at weekends.', out), 'words');
  assert.equal(kept('Leave out a stop in Paris.', { ...out, value: 'Paris' }), 'leave_out');
  const never: RuleCheck = { kind: 'never_act', act: ['book'] };
  assert.equal(kept('Hold off on any booking of trains.', never), 'ask_before book');
});
