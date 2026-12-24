import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { classOf } from '../../src/house/classes.ts';
import { type Command, houseCommands } from '../../src/house/commands.ts';
import type { Ability, Value } from '../../src/house/model.ts';
import { type PlannedHouse, viewOf } from './support/view.ts';

const FOLDER = join(import.meta.dirname, 'sentences');
const read = <T>(name: string): T => JSON.parse(readFileSync(join(FOLDER, name), 'utf8')) as T;
const view = viewOf(read<PlannedHouse>('house.json'));
const nameOf = (id: string): string =>
  [...view.parts, ...view.groups].find((x) => x.id === id)?.name ?? `nothing with the id ${id}`;

/**
 * One sentence of a list: what it does by the names of the things, or `no` for one that code must leave to a model. The
 * value stands under the name of its ability. `left` may be missing: then what was left out is not compared.
 */
type Sentence = {
  say: string;
  no?: true;
  parts?: string[];
  ask?: string[];
  scene?: string;
  left?: string[];
} & {
  [A in Ability]?: Value;
};
const FIELDS = ['say', 'no', 'parts', 'ask', 'scene', 'left'];

const act = (c: Command & { ability: Ability; value: Value }): object => ({ [c.ability]: c.value });
function said(c: Command | null, wanted: Sentence): object {
  if (c === null) return { no: true };
  if (c.do === 'scene') return { scene: nameOf(c.group) };
  const names = c.parts.map(nameOf).sort();
  if (c.do === 'ask') return { ask: names, ...act(c) };
  const left = wanted.left === undefined ? {} : { left: c.left.map((l) => nameOf(l.part)).sort() };
  return { parts: names, ...act(c), ...left };
}
const sorted = (s: Sentence): object =>
  Object.fromEntries(
    Object.entries(s)
      .filter(([k]) => k !== 'say')
      .map(([k, v]) => [k, FIELDS.includes(k) && Array.isArray(v) ? [...(v as string[])].sort() : v]),
  );

/** Each list with the least that code alone must read. The auditor's is not here before the audit. */
const LISTS = [
  { file: 'en.json', least: 14 },
  { file: 'auditor.en.json', least: 140 },
].filter((l) => existsSync(join(FOLDER, l.file)));

for (const { file, least } of LISTS)
  test(`house.commands: every sentence of ${file} means what it says, or is left to a model`, () => {
    const sentences = read<Sentence[]>(file);
    let understood = 0;
    const wrong: object[] = [];
    for (const s of sentences) {
      const c = houseCommands.read(s.say, view, 'en');
      const got = said(c, s);
      const want = sorted(s);
      if (c === null && s.no !== true) continue; // It costs a request to a model and does nothing wrong.
      if (JSON.stringify(Object.entries(got).sort()) !== JSON.stringify(Object.entries(want).sort()))
        wrong.push({ say: s.say, got, want });
      else if (s.no !== true) understood += 1;
    }
    assert.deepEqual(wrong, []);
    assert.ok(understood >= least, `${understood} of ${sentences.length} were read, ${least} are asked for`);
  });

test('house.commands: nothing guarded is ever in what the grammar acts on', () => {
  for (const say of [
    'turn everything off',
    'turn everything on',
    'all off',
    'open the garage door',
    'open everything',
  ])
    for (const c of [houseCommands.read(say, view, 'en')]) {
      if (c === null || c.do !== 'act') continue;
      for (const id of c.parts) {
        const p = view.parts.find((x) => x.id === id);
        assert.ok(
          p !== undefined && classOf(p.kind, c.ability, c.value, p.limits) !== 'guarded',
          `${say}: ${p?.name}`,
        );
      }
    }
});

test('house.commands: another language falls back to English, and a long text is talk', () => {
  assert.equal(houseCommands.read('turn on the fan', view, 'de-DE')?.do, 'act');
  assert.equal(houseCommands.read(`turn on the fan ${'and the fan '.repeat(20)}`, view, 'en'), null);
  assert.equal(houseCommands.read('', view, 'en'), null);
});
