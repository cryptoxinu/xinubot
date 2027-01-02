import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Json } from '@xinu/proto';
import { textTokens } from '../../src/prompt/estimate.ts';
import { checkView } from '../../src/views/check.ts';
import { OFFERED } from '../../src/views/form.ts';
import { type Lesson, lessonOf } from '../../src/views/lesson.ts';
import { context } from './support.ts';

/** The lesson for a view that is wrong, as its bot gets it. */
function lesson(blocks: unknown[], more: Record<string, unknown> = {}): Lesson {
  const view = { v: 1, title: 'A view', blocks, ...more };
  const found = checkView(JSON.parse(JSON.stringify(view)) as Json, context());
  assert.equal(found.ok, false);
  return lessonOf(found.faults, found.kinds);
}
const tokens = (l: Lesson): number => textTokens(JSON.stringify(l));

describe('view.lesson: every fault in one, so that one more try is enough', () => {
  it('says what stood behind the first fault too', () => {
    const { faults } = lesson([
      // The names come first; that the parts do not make the whole is seen only with them right.
      { type: 'list', id: 'pots', title: 'Pots', rows: [{ title: 'Basil', soil: 'sandy' }] },
      { type: 'chart', id: 'c', kind: 'bar', x: ['a', 'b'], series: [{ name: 'n', values: [1, 2, 3] }] },
      { type: 'list', id: 'costs', rows: ['40 EUR', '60 EUR'].map((end) => ({ title: 'Soil', end })) },
      { type: 'stat', id: 't', label: 'Total', value: '120 EUR' },
      { type: 'stat', id: 's', label: 'Height', value: { rule: 'sum', of: 'pots.height' } },
    ]);
    const codes = new Set(faults.map((f) => f.code));
    for (const code of ['unknown_field', 'uneven', 'wrong_number', 'no_such_field'] as const)
      assert.ok(codes.has(code), `${code} in ${JSON.stringify(faults)}`);
  });

  it('says the same fault of many rows once, with their number', () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({ title: `Pot ${i}`, soil: `kind ${i}` }));
    const l = lesson([{ type: 'list', id: 'pots', rows }]);
    assert.equal(l.faults.length, 1);
    assert.match(l.faults[0]?.says ?? '', /\(30 times\)$/);
    assert.match(l.fields ?? '', /^ListRow: .*title\*/);
    assert.deepEqual(typeof l.example?.['title'], 'string');
  });

  it('stays within 400 tokens and still names every place where a view is wrong everywhere', () => {
    const kinds = OFFERED.filter((k) => k !== 'button');
    const l = lesson(kinds.map((type) => ({ type, id: `my_${type}`, wrongly: 1 })));
    assert.ok(tokens(l) <= 400, `${tokens(l)} tokens`);
    const said = JSON.stringify(l.faults);
    for (const k of kinds) assert.ok(said.includes(`my_${k}`), k);
  });
});
