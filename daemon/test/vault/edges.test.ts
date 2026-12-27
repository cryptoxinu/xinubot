import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { isTwofold, shorter } from '../../src/vault/edges.ts';
import { recognise, withReader } from '../../src/vault/recognise.ts';
import type { Found } from '../../src/vault/kinds.ts';
import { marks } from '../../src/vault/reader/marks.ts';

/*
 * Where a value begins and ends, sign for sign (L80b, rule 27d). A value with two readings is written `whole ~ shorter`.
 * The measured sets are in `evals/vault-intake/edges`; here is one sentence for each shape. All of it is made up.
 */

const said = (text: string, found: readonly Found[]): string[] =>
  found.map((f) => {
    const whole = text.slice(f.start, f.end);
    return isTwofold(f.doubt) ? `${whole} ~ ${shorter(whole, f.doubt ?? {})}` : whole;
  });
type Case = readonly [text: string, ...values: string[]];
const holds = (cases: readonly Case[]): void => {
  const wrong = cases.flatMap(([text, ...values]) => {
    const is = said(text, recognise(text));
    return JSON.stringify(is) === JSON.stringify(values) ? [] : [{ text, is, values }];
  });
  assert.deepEqual(wrong, []);
};

describe('edges: code alone', () => {
  test('edges.stop: a stop is of the sentence when the sentence ends or goes on, and else it is open', () => {
    holds([
      ['my forum password is Willow-Tern-8. Did they reply?', 'Willow-Tern-8'],
      ['Mein Passwort fürs Forum ist Weide-Specht-8. Hat jemand geantwortet?', 'Weide-Specht-8'],
      ['La contraseña del foro es Sauce-Tero-8. ¿Han contestado?', 'Sauce-Tero-8'],
      ['the forum password is “Willow-Tern-8!”, keep the mark', 'Willow-Tern-8!'],
      ['my password for the forum is Willow-Tern-8.', 'Willow-Tern-8. ~ Willow-Tern-8'],
      ['my forum password is Willow-Tern-8!', 'Willow-Tern-8! ~ Willow-Tern-8'],
    ]);
  });
  test('edges.twice: the same value once more says which of two readings it is', () => {
    holds([
      [
        'my forum password is Willow-Tern-8! so type Willow-Tern-8! there',
        'Willow-Tern-8!',
        'Willow-Tern-8!',
      ],
    ]);
  });
  test('edges.behind: the words of the sentence behind a value are not kept with it', () => {
    holds([
      ['reset the forum password to WillowTern_8 this morning', 'WillowTern_8'],
      ['das Passwort fürs Forum ist WeideSpecht_8 seit gestern', 'WeideSpecht_8'],
      ['la contraseña del foro es SauceTero_8 desde ayer', 'SauceTero_8'],
    ]);
  });
  test('edges.front: nor the words in front of it', () => {
    holds([
      ['la password di Vinted è Salice8Merlo', 'Salice8Merlo'],
      ['das Passwort bei Vinted ist Weide8Specht', 'Weide8Specht'],
      ['the ferry wants a password, ours is Willow8Tern', 'Willow8Tern'],
      ['my password is a saying: early birds get cold toast', 'early birds get cold toast'],
    ]);
  });
  test('edges.codes: a code keeps each of its signs and its letter', () => {
    holds([
      ['the shed code is #Willow!Tern8', '#Willow!Tern8'],
      ['the safe code is Willow-88)', 'Willow-88)'],
      ['the door code is P 3361', 'P 3361'],
      ['the alarm code is 61428827 K', '61428827 K'],
    ]);
  });
  test('edges.several: each code of a list is taken, also one of two figures or one in two parts', () => {
    holds([
      ['codes: front door 5582, garage 3361, cellar 94', '5582', '3361', '94'],
      ['Backup-Codes: 5932-8841, 6629-3105, 7713-2298', '5932-8841', '6629-3105', '7713-2298'],
      ['the codes for the seasons 2024-2025, 2025-2026 are lost'],
      ['the shed code is 2024-2025', '2024-2025'],
      [
        'recovery phrase of the Wallet - kettle ribbon canyon walnut lantern saddle pepper violin harbor mitten cradle falcon',
        'kettle ribbon canyon walnut lantern saddle pepper violin harbor mitten cradle falcon',
      ],
    ]);
  });
  test('edges.bank: a sort code beside its account needs no word for it, and a day is no account', () => {
    holds([
      ['bank details: Alder Studio, 20-31-82, 55667782', '20-31-82', '55667782'],
      ['account of the choir trip 1984-05-26, 512 photos'],
    ]);
  });
  test('edges.none: what has a number of its own and opens nothing stays', () => {
    holds([
      ['our flight leaves from gate B27'],
      ['the hall is painted in RAL 7035'],
      ['the wifi is called Alder Loft 31'],
      ['the insurance number to ring is 0800 555 0134'],
      ['the passport expires in June 2031'],
      ['the van in front of the garage has the plate K WT 3180'],
      ['the tablet password is theirs. They keep it.'],
      ['the router password is somewhere (I think)'],
      ['Hulu-Passwort: verloren. Den Rest mache ich später.'],
      ['the alarm of the shop for paint is 6035', '6035'],
      ['door code 7305, second floor, ring twice', '7305'],
    ]);
  });
});

