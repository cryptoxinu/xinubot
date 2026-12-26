import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CellValue, SheetQuery } from '../../src/documents/types.ts';
import { ask, csv, refuses, tablesIn } from './support/books.ts';

/**
 * What German banks give as a file of the movements of an account, in the shapes of nine of them: old letters, lines
 * above the names of the columns, a balance at the end, and amounts whose sign stands in a letter beside them. All names
 * and figures are invented.
 */

/** The letters of the old Western table of Windows, in which most of these files come. */
const latin = (lines: readonly string[]): Buffer =>
  Buffer.concat(
    [...lines.join('\r\n'), '\r\n'].map((c) => (c === '€' ? Buffer.from([0x80]) : Buffer.from(c, 'latin1'))),
  );
const quoted = (...fields: string[]): string => fields.map((f) => `"${f}"`).join(';');

const plain = (v: CellValue): string | null =>
  v === null || typeof v === 'string' ? v : typeof v === 'object' ? Object.values(v).join('') : String(v);
interface Said {
  rows: (string | null)[][];
  exact: boolean;
  notes: string;
}
/** Named as a bank names it: with lines above its table only the name says that it is one. */
const NAME = 'umsaetze.csv';
/** An answer over the table with the most columns: lines about the account can be a small table of their own. */
async function answer(bytes: Buffer, q: Partial<SheetQuery>): Promise<Said> {
  const [t] = (await tablesIn(bytes, NAME)).toSorted((a, b) => b.columns.length - a.columns.length);
  const r = await ask(bytes, { table: t?.id ?? '', ...q }, NAME);
  return { rows: r.rows.map((row) => row.map(plain)), exact: r.exact, notes: r.notes.join('\n') };
}
const sum = (column: string, more: Partial<SheetQuery> = {}): Partial<SheetQuery> => ({
  measures: [{ fn: 'sum', column, as: 's' }],
  ...more,
});

