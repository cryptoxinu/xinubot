import assert from 'node:assert/strict';
import { describe, it, test } from 'node:test';
import { checkView } from '../../src/views/check.ts';
import { fallbackOf } from '../../src/views/fallback.ts';
import { context } from './support.ts';

const said = (...blocks: object[]): string => {
  const { view, faults } = checkView({ title: 'Ahead', blocks }, context());
  assert.ok(view !== undefined, JSON.stringify(faults));
  return fallbackOf(view);
};

/** K90-36: these words are kept, and a count of days is wrong tomorrow. */
describe('view.fallback on time', () => {
  it('says the date in a row, not the days that are left', () => {
    const until = (a: string): object => ({ rule: 'until', a });
    const words = said({
      ...{ type: 'list', id: 'bills' },
      rows: [
        { id: 'rent', title: 'Rent', end: until('2027-04-01') },
        {
          id: 'tax',
          title: 'Tax',
          at: '2027-05-10',
          end: until('bills.tax.at'),
          endNote: until('2027-06-02'),
        },
      ],
    });
    assert.match(words, /Rent: 2027-04-01/);
    assert.match(words, /Tax: 2027-05-10/);
    assert.doesNotMatch(words, /\d days/);
  });

  it('says the end of a countdown once, and as a person writes it', () => {
    const stat = (value: string | object, until: string): string =>
      said({ type: 'stat', id: 's', label: 'Train', value, until });
    assert.match(stat('15:10', '2027-03-24T15:10'), /Train: 2027-03-24 15:10$/m);
    assert.match(stat('13 days', '2027-03-24'), /Train: 2027-03-24$/m);
    assert.match(stat({ rule: 'until', a: '2027-03-24' }, '2027-03-24'), /Train: 2027-03-24$/m);
    assert.match(stat('Platform 4', '2027-03-24T15:10:00Z'), /Train: Platform 4, 2027-03-24 15:10$/m);
  });
});

test('view.blocks: a board, a way, a tree, a plan and a timer that lead say their words', () => {
  assert.equal(
    said({
      ...{ type: 'board', id: 'b', title: 'The move' },
      lanes: [
        { title: 'To do', tokens: [{ title: 'Boxes' }] },
        { title: 'Done', tokens: [{ title: 'Van' }] },
      ],
    }),
    'Ahead\nThe move\nTo do\nBoxes\nDone\nVan',
  );
  assert.match(
    said({ type: 'map', id: 'm', stops: [{ title: 'Mill Lane', at: '09:00' }, { title: 'Harbour' }] }),
    /Mill Lane\nHarbour$/,
  );
  assert.match(
    said({ type: 'drawing', id: 'd', shapes: [{ id: 'kim', kind: 'seat', x: 50, y: 20, title: 'Kim' }] }),
    /\nKim$/,
  );
  assert.match(
    said({ type: 'tree', id: 't', kind: 'chain', nodes: [{ id: 'a', title: 'Offer' }] }),
    /\nOffer$/,
  );
  assert.match(said({ type: 'timer', id: 'w', label: 'Dough rests', seconds: 2700 }), /Dough rests: 45 min$/);
});
