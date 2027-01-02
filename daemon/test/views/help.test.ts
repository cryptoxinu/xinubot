import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import type { Json } from '@xinu/proto';
import { textTokens } from '../../src/prompt/estimate.ts';
import { checkView } from '../../src/views/check.ts';
import { DRAWN } from '../../src/views/compose.ts';
import { KINDS, OFFERED, nodeOf } from '../../src/views/form.ts';
import {
  EXAMPLES,
  guideText,
  help,
  helpWith,
  nearestTwo,
  offered,
  schemaText,
} from '../../src/views/help.ts';
import { SNIPPETS } from '../../src/views/snippets.ts';
import { context, pathOf, viewOf } from './support.ts';

const guide = readFileSync(pathOf('daemon/src/views/guide.md'), 'utf8');
const all = new Set(OFFERED);
const today = { drawn: DRAWN };
/** As if the apps could not draw these yet. */
const fewer = new Set([...DRAWN].filter((k) => !['board', 'drawing'].includes(k)));

describe('view.help: the guide', () => {
  it('has a whole view as its example, which is drawn as it stands', () => {
    const [, example = ''] = /\n\n(\{"title"[\s\S]*?\}\])\}\n\n/.exec(guide) ?? [];
    const found = checkView(JSON.parse(`${example}}`) as Json, context());
    assert.deepEqual([found.faults, found.mended], [[], []]);
    assert.deepEqual(
      found.view?.blocks.map((b) => b.type),
      ['table', 'list', 'chart'],
    );
    // The invoice in it: a sum over the rows counts the pump and the work, and no total twice.
    const [, bill] = found.view?.blocks ?? [];
    assert.ok(bill?.type === 'list');
    assert.deepEqual(
      bill.rows.map((r) => r.isTotal === true),
      [false, false, true, true, true],
    );
  });

  it('names every rule that there is', () => {
    const rules = nodeOf('Rule').enum ?? [];
    assert.ok(rules.length > 14);
    for (const r of rules) assert.match(guide, new RegExp(`\\b${r}\\b`), r);
  });

  it('has at most 700 tokens and one line for each block, control and layout', () => {
    assert.ok(textTokens(guide) <= 700, `${textTokens(guide)} tokens`);
    const named = [...guide.matchAll(/^- (\w+):/gm)].map(([, k]) => k);
    assert.deepEqual([...named].sort(), [...OFFERED].sort());
  });

  it('offers no free page, which no release of the apps draws yet', () => {
    assert.match(guide, /"free" \(offline app, not turned on yet\)/);
  });

  it('names no block that the apps do not draw yet', () => {
    const now = guideText(guide, fewer);
    for (const kind of OFFERED) assert.equal(new RegExp(`^- ${kind}:`, 'm').test(now), fewer.has(kind), kind);
    assert.equal(help(guide, {}), guideText(guide));
    // Today they draw all that there is.
    assert.equal(guideText(guide), guide.trim());
  });
});

describe('view.help: the eight examples', () => {
  it('are eight, each with its wish, and right as they stand', () => {
    assert.equal(EXAMPLES.length, 8);
    for (const e of EXAMPLES) {
      const found = checkView(e.view, context());
      assert.deepEqual([e.wish, found.faults, found.mended, found.leftOut], [e.wish, [], [], []]);
    }
  });

  it('show only what the apps draw today, and are right then too', () => {
    assert.equal(offered(fewer).length, 6);
    const now = offered();
    assert.equal(now.length, 8);
    for (const e of now) {
      const found = checkView(e.view, context(today));
      assert.deepEqual([e.wish, found.faults, found.mended, found.leftOut], [e.wish, [], [], []]);
    }
  });

  const wishes: [string, string, string][] = [
    ['which laptop should I buy, compare three offers', 'heat pump', ''],
    ['track my sleep and mood every day', 'headaches', 'today'],
    ['plan a trip to Porto with flights and a hotel', 'Lisbon', ''],
    ['what is on my calendar today, and my tasks', 'today', ''],
    ['a bread recipe with steps', 'second fold', ''],
    ['how is my portfolio doing', 'five shares', ''],
    ['seat ten guests at a wedding', 'Seat eight', ''],
    ['rank the films we saw', 'Rank the pizza', ''],
  ];
  for (const [asked, first, second] of wishes)
    it(`"${asked}" gets the example of ${first}`, () => {
      const [a, b] = nearestTwo(asked, [], offered(all));
      assert.match(a?.wish ?? '', new RegExp(first));
      assert.match(b?.wish ?? '', new RegExp(second));
      assert.notEqual(a, b);
    });

  it('a block that is named counts as a word in common', () => {
    assert.match(nearestTwo('', ['table', 'slider'], offered())[0]?.wish ?? '', /heat pump/);
    assert.match(nearestTwo('', ['timeline', 'tabs'], offered())[0]?.wish ?? '', /Lisbon/);
  });
});

describe('view.help: the fields of a block', () => {
  it('gives the fields and two examples for the blocks named in the words', () => {
    const said = help(guide, { words: 'table, slider' });
    assert.match(said, /^TableBlock: /m);
    assert.match(said, /^SliderBlock: /m);
    assert.match(said, /^Column: /m);
    assert.equal(said.match(/^For "/gm)?.length, 2);
    assert.equal(help(guide, { blocks: ['table', 'slider'] }).includes('SliderBlock: '), true);
    assert.ok(textTokens(said) <= 2500, `${textTokens(said)} tokens`);
  });

  it('gives two examples and no fields for a wish that names no block', () => {
    const said = help(guide, { words: 'which laptop' });
    assert.doesNotMatch(said, /Block: /);
    assert.equal(said.match(/^For "/gm)?.length, 2);
  });

  it('says nothing of a block the apps do not draw, and nothing of what code writes', () => {
    assert.doesNotMatch(helpWith(guide, { words: 'drawing' }, { drawn: fewer }).text, /DrawingBlock/);
    assert.match(help(guide, { words: 'drawing' }), /DrawingBlock/);
    const every = schemaText([...KINDS.values()].filter((k) => k !== 'LeftOutBlock'));
    assert.doesNotMatch(every, /by code|^ {2}(result|marks|more)\??\s/m);
  });

  it('every block has one short example that is right', () => {
    assert.deepEqual(Object.keys(SNIPPETS).sort(), [...OFFERED].sort());
    for (const [kind, block] of Object.entries(SNIPPETS)) {
      const ids = new Set(
        JSON.stringify(block).match(/"(price|quiet|spent|best|plan|paid|where|photo|week|shops)"/g),
      );
      const others = [...ids]
        .map((s) => s.slice(1, -1))
        .filter((id) => id !== block['id'])
        .map((id) =>
          id === 'shops'
            ? { type: 'list', id, rows: [{ title: 'Bakery', cells: { cost: 3 } }] }
            : { type: 'text', id, text: `About ${id}.` },
        );
      const actions = [{ id: 'plan', label: 'Plan my day', does: { ask: 'Plan my day.' } }];
      if (kind === 'slider')
        others.push({ type: 'stat', id: 'good', value: { rule: 'left', a: 10, b: 'bad' } } as never);
      const view = viewOf([block, ...others], kind === 'button' ? { actions } : {});
      const found = checkView(JSON.parse(JSON.stringify(view)) as Json, context());
      assert.deepEqual([kind, found.faults, found.leftOut], [kind, [], []]);
    }
  });
});