test('edges.reader: a part of a date or of a longer number, and what stands before the colon, are none', () => {
  const marked = (text: string, ...answer: string[]): string[] => said(text, marks(text, answer, []));
  assert.deepEqual(marked('permit renewed, expires August 2033', '2033'), []);
  assert.deepEqual(marked('Pass erneuert, läuft am 3. März 2033 ab', '2033'), []);
  assert.deepEqual(marked('meeting id 731 5520 9046, starts at nine', '5520 9046'), []);
  assert.deepEqual(marked('its walnut and then the year 1974', 'walnut', '1974'), ['walnut', '1974']);
  assert.deepEqual(marked('the shed was built in the year 1974', '1974'), []);
  const spoken = (figures: string): string =>
    `she could not open her phone so i set it to ${figures} for now`;
  for (const figures of ['1 3 5 7 9 2', '0 3 5 7 9 2 4 6 8', '0357924'])
    assert.deepEqual(marked(spoken(figures), figures), [figures]);
  for (const number of ['020 7946 0958', '+44 20 7946 0958', '1 202 555 0143', '(202) 555-0143'])
    assert.deepEqual(marked(`for the plumber call ${number}`, number), []);
  assert.deepEqual(marked('Meeting-ID 731 5520 9046, Beginn um neun', 'Meeting-ID 731 5520 9046'), []);
  assert.deepEqual(marked('signing in to Etsy: Tern8Willow', 'Etsy', 'Tern8Willow'), ['Tern8Willow']);
  assert.deepEqual(marked('bei Etsy: Tern8Willow', 'Etsy', 'Tern8Willow'), ['Tern8Willow']);
  assert.deepEqual(marked('new login, maple: Tern8Willow', 'maple', 'Tern8Willow'), ['maple', 'Tern8Willow']);
  assert.deepEqual(marked('the password is June 2033', 'June 2033'), ['June 2033']);
  assert.deepEqual(marked('the security answer is 3 March 1981', '3 March 1981'), ['3 March 1981']);
});

test('edges.reader: where the reader names less than code took, both readings are kept', () => {
  const text = 'the forum password is walnut tern by the lake';
  const at = (words: string, by: Found['by']): Found => {
    const start = text.indexOf(words);
    return { start, end: start + words.length, kind: 'login', field: 'password', by };
  };
  assert.deepEqual(
    said(text, withReader(text, [at('walnut tern by the lake', 'word')], [at('walnut tern', 'reader')])),
    ['walnut tern by the lake ~ walnut tern'],
  );
});
