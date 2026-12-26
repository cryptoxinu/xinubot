import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { HouseAbility, HouseKind, HousePart, HouseReach, Json } from '@xinu/proto';
import { BRIDGED, type View, describePart, thingsOf, toldBy } from '../../src/house/local/matter/map.ts';
import { sentence } from '../../src/house/sentence.ts';
import { prt } from './support/fake-house.ts';

/**
 * Houses as chance makes them, always the same ones: one to six things of ten sorts, in every reach (R-537). The table of
 * `table.test.ts` has one lock, one garage door and one lamp in all their states; here stand two locks beside a gate, a
 * window, a valve and an alarm. The apps read the same file and must say the same line (`WideTests`).
 * `XINU_WRITE_FIXTURES=1 node --test daemon/test/house/wide.test.ts` writes it anew.
 */
const FILE = join(import.meta.dirname, '../../../proto/fixtures/house-wide.json');
const HOUSES = 300;

interface Thing {
  name: string;
  nameBy: 'owner' | 'device';
  kind: HouseKind;
  abilities: HouseAbility[];
  reach: HouseReach;
  /** What it said last, by its ability. */
  said: Partial<Record<HouseAbility, Json>>;
}

let seed = 7;
const chance = (n: number): number => {
  seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
  return Math.floor((seed / 2_147_483_648) * n);
};
const pick = <T>(all: readonly T[]): T => all[chance(all.length)] as T;

const COVERS = [
  ...[
    { position: 0, moving: false },
    { position: 0, moving: false },
    { position: 0, moving: true },
  ],
  ...[{ position: 100, moving: false }, { position: 40, moving: true }, null],
];
const warm = (): Json => ({ temperature: 190 + chance(40) });
/** Null: it does not know, or has never said it. */
const SORTS: Partial<Record<HouseKind, () => [HouseAbility, Json | null][]>> = {
  lock: () => [['lock', pick(['locked', 'locked', 'locked', 'unlocked', 'jammed', null])]],
  garage: () => [['cover', pick(COVERS)]],
  gate: () => [['cover', pick(COVERS)]],
  blind: () => [['cover', pick(COVERS)]],
  sensor: () => [['sensor', pick([{ contact: true }, { contact: true }, { contact: false }, warm(), null])]],
  alarm: () => [['mode', pick(['armed', 'home', null])]],
  light: () => [['power', pick(['on', 'off', 'off', null])]],
  valve: () => [['power', pick(['on', 'off', 'off', null])]],
  thermostat: () => [
    ['target', 210],
    ['sensor', warm()],
  ],
  vacuum: () => [['vacuum', pick(['docked', 'cleaning', null])]],
};
const KINDS = ['lock', 'lock', ...Object.keys(SORTS), 'light'] as (keyof typeof SORTS)[];

function thing(nth: number): Thing {
  const kind = pick(KINDS);
  const all = SORTS[kind]?.() ?? [];
  const said = Object.fromEntries(all.filter(([, v]) => v !== null));
  const reach =
    chance(3) > 0 ? 'ok' : pick(['sleeping', 'no_answer', 'unconfirmed', 'lost', 'away'] as const);
  // What answers and has no word on how it is, is not known: so the rows say it (`rows.ts`).
  const isWordless = Object.keys(said).length === 0 && (reach === 'ok' || reach === 'sleeping');
  return {
    name: `${kind[0]?.toUpperCase()}${kind.slice(1)} ${'abcdef'[nth]}`,
    nameBy: chance(6) === 0 ? 'device' : 'owner',
    ...{ kind, abilities: all.map(([a]) => a), reach: isWordless ? 'unconfirmed' : reach, said },
  };
}
const asPart = ({ said, ...rest }: Thing): HousePart =>
  ({
    ...rest,
    state: Object.entries(said).map(([ability, value]) => ({ ability, value, at: 0, source: 'told' })),
  }) as unknown as HousePart;

const isOfNow = ({ reach }: Thing): boolean => reach === 'ok' || reach === 'sleeping';
const contactOf = (p: Thing): boolean | undefined =>
  (p.said.sensor as { contact?: boolean } | undefined)?.contact;
const isEntry = (p: Thing): boolean =>
  ['lock', 'garage', 'gate'].includes(p.kind) ||
  contactOf(p) !== undefined ||
  (p.kind === 'sensor' && p.reach === 'unconfirmed' && p.said.sensor === undefined);
function isShut(p: Thing): boolean {
  if (!isOfNow(p)) return false;
  if (p.kind === 'lock') return p.said.lock === 'locked';
  if (p.kind === 'sensor') return contactOf(p) === true;
  const cover = p.said.cover as { position: number; moving: boolean } | undefined;
  return cover?.position === 0 && !cover.moving;
}

