import assert from 'node:assert/strict';
import { test } from 'node:test';
import { grouped } from '../../src/find/groups.ts';
import { BAR, rankOf, ranked } from '../../src/find/rank.ts';
import type { Asked, Found, PastPick } from '../../src/find/types.ts';
import weights from '../../src/find/weights.json' with { type: 'json' };
import { NOW } from '../fixtures/find/records.ts';
import { DAY_MS, asked, fakeSource, found } from '../support/find-lab.ts';

const drive = fakeSource('drive:1', {});
const lease = (name: string, more: Parameters<typeof found>[1] = {}): Found => found(name, more, drive);
const scoreOf = (hit: Found, q: Asked, picks: PastPick[] = []): number =>
  rankOf(hit, q, { now: NOW, picks }).score;
const near = (a: number, b: number): void => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

test('find.rank.weights: each thing that fits counts for itself, and says why', () => {
  const q = asked(['harbour', 'lease']);
  const rows: [string, Found, Asked, number, string[]][] = [
    ['nothing fits', lease('Menu.pdf'), q, 0, []],
    ['some words', lease('Harbour.pdf'), q, weights.someWordsInName, ['name']],
    ['every word', lease('Lease of the harbour.pdf'), q, weights.everyWordInName, ['name']],
    [
      'the phrase',
      lease('Old Harbour_Lease 2.pdf'),
      { ...q, phrase: 'harbour lease' },
      weights.phraseInName,
      ['name'],
    ],
    ['the text', lease('scan01.pdf', { matched: ['content'] }), q, weights.content, ['content']],
    [
      'every word in the text',
      lease('scan01.pdf', { matched: ['content'], holdsAll: true }),
      q,
      weights.everyWordInContent,
      ['content'],
    ],
    ['the kind', lease('Menu.pdf'), { ...q, kinds: ['pdf'] }, weights.kind, ['kind']],
    ['another kind', lease('Menu.xlsx', { kind: 'sheet' }), { ...q, kinds: ['pdf'] }, 0, []],
    [
      'the date, whichever the place has',
      lease('Menu.pdf', { dates: { changed: 5, received: 50 } }),
      { ...q, from: 40, until: 60 },
      weights.dateInRange,
      ['date'],
    ],
    [
      'a date outside of it',
      lease('Menu.pdf', { dates: { changed: NOW } }),
      { ...q, from: 40, until: 60 },
      0,
      [],
    ],
    ['a new one', lease('Menu.pdf', { dates: { changed: NOW } }), q, weights.recent, []],
    [
      'the sender',
      lease('Menu.pdf', { who: 'Mara Voss <mara@voss.example>' }),
      { ...q, who: 'mara' },
      weights.who,
      ['who'],
    ],
    ['another sender', lease('Menu.pdf', { who: 'Orla <o@quist.example>' }), { ...q, who: 'mara' }, 0, []],
    ['used lately', lease('Menu.pdf', { usedAt: NOW - 29 * DAY_MS }), q, weights.usedLately, ['used_before']],
    ['used long ago', lease('Menu.pdf', { usedAt: NOW - 31 * DAY_MS }), q, 0, []],
  ];
  for (const [what, hit, question, score, why] of rows) {
    const got = rankOf(hit, question, { now: NOW, picks: [] });
    near(got.score, score);
    assert.deepEqual(got.why, why, what);
  }
});

test('find.rank.words: a word is found in the plural and in a compound, and not inside of another word', () => {
  for (const [word, name, is] of [
    ['contracts', 'Contract.pdf', true],
    ['contract', 'contracts-2024.zip', true],
    ['Vertrag', 'Mietvertrag.pdf', true],
    ['lease', 'Release notes.pdf', false],
    ['cat', 'Category.pdf', false],
    ['plan', 'Airplane.pdf', false],
    ['résumé', 'Resume_JonasFeld.pdf', true],
    ['feld', 'CV_JonasFeld.pdf', true],
    ['2024', 'Tax2024.pdf', true],
    ['2024', 'Tax 20240.pdf', false],
    ['合同', '租房合同2024.pdf', true],
  ] as const)
    assert.equal(scoreOf(lease(name), asked([word])) > 0, is, `${word} in ${name}`);
});

test('find.rank.picked: what the owner chose for such words comes first, and "None of these" takes it back', () => {
  const q = asked(['lease'], { about: 'the lease of the flat' });
  const [chosen, better] = [lease('Document (4).pdf', { matched: ['content'] }), lease('Lease.pdf')];
  const pick = { source: drive.id, ref: chosen.ref, words: ['lease', 'flat'], at: 77 };
  const order = (picks: PastPick[]): string[] =>
    ranked([better, chosen], q, { now: NOW, picks }).map((r) => r.hit.name);
  assert.deepEqual(order([]), ['Lease.pdf', 'Document (4).pdf']);
  assert.deepEqual(order([pick]), ['Document (4).pdf', 'Lease.pdf']);
  assert.equal(rankOf(chosen, q, { now: NOW, picks: [pick] }).chosenAt, 77);
  // For other words it says nothing, and a year alone is no word that two requests share.
  assert.equal(
    scoreOf(chosen, asked(['menu', '2024']), [{ ...pick, words: ['lease', '2024'] }]),
    weights.content,
  );
  assert.deepEqual(order([pick, { ...pick, at: 78, isNo: true }]), ['Lease.pdf', 'Document (4).pdf']);
  assert.equal(
    rankOf(chosen, q, { now: NOW, picks: [pick, { ...pick, at: 78, isNo: true }] }).chosenAt,
    undefined,
  );
  assert.deepEqual(
    order([
      { ...pick, isNo: true },
      { ...pick, at: 78 },
    ]),
    ['Document (4).pdf', 'Lease.pdf'],
  );
});