interface Bank {
  bytes: Buffer;
  /** The column of the amounts, and that of the days. */
  amount: string;
  day: string;
  /** All movements together, those of February alone, and how many there are. */
  all: string;
  february: string;
  count: string;
}
const BANKS: Record<string, Bank> = {
  'savings bank, days with two digits for the year': {
    bytes: latin([
      quoted(
        'Auftragskonto',
        'Buchungstag',
        'Valutadatum',
        'Buchungstext',
        'Verwendungszweck',
        'Beguenstigter',
        'Betrag',
        'Waehrung',
        'Info',
      ),
      quoted(
        'DE00',
        '31.01.24',
        '31.01.24',
        'LASTSCHRIFT',
        'Miete für Januar',
        'Müller & Söhne',
        '-1.250,00',
        'EUR',
        'Umsatz gebucht',
      ),
      quoted(
        'DE00',
        '01.02.24',
        '01.02.24',
        'GUTSCHRIFT',
        'Gehalt',
        'Werk Süd',
        '3.412,75',
        'EUR',
        'Umsatz gebucht',
      ),
      quoted(
        'DE00',
        '05.02.24',
        '05.02.24',
        'KARTENZAHLUNG',
        'Bäckerei',
        'Bäckerei Groß',
        '-7,80',
        'EUR',
        'Umsatz gebucht',
      ),
      quoted(
        'DE00',
        '13.02.24',
        '13.02.24',
        'LASTSCHRIFT',
        'Strom',
        'Stadtwerke',
        '-84,15',
        'EUR',
        'Umsatz gebucht',
      ),
    ]),
    ...{ amount: 'Betrag', day: 'Buchungstag', all: '2070.8', february: '3320.8', count: '4' },
  },
  'lines about the account above, a mark at the end of each line': {
    bytes: latin([
      '"Kontonummer:";"DE00 / Girokonto";',
      '',
      '"Von:";"01.01.2024";',
      '"Bis:";"29.02.2024";',
      '"Kontostand vom 29.02.2024:";"5.070,80 EUR";',
      '',
      `${quoted('Buchungstag', 'Wertstellung', 'Buchungstext', 'Auftraggeber / Begünstigter', 'Verwendungszweck', 'Betrag (EUR)', 'Kundenreferenz')};`,
      `${quoted('13.02.2024', '13.02.2024', 'Lastschrift', 'Stadtwerke', 'Strom', '-84,15', '')};`,
      `${quoted('05.02.2024', '05.02.2024', 'Kartenzahlung', 'Bäckerei Groß', 'Brot', '-7,80', '')};`,
      `${quoted('01.02.2024', '01.02.2024', 'Gutschrift', 'Werk Süd', 'Gehalt', '3.412,75', 'A-17')};`,
      `${quoted('31.01.2024', '31.01.2024', 'Lastschrift', 'Müller & Söhne', 'Miete', '-1.250,00', '')};`,
    ]),
    ...{ amount: 'Betrag (EUR)', day: 'Buchungstag', all: '2070.8', february: '3320.8', count: '4' },
  },
  'the sign of the currency behind each amount': {
    bytes: latin([
      quoted('Girokonto', 'DE00'),
      '""',
      quoted('Kontostand vom 29.02.2024:', '5.070,80 €'),
      '""',
      quoted(
        'Buchungsdatum',
        'Wertstellung',
        'Status',
        'Zahlungspflichtige*r',
        'Zahlungsempfänger*in',
        'Umsatztyp',
        'Betrag (€)',
      ),
      quoted('13.02.24', '13.02.24', 'Gebucht', 'Ich', 'Stadtwerke', 'Ausgang', '-84,15 €'),
      quoted('05.02.24', '05.02.24', 'Gebucht', 'Ich', 'Bäckerei Groß', 'Ausgang', '-7,8 €'),
      quoted('01.02.24', '01.02.24', 'Gebucht', 'Werk Süd', 'Ich', 'Eingang', '3.412,75 €'),
      quoted('31.01.24', '31.01.24', 'Gebucht', 'Ich', 'Müller & Söhne', 'Ausgang', '-1.250 €'),
    ]),
    ...{ amount: 'Betrag (€)', day: 'Buchungsdatum', all: '2070.8', february: '3320.8', count: '4' },
  },
  'a balance after each movement, two columns of one name': {
    bytes: latin([
      'Umsatzanzeige;Datei erstellt am: 01.03.2024 10:00',
      '',
      'IBAN;DE00',
      'Kontoname;Girokonto',
      'Zeitraum;01.01.2024 - 29.02.2024',
      'Saldo;5.070,80;EUR',
      '',
      'Sortierung;Datum absteigend',
      '',
      'In der CSV-Datei finden Sie alle bereits gebuchten Umsätze. Die vorgemerkten Umsätze werden nicht aufgenommen.',
      '',
      'Buchung;Valuta;Auftraggeber/Empfänger;Buchungstext;Verwendungszweck;Saldo;Währung;Betrag;Währung',
      '13.02.2024;13.02.2024;Stadtwerke;Lastschrift;Strom;5.070,80;EUR;-84,15;EUR',
      '05.02.2024;05.02.2024;Bäckerei Groß;Lastschrift;Brot;5.154,95;EUR;-7,80;EUR',
      '01.02.2024;01.02.2024;Werk Süd;Gehalt/Rente;Gehalt;5.162,75;EUR;3.412,75;EUR',
      '31.01.2024;31.01.2024;Müller & Söhne;Lastschrift;Miete;1.750,00;EUR;-1.250,00;EUR',
    ]),
    ...{ amount: 'Betrag', day: 'Buchung', all: '2070.8', february: '3320.8', count: '4' },
  },
  'the old balance below the movements': {
    bytes: latin([
      ';',
      '"Umsätze Girokonto";"Zeitraum: 60 Tage";',
      '"Neuer Kontostand";"5.070,80 EUR";',
      '',
      '"Buchungstag";"Wertstellung (Valuta)";"Vorgang";"Buchungstext";"Umsatz in EUR";',
      '"13.02.2024";"13.02.2024";"Lastschrift";"Stadtwerke, Strom";"-84,15";',
      '"05.02.2024";"05.02.2024";"Kartenverfügung";"Bäckerei Groß";"-7,80";',
      '"01.02.2024";"01.02.2024";"Übertrag / Überweisung";"Werk Süd, Gehalt";"3.412,75";',
      '"31.01.2024";"31.01.2024";"Lastschrift";"Müller & Söhne, Miete";"-1.250,00";',
      '',
      '"Alter Kontostand";"3.000,00 EUR";',
    ]),
    ...{ amount: 'Umsatz in EUR', day: 'Buchungstag', all: '2070.8', february: '3320.8', count: '4' },
  },
  'a letter for debit and credit, and both balances among the movements': {
    bytes: latin([
      '"Genossenschaftsbank Süd"',
      '',
      '"Umsatzanzeige"',
      '',
      '"BLZ:";"00000000";;"Datum:";"01.03.2024"',
      '"Konto:";"1234567";;"Uhrzeit:";"10:00:00"',
      '',
      quoted(
        'Buchungstag',
        'Valuta',
        'Auftraggeber/Zahlungsempfänger',
        'Vorgang/Verwendungszweck',
        'Kundenreferenz',
        'Währung',
        'Umsatz',
        ' ',
      ),
      quoted('13.02.2024', '13.02.2024', 'Stadtwerke', 'Strom', '', 'EUR', '84,15', 'S'),
      quoted('05.02.2024', '05.02.2024', 'Bäckerei Groß', 'Brot', '', 'EUR', '7,80', 'S'),
      quoted('01.02.2024', '01.02.2024', 'Werk Süd', 'Gehalt', '', 'EUR', '3.412,75', 'H'),
      quoted('31.01.2024', '31.01.2024', 'Müller & Söhne', 'Miete', '', 'EUR', '1.250,00', 'S'),
      '',
      '"01.01.2024";;;;"Anfangssaldo";"EUR";"3.000,00";"H"',
      '"29.02.2024";;;;"Endsaldo";"EUR";"5.070,80";"H"',
    ]),
    ...{ amount: 'Umsatz', day: 'Buchungstag', all: '2070.8', february: '3320.8', count: '4' },
  },
};