test('house.wide: in 300 houses by chance no line claims more than the things have said', () => {
  const houses = Array.from({ length: HOUSES }, () => {
    const things = Array.from({ length: 1 + chance(6) }, (_, n) => thing(n));
    return { line: sentence(things.map(asPart)), things };
  });
  for (const { line, things } of houses) {
    const at = `${line} ${JSON.stringify(things)}`;
    const entries = things.filter(isEntry);
    const locks = things.filter((p) => p.kind === 'lock');
    assert.equal(/\b(is|are) locked\b/.test(line), locks.length > 0 && entries.every(isShut), at);
    // "Nothing is on" is for a house in which nothing can be on that nobody knows about.
    const isWordless = (p: Thing): boolean =>
      p.reach === 'unconfirmed' &&
      ['light', 'valve', 'vacuum'].includes(p.kind) &&
      Object.keys(p.said).length === 0;
    if (things.some(isWordless)) assert.doesNotMatch(line, /Nothing is on/, at);
    // What is not in order and says so, or does not answer, stands there by its name.
    const isWorry = (p: Thing): boolean =>
      isOfNow(p) ? !isShut(p) : p.reach === 'no_answer' || p.reach === 'unconfirmed';
    const isAllGone =
      things.every((p) => !isOfNow(p)) && things.some((p) => ['lost', 'away'].includes(p.reach));
    if (isAllGone || entries.length > 3) continue;
    const isTheOnlyLock = locks.length === 1 && line.startsWith('The lock did not confirm.');
    for (const p of entries.filter(isWorry))
      assert.ok(
        line.toLowerCase().includes(p.name.toLowerCase()) || (p.kind === 'lock' && isTheOnlyLock),
        at,
      );
  }
  const plain = `[\n${houses.map((h) => `  ${JSON.stringify(h)}`).join(',\n')}\n]\n`;
  if (process.env['XINU_WRITE_FIXTURES'] === '1') writeFileSync(FILE, plain);
  assert.equal(plain, readFileSync(FILE, 'utf8'));
});

const endpoint = (number: number, type: number, clusters: Record<string, object> = {}): View => ({
  ...{ number, types: [type] },
  state: (cluster) => clusters[cluster] as Record<string, unknown> | undefined,
});
const contact = (n: number, isClosed: boolean): View =>
  endpoint(n, 0x0015, { booleanState: { stateValue: isClosed } });
const water = (n: number, isWet: boolean): View =>
  endpoint(n, 0x0043, { booleanState: { stateValue: isWet } });
const warmth = (n: number): View => endpoint(n, 0x0302, { temperatureMeasurement: { measuredValue: 2_150 } });
/** The parts of one device as the house keeps them, each with what it told. */
const partsOf = (endpoints: readonly View[]): HousePart[] =>
  thingsOf(endpoints).map((thing, i, all) => {
    const { name, kind, abilities } = describePart(
      thing,
      prt(i + 1),
      { name: 'Window' },
      all.length > 1 ? i + 1 : null,
    );
    return asPart({ name, nameBy: 'device', kind, abilities, reach: 'ok', said: toldBy(thing) });
  });
const readings = (endpoints: readonly View[]): unknown[] =>
  partsOf(endpoints).map((p) => p.state.find((s) => s.ability === 'sensor')?.value);

test('house.wide: of two contacts in one device each speaks for itself, and "locked" is not said while one is open', () => {
  const lock = asPart({
    ...{ name: 'Front door', nameBy: 'device', kind: 'lock', abilities: ['lock'], reach: 'ok' },
    said: { lock: 'locked' },
  });
  const line = (...endpoints: View[]): string => sentence([lock, ...partsOf(endpoints)]);
  // Behind a bridge the device has an endpoint of its own, which carries them.
  for (const above of [[], [endpoint(1, BRIDGED)]]) {
    const two = (a: boolean, b: boolean): View[] => [...above, contact(2, a), contact(3, b)];
    assert.equal(line(...two(false, true)), '“Window 1” is open.');
    assert.equal(line(...two(true, false)), '“Window 2” is open.');
    assert.equal(line(...two(false, false)), '“Window 1” and “Window 2” are open.');
    assert.equal(line(...two(true, true)), '“Front door” is locked.');
  }
});

test('house.wide: a second answer of one kind is a thing of its own, and a reading beside the first is not', () => {
  assert.deepEqual(readings([water(1, true), water(2, false)]), [{ leak: true }, { leak: false }]);
  assert.deepEqual(readings([water(1, false), water(2, true)]), [{ leak: false }, { leak: true }]);
  assert.deepEqual(readings([contact(1, false), warmth(2)]), [{ contact: false, temperature: 215 }]);
  assert.deepEqual(readings([contact(1, false), warmth(2), contact(3, true)]), [
    { contact: false, temperature: 215 },
    { contact: true },
  ]);
  // The first is asked at the same endpoint as before, so it keeps its id.
  const things = thingsOf([contact(4, true), contact(5, true)]);
  assert.deepEqual(
    things.map((x) => x.endpoints.map((e) => e.number)),
    [[4], [5]],
  );
});
