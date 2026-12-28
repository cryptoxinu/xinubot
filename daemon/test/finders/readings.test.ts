import assert from 'node:assert/strict';
import { test } from 'node:test';
import { foundIn } from '../../src/finders/kinds/mail.ts';
import { hooksOf, readAs } from '../../src/finders/readings.ts';
import type { Candidate } from '../../src/finders/types.ts';
import { type Said, readOf } from './support/read.ts';

const RECHNUNG = {
  ...{ from: 'Stadtwerke <rechnung@power.example>', subject: 'Ihre Rechnung', automatic: true, before: true },
  text: 'Guten Tag, anbei erhalten Sie die Rechnung für den Monat Dezember.\nBitte überweisen Sie den Betrag von 49,00 € bis zum 5. Februar 2027 auf unser Konto.\nRechnungsnummer: R-20931',
};
const VERSPRECHEN = {
  sent: true,
  text: 'Hallo Dana, danke für das nette Gespräch von heute Morgen.\nIch schicke dir den fertigen Plan bis Freitag zu.\nViele Grüße',
};
/** What comes of a mail when a model says this. */
const read = (s: Said, answer: object | string): Candidate[] => {
  const r = readOf(s);
  const h = hooksOf(r);
  return h === null ? [] : readAs(r, h, typeof answer === 'string' ? answer : JSON.stringify(answer));
};
const BILL = {
  ...{ kind: 'bill', day: '2027-02-05', amount: '49,00 €' },
  quote: 'Bitte überweisen Sie den Betrag von 49,00 € bis zum 5. Februar 2027 auf unser Konto.',
};
const PROMISE = {
  ...{ kind: 'promise', day: '2027-01-22', amount: null },
  quote: 'Ich schicke dir den fertigen Plan bis Freitag zu.',
};

test('lang.hooks: code says what a mail could be, and most are read by nobody', () => {
  const kinds = (s: Said) => hooksOf(readOf(s))?.kinds ?? null;
  assert.deepEqual(kinds(RECHNUNG), ['bill', 'renewal', 'expiry']);
  assert.deepEqual(kinds(VERSPRECHEN), ['promise']);
  assert.equal(
    kinds({ ...RECHNUNG, text: "Hello, your bill is here. Please pay €49.00 by 5 February, it's due then." }),
    null,
  );
  assert.equal(kinds({ ...RECHNUNG, before: false }), null, 'the first mail from there');
  assert.equal(kinds({ ...RECHNUNG, proof: 'none' }), null, 'nobody proves who sent it');
  assert.equal(
    kinds({
      text: 'Hallo Sam, das war wirklich ein schöner Abend gestern bei euch zu Hause, danke.',
      known: true,
    }),
    null,
    'nothing in it that could be dated or paid',
  );
  const four = ['a', 'b', 'c', 'd'].map((x) => `${x}@firm.example`);
  assert.equal(kinds({ ...VERSPRECHEN, to: four }), null, 'so many are not each promised something');
});

test('lang.kept: a reading becomes a find in the words of the mail, and says who read it', () => {
  const [bill] = read(RECHNUNG, BILL);
  assert.deepEqual(
    [bill?.kind, bill?.fields.amount?.minor, bill?.fields.day, bill?.fields.reference, bill?.readBy],
    ['bill', 4900, '2027-02-05', 'R-20931', 'model'],
  );
  assert.match(bill?.why ?? '', /Read by the model\.$/);
  const [promise] = read(VERSPRECHEN, PROMISE);
  assert.deepEqual(
    [promise?.kind, promise?.quote, promise?.fields.day],
    ['promise', PROMISE.quote, '2027-01-22'],
  );
  const [renewal] = read(
    {
      ...{ from: 'Nube <hola@cloud.example>', subject: 'Tu plan', before: true, automatic: true },
      text: 'Hola, gracias por seguir con nosotros un año más en la nube.\nTu suscripción anual se renueva el 3 de febrero de 2027 por 99,00 €.',
    },
    {
      ...{ kind: 'renewal', day: '2027-02-03', amount: '99,00 €' },
      quote: 'Tu suscripción anual se renueva el 3 de febrero de 2027 por 99,00 €.',
    },
  );
  assert.deepEqual(
    [renewal?.kind, renewal?.fields.day, renewal?.fields.amount?.minor],
    ['renewal', '2027-02-03', 9900],
  );
});

test('lang.whole: a quotation is shown with all of its sentence', () => {
  const [c] = read(VERSPRECHEN, { ...PROMISE, quote: 'schicke dir den fertigen Plan' });
  assert.equal(c?.quote, PROMISE.quote);
});

test('lang.invented: what does not stand in the mail, or could not be, is dropped', () => {
  for (const wrong of [
    { ...BILL, quote: 'Bitte überweisen Sie 490,00 € sofort.' },
    { ...BILL, day: '2027-02-06' },
    { ...BILL, amount: '490,00 €' },
    { ...BILL, amount: null },
    { ...BILL, day: null },
    { ...BILL, kind: 'promise' },
    { ...BILL, kind: 'delivery' },
    { ...BILL, kind: 'none' },
    { ...BILL, quote: '' },
    'Ich bin nicht sicher.',
    '[]',
  ])
    assert.deepEqual(read(RECHNUNG, wrong), [], JSON.stringify(wrong));
  assert.deepEqual(read(VERSPRECHEN, { ...PROMISE, kind: 'bill' }), []);
});

test('lang.no_words: what needs no words is found in any language with no reading', () => {
  const asked = {
    known: true,
    text: 'Hallo Sam, ich sitze gerade am Angebot für das Haus.\nKannst du mir die Maße der Fenster schicken?',
  };
  assert.deepEqual(
    foundIn(readOf(asked)).map((c) => c.kind),
    ['waits_for_you'],
  );
  assert.equal(hooksOf(readOf(asked)), null);
});
