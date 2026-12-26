import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type ControlFacts, type FormOfControl, classify } from '../../src/browser/classify.ts';
import { bindsIn, placeOf } from '../../src/browser/dialog-words.ts';
import { actOf, asks, control, form, page, search } from './controls.ts';

/**
 * Ten everyday errands on sites where the owner is signed in, which is the strictest case: each act that is no read and
 * no lookup is a question to them. The table says which ones ask, so that a rule that asks more shows here at once.
 */
interface Act {
  name: string;
  how: string;
  facts: Partial<ControlFacts>;
  /** Why the owner is asked. Without it the act goes on by itself. */
  asksFor?: string;
}
const act = (name: string, facts: Partial<ControlFacts> = {}, how = 'click'): Act => ({ name, how, facts });
const asking = (name: string, asksFor: string, facts: Partial<ControlFacts> = {}): Act => ({
  ...act(name, facts),
  asksFor,
});

const DAYS = Array.from({ length: 30 }, (_, i) => String(i + 1)).join(' ');
const around = (text: string): Partial<ControlFacts> => ({
  standsIn: placeOf([text]),
  dialogSays: bindsIn(text),
});
const CALENDAR = around(`April 2027\nMo Tu We Th Fr Sa Su\n${DAYS}\nDone`);
const COUNT = around('Adults\n1\nRemove adult\nAdd adult\nRooms\n1\nDone');
/** A form that posts and has this one button. */
const by = (submits: string, o: Partial<FormOfControl> = {}): { form: FormOfControl } => ({
  form: search({ submits: [submits], ...o }),
});
const text = (name: string, o: Partial<ControlFacts> = {}): Act =>
  act(name, { role: 'textbox', tag: 'input', inputType: 'text', asksFor: 'plain', ...o }, 'type');
const entry = (name: string, o: Partial<ControlFacts> = {}): Act =>
  act(name, { role: 'option', tag: 'li', standsIn: 'unplaced', ...o });
const tick = (name: string, o: Partial<ControlFacts> = {}): Act =>
  act(name, { role: 'checkbox', tag: 'input', inputType: 'checkbox', ...o });
const link = (name: string): Act =>
  act(name, { role: 'link', tag: 'a', hrefScheme: 'https', hrefOrigin: 'https://shop.example.com' });
const opens = (name: string, o: Partial<ControlFacts> = {}): Act => act(name, { opensMenu: true, ...o });
const day = (name: string): Act => act(name, { role: 'gridcell', tag: 'td', isCalendar: true });
const sends = (name: string, o: Partial<FormOfControl> = {}): Act =>
  act(name, { submits: true, ...by(name, o) });
const FIELD = { isOfSearchField: true };
const FILTER = { isOfFilter: true };
/** One button beside each result, in a small form of its own. */
const RESULT = { asks: asks({ plain: 0 }), hasTypedText: false };

const FLIGHT = by('Search flights');
const CAR = by('Search');
const ERRANDS: Record<string, Act[]> = {
  'a flight, also in points': [
    ...[text('From', FLIGHT), entry('Zurich (ZRH)', FIELD), text('To', FLIGHT), entry('Rome (FCO)', FIELD)],
    ...[opens('Departure', FLIGHT), day('14'), act('Done', { ...CALENDAR, ...FLIGHT })],
    ...[act('Add adult', { ...COUNT, ...FLIGHT }), act('Done', { ...COUNT, ...FLIGHT })],
    ...[entry('Business class', FLIGHT), tick('Use points', FLIGHT), sends('Search flights')],
    ...[
      tick('Non-stop only'),
      entry('Cheapest'),
      sends('Select flight LX 318', RESULT),
      act('Flight details'),
    ],
    asking('Continue', 'the page has a sum, and the site holds a card', { page: page({ sums: ['total'] }) }),
  ],
  'a rental car with a company code': [
    ...[
      text('Pick-up city', CAR),
      entry('Rome, Fiumicino', CAR),
      text('Company code', { ...CAR, asksFor: 'code' }),
    ],
    ...[act('Apply code', CAR), day('14'), act('Done', { ...CALENDAR, ...CAR }), sends('Search')],
    ...[
      opens('Filters'),
      tick('Automatic', FILTER),
      act('Sort by price'),
      act('View deal'),
      act('Price details'),
    ],
  ],
  'a hotel for two nights': [
    ...[text('Destination', CAR), entry('Lisbon', FIELD), day('3'), day('5'), act('Done', CALENDAR)],
    ...[act('Add adult', { ...COUNT, ...CAR }), act('Done', COUNT), sends('Search')],
    ...[tick('Free cancellation'), tick('Breakfast included'), tick('4 stars', FILTER), act('Sort by price')],
    ...[link('Hotel Aurora'), act('See rooms'), act('Room details')],
  ],
  'a train': [
    ...[text('From', CAR), entry('Bern', FIELD), text('To', CAR), entry('Milan', FIELD), act('Swap', CAR)],
    ...[sends('Search'), act('Later connections'), act('Show details'), act('Back to results')],
  ],
  'a table in a restaurant': [
    ...[
      text('Date', by('Find a table')),
      act('Guests', { role: 'combobox', tag: 'select', ...by('Find a table') }, 'select'),
    ],
    ...[sends('Find a table'), link('Trattoria Verde'), opens('Menu')],
    asking('19:30', 'a time can hold the table at once'),
  ],
  'where an order is': [
    ...[
      link('Your orders'),
      act('Open orders', { role: 'tab', isTab: true }),
      act('Show more'),
      link('Track package'),
    ],
    ...[opens('Details')],
  ],
  'the last telephone bill': [
    link('Bills'),
    asking('November 2026', 'a choice that belongs to no search', { role: 'option', tag: 'li' }),
    asking('View bill', 'no list knows what it opens'),
  ],
  'a pair of shoes in a shop': [
    text('Search'),
    act(
      'Search',
      {
        role: 'searchbox',
        tag: 'input',
        form: form({ method: 'get', isReal: true, isSearch: true, submits: ['Go'] }),
      },
      'Enter',
    ),
    ...[
      tick('Size 42', FILTER),
      tick('In stock', FILTER),
      entry('Price low to high'),
      link('Trail shoe two'),
    ],
    ...[opens('Reviews'), link('Next'), act('Compare prices')],
  ],
  'a book in the library': [
    ...[text('Title', CAR), sends('Search'), act('Filter by year'), entry('2026', FILTER), act('Load more')],
    ...[link('The quiet harbour'), act('Availability', { role: 'tab', isTab: true })],
  ],
  'how many points are left': [
    ...[
      link('Points and status'),
      act('Activity', { role: 'tab', isTab: true }),
      act('Show details'),
      act('Show more'),
    ],
  ],
};

test('errands.asked: ten everyday errands on signed-in sites ask only where a press may do more than look', () => {
  let [all, asked] = [0, 0];
  for (const [errand, acts] of Object.entries(ERRANDS))
    for (const a of acts) {
      const facts = control(a.name, { page: page(), isAccount: true, ...a.facts });
      const { class: found, reason } = classify(actOf(a.how), facts, null);
      const goes = found === 'read' || found === 'lookup';
      assert.equal(goes, a.asksFor === undefined, `${errand}: ${a.name} is ${found}, ${reason}`);
      all += 1;
      if (!goes) asked += 1;
    }
  const quiet = Object.values(ERRANDS).filter((acts) => acts.every((a) => a.asksFor === undefined));
  assert.deepEqual([Object.keys(ERRANDS).length, all, asked, quiet.length], [10, 87, 4, 7]);
});
