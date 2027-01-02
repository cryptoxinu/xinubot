import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json } from '@xinu/proto';
import type { Link } from '../../src/sheet-links/link.ts';
import { type Stepped, decide, step } from '../../src/sheet-links/step.ts';
import type { Tx } from '../../src/store/index.ts';
import { findCollection, liveRows } from '../../src/trackers/rows.ts';
import type { Values } from '../../src/trackers/types.ts';
import { DEVICE, NO_LABELS } from '../support/temp-store.ts';
import { type TrackerLab, trackerLab } from '../trackers/support/lab.ts';
import { type Cell, PLACE, tableOf } from './support.ts';

test('step.three_way: one cell, by what it held, what it holds and what stands in the tracker', () => {
  type Case = [says: string, base: Json | undefined, sheet: Json | undefined, here: Json | undefined, string];
  const cases: Case[] = [
    ['nobody changed it', 'a', 'a', 'a', 'leave'],
    ['the sheet did', 'a', 'b', 'a', 'take'],
    ['the tracker did', 'a', 'a', 'b', 'leave'],
    ['both did, each to another', 'a', 'b', 'c', 'replace'],
    ['both did, to the same', 'a', 'b', 'b', 'leave'],
    ['emptied in the sheet', 'a', null, 'a', 'take'],
    ['emptied in the sheet, changed here', 'a', null, 'b', 'replace'],
    ['emptied here', 'a', 'a', null, 'leave'],
    ['emptied here, changed in the sheet', 'a', 'b', null, 'replace'],
    ['filled in the sheet', null, 'b', undefined, 'take'],
    ['filled here', null, null, 'b', 'leave'],
    ['filled in both', null, 'b', 'c', 'replace'],
    ['a cell that nobody can read', 'a', undefined, 'b', 'leave'],
    ['a new line for a row that is there', undefined, 'b', 'c', 'replace'],
    ['a new line, and nothing stands here', undefined, 'b', undefined, 'take'],
    ['a new line whose cell is empty', undefined, null, 'c', 'leave'],
  ];
  for (const [says, base, sheet, here, what] of cases)
    assert.equal(decide({ base, sheet, here }), what, says);
});

/** Numbers that look like chance and are the same in every run. */
function chance(seed: number): (n: number) => number {
  let s = seed + 0x6d2b79f5;
  return (n) => {
    s = Math.imul(s ^ (s >>> 15), s | 1);
    s ^= s + Math.imul(s ^ (s >>> 7), s | 61);
    return ((s ^ (s >>> 14)) >>> 0) % n;
  };
}
const PLAIN = `
fields:
  - { name: name, type: text }
  - { name: a, type: text }
  - { name: b, type: text }
  - { name: c, type: text }
key: [name]
writers: [primary]
`;
const [NAMES, WORDS] = [['Ada', 'Ben', 'Cyd'], [null, 'x', 'y', 'z'] as const];
const MAPPED = ['a', 'b'] as const;
type Word = (typeof WORDS)[number];
const [HISTORIES, STEPS, AT_ONCE] = [1_000, 4, 100];

