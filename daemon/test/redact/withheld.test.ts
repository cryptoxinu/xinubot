import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PatternRedactor } from '../../src/redact/pattern-redactor.ts';

const swap = { words: '4471', standIn: '[vault: Shed]', item: 'itm_1' };

test('redact.withheld: words that were found late go out of all that is redacted, until the last one lets go', () => {
  const redactor = new PatternRedactor();
  const said = { v: 1, args: { text: 'shed 4471, order 44718', list: ['4471'] } };
  assert.deepEqual(redactor.withoutWithheld(said), said);

  const [one, two] = [redactor.withhold([swap]), redactor.withhold([swap])];
  for (const letsGo of [one, two]) {
    // A longer number that only begins with it is another one.
    assert.deepEqual(redactor.withoutWithheld(said), {
      v: 1,
      args: { text: 'shed [vault: Shed], order 44718', list: ['[vault: Shed]'] },
    });
    assert.equal(redactor.redact('the 4471 shed').text, 'the [vault: Shed] shed');
    letsGo();
  }
  assert.equal(redactor.redact('the 4471 shed').text, 'the 4471 shed');
});

test('redact.withheld: what points into a text points at the same words afterwards', () => {
  const redactor = new PatternRedactor();
  redactor.withhold([swap]);
  const text = 'use 4471 and ask @kim';
  const at = text.indexOf('@kim');
  const block = { type: 'text', text, ranges: [{ start: at, end: at + 4, kind: 'mention' }] };
  const out = redactor.withoutWithheld(block);
  const [range] = out.ranges;
  assert.equal(out.text.slice(range?.start, range?.end), '@kim');
  assert.ok(!JSON.stringify(out).includes('4471'));
});
