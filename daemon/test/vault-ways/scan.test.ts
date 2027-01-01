import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Scanned, sortScan } from '../../src/vault/scan.ts';

const said = ({ kind, title, fields, isChecked }: Scanned): unknown => ({
  ...{ kind, title, isChecked },
  ...Object.fromEntries(fields.map((f) => [f.name, f.value])),
});
/** The specimen of ICAO 9303: nobody has this passport. */
const FIRST = 'P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<';
const SECOND = 'L898902C36UTO7408122F1204159ZE184226B<<<<<10';
const PASSPORT = {
  kind: 'identity',
  title: 'Passport',
  isChecked: true,
  number: 'L898902C3',
  expiry: '2012-04-15',
};

test('scan.fields: a card is read in one line, in two and in four, and proves its own number', () => {
  const fronts = [
    'FIRST EXAMPLE BANK\n4111 1111 1111 1111\nVALID THRU 12/31\nA SPECIMEN',
    'First Example Bank\n4111  1111  1111  1111\nVALID FROM  01/27  VALID THRU  12/31\nA SPECIMEN',
    '4111\n1111\n1111\n1111\nGOOD THRU 12/2031',
    '4111 1111\n1111 1111\n12/31',
  ];
  for (const front of fronts)
    assert.deepEqual(
      said(sortScan(front)),
      { kind: 'card', title: '', isChecked: true, number: '4111111111111111', expiry: '12/31' },
      front,
    );
});

test('scan.fields: the code of a card is taken only where the card says that it is one', () => {
  const back = said(sortScan('4111 1111 1111 1111\nEXP 12/31\nCVV 737\nCall 0800 555 0199')) as Record<
    string,
    string
  >;
  assert.equal(back['code'], '737');
  const strip = said(sortScan('4111 1111 1111 1111 12/31\nAUTHORISED SIGNATURE\n1111 737')) as Record<
    string,
    string
  >;
  assert.equal(strip['code'], '737');
  const since = said(sortScan('4111 1111 1111 1111\n12/31  MEMBER SINCE 2015')) as Record<string, string>;
  assert.equal(since['code'], undefined);
});

test('scan.fields: a passport proves its number and its end, also when a reader takes figures for letters', () => {
  assert.deepEqual(said(sortScan(`UTOPIA\nPassport\n${FIRST}\n${SECOND}`)), PASSPORT);
  // Blanks, the sign for two at once, a wrong count of the filling signs, and letters where figures stand.
  const poor = `${FIRST.replace('<<', '«').slice(0, 41)}\nL898902C3 6UTO74O8l22F12O4159ZE184226B<<<<<10`;
  assert.deepEqual(said(sortScan(poor)), PASSPORT);
  // As a phone has read the drawn specimen: a figure where the letters of the country stand.
  assert.deepEqual(said(sortScan(`${FIRST}\n${SECOND.replace('UTO', 'UT0')}`)), PASSPORT);
});

test('scan.fields: an identity card with three lines', () => {
  const lines = [
    'I<UTOD231458907<<<<<<<<<<<<<<<',
    '7408122F1204159UTO<<<<<<<<<<<6',
    'ERIKSSON<<ANNA<MARIA<<<<<<<<<<',
  ];
  assert.deepEqual(said(sortScan(lines.join('\n'))), {
    ...PASSPORT,
    ...{ title: 'Identity card', number: lines[0]?.slice(5, 14) },
  });
});

test('scan.fields: a figure that does not pass its check is said to be unsure, and never made right', () => {
  const wrong = SECOND.replace('L898902C3', 'L898902C8');
  const { isChecked, fields } = sortScan(`${FIRST}\n${wrong}`);
  assert.equal(isChecked, false);
  assert.equal(fields[0]?.value, 'L898902C8');
  // The number of a card that is no such number stays a text.
  assert.equal(sortScan('4111 1111 1111 1112\n12/31').kind, 'note');
});

test('scan.fields: what code does not know, and a photo of two things, is one note with every word', () => {
  for (const text of [
    'Insurance\nplease ask for Nora at the desk',
    '4111 1111 1111 1111 12/31\n5555 5555 5555 4444 11/30',
  ]) {
    const { kind, fields, isChecked } = sortScan(text);
    assert.deepEqual([kind, fields, isChecked], ['note', [{ name: 'text', value: text }], false]);
  }
});

test('scan.one_recogniser: a label with a network and its password gives what the same words give in a message', () => {
  assert.deepEqual(said(sortScan('WIFI:T:WPA;S:Harbour;P:Heron!Lamp42;;')), {
    ...{ kind: 'wifi', title: '', isChecked: true, network: 'Harbour', password: 'Heron!Lamp42' },
  });
});