for (const [name, b] of Object.entries(BANKS))
  test(`banks.sums: ${name}`, async () => {
    const all = await answer(b.bytes, sum(b.amount));
    const count = await answer(b.bytes, { measures: [{ fn: 'count', as: 'n' }] });
    const february = await answer(
      b.bytes,
      sum(b.amount, { where: [{ field: `${b.day}.month`, op: 'eq', value: '2024-02' }] }),
    );
    assert.deepEqual(
      [all, count, february].map((r) => [r.rows[0]?.[0], r.exact]),
      [
        [b.all, true],
        [b.count, true],
        [b.february, true],
      ],
      JSON.stringify([all, count, february], null, 1),
    );
  });

test('banks.sums: debit and credit in two columns, with the balance in the last line', async () => {
  const bytes = latin([
    'Umsätze Girokonto;;;;;;',
    '1.1.2024 - 29.2.2024',
    'Letzter Kontostand;;;;3.000,00;EUR',
    'Buchungstag;Wert;Umsatzart;Begünstigter / Auftraggeber;Verwendungszweck;Soll;Haben;Währung',
    '31.1.2024;31.1.2024;Lastschrift;Müller & Söhne;Miete;-1.250,00;;EUR',
    '1.2.2024;1.2.2024;Gutschrift;Werk Süd;Gehalt;;3.412,75;EUR',
    '5.2.2024;5.2.2024;Kartenzahlung;Bäckerei Groß;Brot;-7,80;;EUR',
    '13.2.2024;13.2.2024;Lastschrift;Stadtwerke;Strom;-84,15;;EUR',
    'Kontostand;29.2.2024;;;;;5.070,80;EUR',
  ]);
  const [out, into] = [await answer(bytes, sum('Soll')), await answer(bytes, sum('Haben'))];
  assert.deepEqual(
    [out, into].map((r) => [r.rows[0]?.[0], r.exact]),
    [
      ['-1341.95', true],
      ['3412.75', true],
    ],
    JSON.stringify([out, into], null, 1),
  );
});

test('banks.days: points in a day and commas in the amounts say that it begins with the day', async () => {
  const table = (days: string[], amounts: string[]): Buffer =>
    csv(`Tag;Betrag\n${days.map((d, i) => `${d};${amounts[i] ?? ''}`).join('\n')}\n`);
  const first = async (bytes: Buffer): Promise<Said> =>
    answer(bytes, sum('Betrag', { where: [{ field: 'Tag', op: 'eq', value: '2024-02-05' }] }));
  // One month, so that no day alone says what stands in front.
  for (const days of [
    ['01.02.24', '05.02.24', '13.02.24'],
    ['01.02.2024', '05.02.2024', '12.02.2024'],
  ]) {
    const r = await first(table(days, ['3.412,75', '-7,80', '-84,15']));
    assert.deepEqual([r.rows, r.exact], [[['-7.8']], true], r.notes);
    // Amounts with a point, or with nothing that says it, leave it to whoever asks.
    for (const amounts of [
      ['3412.75', '-7.80', '-84.15'],
      ['3412', '-7', '-84'],
    ])
      await refuses(first(table(days, amounts)), /"Tag" .*can be read two ways/);
  }
  // Strokes are written in either order, whatever the amounts look like.
  await refuses(
    first(table(['01/02/2024', '05/02/2024', '12/02/2024'], ['3.412,75', '-7,80', '-84,15'])),
    /"Tag" .*can be read two ways/,
  );
});

