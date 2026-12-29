import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { type CaptureLab, captureLab, forget, item, row } from '../support/capture-lab.ts';

const says =
  (...items: JsonObject[]) =>
  (): JsonObject[] =>
    items;
/** What is still open or in force, without what is said to be over. */
const open = (s: CaptureLab): string[] =>
  s.facts('valid_to IS NULL').flatMap((f) => (f.value === '(none)' || f.open === false ? [] : [f.value]));

test('over.no_longer: a medicine or an allergy that is over in the words of the owner is asked about, and nothing but the answer ends it', async (t) => {
  const med = (name: string, value: string, more: JsonObject = {}): JsonObject =>
    item({ predicate: `medication/${name}`, value, sensitive: true, ...more });
  const allergy = (value: string, more: JsonObject = {}): JsonObject =>
    item({ predicate: 'allergic_to', value, sensitive: true, ...more });
  for (const [text, found, right, wrong] of [
    ['I no longer take metformin', med('metformin', ''), '500 mg', '5 mg'],
    ['I stopped the metformin', med('metformin', ''), '500 mg', '5 mg'],
    ['Ich nehme kein Metformin mehr', med('metformin', ''), '500 mg', '5 mg'],
    ['I am no longer allergic to nuts', allergy(''), 'nuts', 'eggs'],
    ['I no longer take orlistat', med('orlistat', ''), null, '5 mg'],
  ] as const)
    for (const named of [right, wrong, null]) {
      const s = captureLab(t);
      const chat = s.chat();
      s.writer = says(med('ramipril', '5 mg'), med('metformin', '500 mg'), allergy('nuts'), allergy('eggs'));
      await s.say(chat, 'I take ramipril, 5 mg, and metformin, 500 mg. I am allergic to nuts and to eggs.');
      const all = ['5 mg', '500 mg', 'nuts', 'eggs'];
      assert.deepEqual(open(s), all);
      const updates = named === null ? null : row(named);
      s.judge = () => null;
      const name = right === 'nuts' ? 'nuts' : right === null ? 'orlistat' : 'metformin';
      const care = { ...(found['care'] as JsonObject), name, name_words: name, is: 'stops' };
      s.writer = says({ ...found, care, stance: 'denied', span: text, updates });
      await s.say(chat, text);
      const about = `${text} (${String(named)})`;
      assert.deepEqual(open(s), [...all, text], about);
      const [card, ...more] = s.cards();
      assert.deepEqual(more, []);
      if (right === null) {
        assert.equal(card, undefined);
        continue;
      }
      assert.ok(card);
      const options = card.body['options'] as string[];
      const what = right === 'nuts' ? 'The allergy to nuts is over' : 'Metformin is over';
      const yes = options.find((o) => o === what) ?? assert.fail(about);
      assert.equal(options.at(-1), options.length > 2 ? 'Neither of these' : 'No, change nothing');
      await s.tap(card.id, yes);
      assert.deepEqual(
        open(s),
        all.filter((v) => v !== right),
        about,
      );
    }
});

test('forget.asks: a request to forget that the words do not confirm brings a card, and never silence', async (t) => {
  for (const [text, span] of [
    ['Take that about Idris out of your notes', 'Take that about Idris out of your notes'],
    ['No forget that', 'forget that'],
    ['I do not want you to know about Idris', 'about Idris'],
    ['Idris is none of your business', 'something that was not said'],
  ] as const)
    for (const named of [true, false]) {
      const s = captureLab(t);
      const chat = s.chat();
      s.writer = says(item({ subject: 'Idris', predicate: 'allergic_to', value: 'nuts', sensitive: true }));
      await s.say(chat, 'Idris is allergic to nuts');
      // A long time later, when it is neither what was just said nor what was just shown.
      const later = text.startsWith('No') ? chat : s.chat();
      s.writer = says(forget(span, named ? (s.facts()[0]?.id ?? '') : null));
      await s.say(later, text);
      const about = `${text} ${String(named)}`;
      assert.deepEqual([s.forgotten, s.cards().length], [[], 1], about);
      const [card] = s.cards();
      assert.deepEqual(card?.body['options'], ['Idris: allergic to, nuts', 'None of them'], about);
      await s.tap(card.id, 'Idris: allergic to, nuts');
      assert.deepEqual(s.forgotten, [[s.facts()[0]?.id]], about);
    }
  // Of what this bot may not know, the card says only that there is something.
  const s = captureLab(t);
  s.writer = says(item({ subject: 'Idris', predicate: 'allergic_to', value: 'nuts', sensitive: true }));
  await s.say(s.chat({ bot: 'one' }), 'Idris is allergic to nuts');
  s.writer = says(forget('Take that about Idris out of your notes'));
  await s.say(s.chat({ bot: 'two' }), 'Take that about Idris out of your notes');
  assert.ok(!JSON.stringify(s.cards()).includes('nuts'));
});