function play(x: TrackerLab, t: Tx, seed: number): void {
  const pick = chance(seed);
  const word = (): Word => WORDS[pick(WORDS.length)] ?? null;
  const c = findCollection(t, 'work', 'plain') ?? assert.fail('no tracker');
  const trackers = x.port('trackers');
  const { sheet: writer } = trackers;
  const link: Link = {
    ...{ space: 'work', collection: 'plain', state: 'on', why: null, next: 'step', file: PLACE },
    ...{ table: { sheet: 'Sheet1' }, columns: { Name: 'name', A: 'a', B: 'b' }, fills: [], seen: null },
    ...{ tag: '', agreed: null, last: null, threadId: null, cardId: null, askedBy: null },
    ...{ goes: 'in', wrote: null },
  };
  const cells = <V>(make: () => V) => new Map(NAMES.map((n) => [n, { a: make(), b: make() }]));
  const [sheet, base] = [cells(word), cells<Word>(() => null)];
  const here = new Map<string, { a: Word; b: Word; c: Word }>();
  let n = 0;
  const steps = (dark?: { name: string; field: 'a' | 'b' }): Stepped => {
    const table = tableOf([
      ['Name', 'A', 'B', 'Mood'],
      ...[...sheet].map(([name, v]): Cell[] => [
        name,
        ...MAPPED.map((f) => (dark?.name === name && dark.field === f ? undefined : v[f])),
        'good',
      ]),
    ]);
    const tag = String(++n).padStart(64, '0');
    const done = step(t, writer, {
      ...{ collection: c, link, table, tag, labels: NO_LABELS, change: writer.newChange(), now: n },
      isShared: false,
    });
    return 'shape' in done ? assert.fail(done.detail) : done;
  };
  const rows = (): Map<string, { id: string; data: Values }> =>
    new Map(liveRows(t, c).map(({ id, data }) => [data['name'] as string, { id, data }]));
  const isAsExpected = (says: string): void => {
    const there = rows();
    for (const [name, v] of here)
      for (const f of ['a', 'b', 'c'] as const)
        assert.equal(there.get(name)?.data[f] ?? null, v[f], `history ${seed}, ${says}: ${name}.${f}`);
  };
  const isSettled = (): void => {
    const { added, changed, removed, replacedHere } = steps();
    assert.deepEqual(
      [added, changed, removed, replacedHere],
      [0, 0, 0, 0],
      `history ${seed}: once is enough`,
    );
  };

  assert.equal(steps().added, NAMES.length);
  for (const [name, v] of sheet) {
    here.set(name, { ...v, c: null });
    base.set(name, { ...v });
  }
  isAsExpected('the first step');
  for (let i = 0; i < STEPS; i++) {
    for (let k = pick(4); k > 0; k--) {
      const name = NAMES[pick(NAMES.length)] ?? '';
      const [f, v] = [(['a', 'b', 'c'] as const)[pick(3)] ?? 'a', word()];
      trackers.writeRecord(t, {
        ...{ space: 'work', collection: 'plain', key: {}, values: { [f]: v }, origin: 'owner' },
        ...{ recordId: rows().get(name)?.id ?? '', labels: NO_LABELS, deviceId: DEVICE },
        evidence: [{ kind: 'owner', ref: DEVICE, digest: '', observedAt: 1 }],
      });
      Object.assign(here.get(name) ?? {}, { [f]: v });
    }
    for (let k = pick(4); k > 0; k--)
      Object.assign(sheet.get(NAMES[pick(NAMES.length)] ?? '') ?? {}, { [MAPPED[pick(2)] ?? 'a']: word() });
    const dark =
      pick(3) === 0 ? { name: NAMES[pick(3)] ?? '', field: MAPPED[pick(2)] ?? ('a' as const) } : undefined;
    let replaced = 0;
    for (const name of NAMES)
      for (const f of MAPPED) {
        const [was, now, own] = [base.get(name), sheet.get(name), here.get(name)];
        assert.ok(was && now && own);
        if (dark?.name === name && dark.field === f) continue;
        // The sheet wins where it changed, and says nothing where it did not.
        if (now[f] !== was[f]) {
          if (own[f] !== was[f] && own[f] !== now[f]) replaced++;
          own[f] = now[f];
        }
        was[f] = now[f];
      }
    assert.equal(steps(dark).replacedHere, replaced, `history ${seed}, step ${i}`);
    isAsExpected(`step ${i}`);
    if (dark === undefined) isSettled();
  }
  for (const table of ['sheet_base', 'record_history', 'records']) t.prepare(`DELETE FROM ${table}`).run();
}

test('step.three_way: over 1,000 histories the sheet wins where it changed, and touches nothing else', async (t) => {
  const x = await trackerLab(t);
  x.tracker('plain', PLAIN);
  for (let from = 0; from < HISTORIES; from += AT_ONCE)
    x.tx((tx) => {
      for (let seed = from; seed < from + AT_ONCE; seed++) play(x, tx, seed);
    });
});