test('banks.letters: where nobody can be sure of the letter the figure stands as it is, beside the other one', async () => {
  // Without the day on which a bank counts it, this can be the list of a bookkeeper, where "S" can add.
  const bytes = latin([
    quoted('Buchungstag', 'Empfänger', 'Zweck', 'Betrag', 'Soll/Haben'),
    quoted('13.02.2024', 'Stadtwerke', 'Strom', '84,15', 'S'),
    quoted('05.02.2024', 'Bäckerei Groß', 'Brot', '7,80', 'S'),
    quoted('01.02.2024', 'Werk Süd', 'Gehalt', '3.412,75', 'H'),
    quoted('31.01.2024', 'Müller & Söhne', 'Miete', '1.250,00', 'S'),
  ]);
  const both = await answer(bytes, sum('Betrag'));
  assert.deepEqual([both.rows, both.exact], [[['4754.7']], false], both.notes);
  assert.match(both.notes, /"Soll\/Haben" says beside each amount .* With a minus for S, "s" is 2070\.8\./);
  const apart = await answer(bytes, sum('Betrag', { groupBy: ['Soll/Haben'] }));
  assert.deepEqual(
    [apart.rows, apart.exact],
    [
      [
        ['S', '1341.95'],
        ['H', '3412.75'],
      ],
      true,
    ],
    apart.notes,
  );
  const out = await answer(bytes, sum('Betrag', { where: [{ field: 'Soll/Haben', op: 'eq', value: 'S' }] }));
  assert.deepEqual([out.rows, out.exact], [[['1341.95']], true], out.notes);
  assert.match(out.notes, /went out \("S" in "Soll\/Haben"\); it is given without a sign/);
  // A list whose letters are left away, and one by size.
  const list = await answer(bytes, { columns: ['Zweck', 'Betrag'] });
  assert.equal(list.exact, false, list.notes);
  assert.match(list.notes, /given without the sign .* Ask for "Soll\/Haben" too/);
  assert.equal((await answer(bytes, {})).exact, true);
  const large = await answer(bytes, { where: [{ field: 'Betrag', op: 'gt', value: 100 }] });
  assert.equal(large.exact, false, large.notes);
  assert.match(large.notes, /compared without the sign .* S for 1 row and H for 1\./);
});

test('banks.letters: a size, a way to pay and amounts with signs of their own have no such letter', async () => {
  const table = (name: string, words: [string, string, string], first = '10'): Buffer =>
    csv(`Item,Price,${name}\nLamp,${first},${words[0]}\nDesk,20,${words[1]}\nVase,31,${words[2]}\n`);
  for (const [bytes, said] of [
    [table('Size', ['S', 'M', 'L']), '61'],
    [table('Size', ['S', 'S', 'S']), '61'],
    [table('Card type', ['Debit', 'Credit', 'Debit']), '61'],
    [table('D/C', ['D', 'C', 'C'], '-10'), '41'],
  ] as const) {
    const r = await answer(bytes, sum('Price'));
    assert.deepEqual([r.rows, r.exact], [[[said]], true], r.notes);
  }
});

test('banks.balances: a list of balances keeps them all, and a balance in the middle is a row like any other', async () => {
  const months = csv(
    'Day,Text,Amount\n2024-01-31,Endsaldo,100\n2024-02-29,Endsaldo,250\n2024-03-31,Endsaldo,75\n2024-04-30,Endsaldo,40\n',
  );
  assert.deepEqual((await answer(months, { measures: [{ fn: 'count', as: 'n' }] })).rows, [['4']]);
  const book = csv(
    'Day,Text,Amount\n2024-01-01,Opening balance,100\n2024-01-05,Sale,31\n2024-01-09,Sale,47\n2024-01-12,Paper,-8\n',
  );
  const r = await answer(book, sum('Amount'));
  assert.deepEqual(r.rows, [['70']]);
  assert.match(r.notes, /1 row left out: A2:C2\. It states a balance and no movement\./);
});