test('find.rank.one_file: what two places tell of one file counts together, by its bytes or its place', () => {
  const mail = fakeSource('mail:1', {});
  const all = [
    found('Lease.pdf', { ref: 'a', digest: 'd1', matched: ['name'] }, drive),
    found('attachment.pdf', { ref: 'b', digest: 'd1', matched: ['content'] }, mail),
    found('Lease.pdf', { ref: 'c', place: 'folder:1/x', matched: ['name'] }, mail),
    found('Lease.pdf', { ref: 'e', place: 'folder:1/x', digest: 'd2', matched: ['content'] }, drive),
    found('Lease.pdf', { ref: 'f', digest: 'd3' }, drive),
  ];
  const got = ranked(all, asked(['lease']), { now: NOW, picks: [] });
  assert.deepEqual(got.map((r) => [r.hit.ref, r.score, r.why]).sort(), [
    ['a', 5, ['name', 'content']],
    ['c', 5, ['name', 'content']],
    ['f', 3, ['name']],
  ]);
  assert.equal(got.find((r) => r.hit.ref === 'c')?.hit.digest, 'd2');
});

test('find.rank.groups: versions and copies stand under the newest, and two papers stay two', () => {
  const at = (days: number): { changed: number } => ({ changed: NOW - days * DAY_MS });
  const list = (names: [string, number, number?, Partial<Found>?][], q = asked(['lease'])): string[][] =>
    grouped(
      ranked(
        names.map(([name, days, size = 1000, more = {}], n) =>
          lease(name, { ref: String(n), dates: at(days), size, ...more }),
        ),
        q,
        { now: NOW, picks: [] },
      ),
    ).map((g) => [g.hit.name, ...g.others.map((o) => o.hit.name)]);

  assert.deepEqual(
    list([
      ['Lease v1.pdf', 20],
      ['Lease v3.pdf', 5],
      ['Copy of Lease (1).pdf', 12],
      ['Lease_2026-12-01 final.pdf', 19, 9000],
    ]),
    [['Lease v3.pdf', 'Copy of Lease (1).pdf', 'Lease_2026-12-01 final.pdf', 'Lease v1.pdf']],
  );
  // Of one size, though a year lies between them.
  assert.deepEqual(
    list([
      ['Lease.pdf', 5, 1000],
      ['Lease copy.pdf', 400, 900],
    ]),
    [['Lease.pdf', 'Lease copy.pdf']],
  );
  assert.equal(
    list([
      ['Lease.pdf', 5, 1000],
      ['Lease copy.pdf', 400, 300],
    ]).length,
    2,
  );
  // A number is no version, a month says for when a paper is, and another kind is another file.
  assert.equal(
    list([
      ['Lease 1041.pdf', 5],
      ['Lease 1042.pdf', 5],
    ]).length,
    2,
  );
  assert.equal(
    list([
      ['Lease 2026-03.pdf', 5],
      ['Lease 2026-04.pdf', 5],
    ]).length,
    2,
  );
  assert.equal(
    list([
      ['Lease.pdf', 5],
      ['Lease.docx', 5, 1000, { kind: 'document' }],
    ]).length,
    2,
  );
  // Bills of two months of one size, each with its day.
  assert.equal(
    list([
      ['Lease 2026-01-31.pdf', 320],
      ['Lease 2026-06-30.pdf', 170],
    ]).length,
    2,
  );
  // The one that fits the days asked for is shown, and not the newest.
  assert.deepEqual(
    list(
      [
        ['Lease.pdf', 2],
        ['Lease (1).pdf', 20],
      ],
      asked(['lease'], { from: NOW - 25 * DAY_MS, until: NOW - 15 * DAY_MS }),
    ),
    [['Lease (1).pdf', 'Lease.pdf']],
  );
  assert.ok(BAR <= weights.everyWordInName);
});

test('find.rank.named: a file that has the word in its name stands before a newer one that only speaks of it', () => {
  const q = asked(['lease']);
  const files = [
    found('Budget.pdf', { matched: ['content'], holdsAll: true, dates: { changed: NOW } }),
    found('Lease.pdf', { matched: ['name'], dates: { changed: NOW - 200 * DAY_MS } }),
  ];
  assert.deepEqual(
    ranked(files, q, { now: NOW, picks: [] }).map((r) => r.hit.name),
    ['Lease.pdf', 'Budget.pdf'],
  );
});
