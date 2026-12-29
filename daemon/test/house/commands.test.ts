import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { classOf } from '../../src/house/classes.ts';
import { type Act, type Command, type RunScene, houseCommands } from '../../src/house/commands.ts';
import type { Ability, Value } from '../../src/house/model.ts';
import { type PlannedHouse, viewOf } from './support/view.ts';

const FOLDER = join(import.meta.dirname, 'sentences');
const read = <T>(name: string): T => JSON.parse(readFileSync(join(FOLDER, name), 'utf8')) as T;
const view = viewOf(read<PlannedHouse>('house.json'));
const nameOf = (id: string): string =>
  [...view.parts, ...view.groups].find((x) => x.id === id)?.name ?? `nothing with the id ${id}`;

/** What one act is by the names of the things. The value stands under the name of its ability. */
type Done = { parts?: string[]; scene?: string; left?: string[]; sign?: true } & { [A in Ability]?: Value };
/**
 * One sentence of the list and what it does, or `no` for one that code must leave to a model. `left` may be missing:
 * then what was left out is not compared. `sign`: it needs the signature of the owner, and is one thing by its name.
 */
type Sentence = Done & { say: string; no?: true; ask?: string[]; save?: string; steps?: Done[] };

const act = (c: { ability: Ability; value: Value }): object => ({ [c.ability]: c.value });
const names = (ids: readonly string[]): string[] => ids.map(nameOf).sort();
function doneBy(step: Act | RunScene, wanted: Done | undefined): object {
  if (step.do === 'scene') return { scene: nameOf(step.group) };
  const left = wanted?.left === undefined ? {} : { left: names(step.left.map((l) => l.part)) };
  const sign = step.isGuarded === true ? { sign: true } : {};
  return { parts: names(step.parts), ...act(step), ...left, ...sign };
}
function said(c: Command | null, wanted: Sentence): object {
  if (c === null) return { no: true };
  if (c.do === 'save') return { save: c.name };
  if (c.do === 'ask') return { ask: names(c.parts), ...act(c) };
  if (c.do === 'several') return { steps: c.steps.map((s, i) => doneBy(s, wanted.steps?.[i])) };
  return doneBy(c, wanted);
}
const LISTS = ['parts', 'ask', 'left'];
/** The same without the order in which names and fields were written. */
const plain = (v: object): object =>
  Object.fromEntries(
    Object.entries(v)
      .filter(([k]) => k !== 'say')
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, x]) => {
        if (LISTS.includes(k)) return [k, [...(x as string[])].sort()];
        return [k, k === 'steps' ? (x as object[]).map(plain) : x];
      }),
  );

test('house.commands: every sentence of the list means what it says, and code reads it by itself', () => {
  const sentences = read<Sentence[]>('en.json');
  const wrong = sentences.flatMap((s) => {
    const got = plain(said(houseCommands.read(s.say, view, 'en'), s));
    const want = plain(s);
    return JSON.stringify(got) === JSON.stringify(want) ? [] : [{ say: s.say, got, want }];
  });
  assert.deepEqual(wrong, []);
  assert.ok(sentences.length >= 200 && sentences.filter((s) => s.no === true).length >= 30);
});

test('house.commands: nothing guarded is in what the grammar acts on, but one thing by its name, and that is said', () => {
  for (const say of [
    'turn everything off',
    'turn everything on',
    'all off',
    'open everything',
    'unlock everything',
    'unlock the front door and the garage door',
    'unlock the front door and turn everything off',
    'turn everything on but the hall light',
  ])
    for (const c of [houseCommands.read(say, view, 'en')]) {
      if (c === null || c.do !== 'act') continue;
      assert.equal(c.isGuarded, undefined, say);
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
  // A second order is no part of the name of a scene.
  assert.equal(houseCommands.read('save this as a scene called Dinner', view, 'en')?.do, 'save');
  assert.notEqual(
    houseCommands.read('save this as a scene called Dinner email Ana now', view, 'en')?.do,
    'save',
  );
});
