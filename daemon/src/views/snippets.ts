import type { JsonObject } from '@xinu/proto';

/** One short block of each kind that is right as it stands, for the answer to a fault. */
export const SNIPPETS: Readonly<Record<string, JsonObject>> = {
  text: {
    type: 'text',
    id: 'why',
    strong: 'Why these.',
    text: 'You said you would rather sleep than watch.',
  },
  stat: {
    ...{ type: 'stat', id: 'spent', label: 'Spent', unit: 'EUR' },
    value: { rule: 'sum', of: { block: 'shops', field: 'cost' } },
  },
  chart: {
    ...{ type: 'chart', id: 'sleep', title: 'Sleep', kind: 'bars', unit: 'h' },
    ...{ x: ['Mon', 'Tue', 'Wed'], series: [{ name: 'Hours slept', values: [7.2, null, 5.4] }] },
    ...{ pick: ['Wed'], means: 'A night before a headache' },
  },
  list: {
    ...{ type: 'list', id: 'shops', title: 'By shop', unit: 'EUR' },
    rows: [
      { id: 'a', title: 'Bakery', detail: 'Bread, twice', end: 11.4, cells: { cost: 11.4 } },
      { id: 'b', title: 'Market', end: 30, cells: { cost: 30 } },
    ],
  },
  table: {
    ...{ type: 'table', id: 'ferries', sort: 'price' },
    columns: [
      { key: 'line', title: 'Line' },
      { key: 'price', title: 'Price', kind: 'money', unit: 'EUR', decides: true },
    ],
    rows: [{ cells: { line: 'Northlink', price: 84 } }, { cells: { line: 'Seaway', price: 96 } }],
  },
  timeline: {
    ...{ type: 'timeline', id: 'plan' },
    events: [
      { at: '2027-03-12T07:10', title: 'Flight', state: 'done', leg: '25 minutes by car' },
      { at: '2027-03-12T11:00', title: 'Hotel', detail: 'Bags only', state: 'next' },
    ],
  },
  calendar: {
    ...{ type: 'calendar', id: 'week', kind: 'week', from: '2027-03-08', to: '2027-03-14' },
    events: [{ at: '2027-03-11T10:00', until: '2027-03-11T10:30', title: 'Stand-up' }],
  },
  board: {
    ...{ type: 'board', id: 'tiers' },
    lanes: [
      { id: 's', title: 'S', letter: 'S', tokens: [{ id: 'lupa', title: 'Lupa', cells: { visits: 6 } }] },
    ],
  },
  media: {
    ...{ type: 'media', id: 'photo', kind: 'one' },
    pictures: [{ blob: '7a'.repeat(32), caption: 'After the second fold', alt: 'Dough in a bowl' }],
  },
  map: {
    ...{ type: 'map', id: 'stops', route: true },
    stops: [
      { title: 'Airport', lat: 38.774, lon: -9.134, state: 'done' },
      { title: 'Hotel', place: 'Largo Example 1, Lisbon' },
    ],
  },
  tree: {
    ...{ type: 'tree', id: 'cup', kind: 'cup' },
    nodes: [
      {
        id: 'semi',
        round: 'Semi-final',
        to: 'final',
        sides: [
          { title: 'Kim', score: 3, won: true },
          { title: 'Tam', score: 1 },
        ],
      },
      { id: 'final', round: 'Final', sides: [{ title: 'Kim' }] },
    ],
  },
  drawing: {
    ...{ type: 'drawing', id: 'room' },
    shapes: [
      { kind: 'room', x: 1, y: 1, w: 98, h: 98 },
      { id: 'kim', kind: 'seat', x: 50, y: 28, title: 'Kim' },
    ],
  },
  choice: {
    ...{ type: 'choice', id: 'before', kind: 'chips', label: 'What came before', many: true },
    ...{
      options: [
        { id: 'short', title: 'Short night' },
        { id: 'stress', title: 'Stress' },
      ],
      value: ['short'],
    },
  },
  slider: { type: 'slider', id: 'bad', label: 'How bad', min: 0, max: 10, step: 1, value: 6, unit: 'of 10' },
  stepper: { type: 'stepper', id: 'people', label: 'People', min: 1, max: 12, value: 4 },
  picker: {
    ...{ type: 'picker', id: 'room', label: 'Room', kind: 'one', value: 'hall' },
    options: [
      { id: 'hall', title: 'Hall' },
      { id: 'attic', title: 'Attic' },
    ],
  },
  field: { type: 'field', id: 'note', label: 'Anything else', lines: 'few' },
  button: { type: 'button', id: 'go', action: 'plan' },
  timer: { type: 'timer', id: 'fold', label: 'until the third fold', seconds: 2400 },
  section: { type: 'section', id: 'form', title: 'What matters', blocks: ['price', 'quiet'] },
  columns: { type: 'columns', id: 'sums', blocks: ['spent', 'best'] },
  tabs: {
    ...{ type: 'tabs', id: 'parts' },
    tabs: [
      { title: 'Plan', blocks: ['plan'] },
      { title: 'Costs', blocks: ['paid', 'where'] },
    ],
  },
  strip: { type: 'strip', id: 'more', blocks: ['photo', 'week'] },
};

/** An action, for a fault in one. */
export const ACTION: JsonObject = {
  ...{ id: 'plan', label: 'Plan my day', role: 'soft' },
  does: { ask: 'Plan my day around these.' },
};

/** One right part of a block, for a fault that lies in it. */
export const EXAMPLES_OF: Readonly<Record<string, JsonObject>> = {
  Action: ACTION,
  Column: { key: 'price', title: 'Price', kind: 'money', unit: 'EUR' },
  TableRow: { id: 'alto', cells: { name: 'Alto', price: 11200 }, tag: 'new' },
  ListRow: { id: 'a', title: 'Bakery', detail: 'Bread, twice', end: 11.4, at: '2027-03-11', tag: 'food' },
  TimelineEvent: { at: '2027-03-12T07:10', title: 'Flight', detail: 'Bags only', state: 'done' },
  CalendarEvent: { at: '2027-03-11T10:00', until: '2027-03-11T10:30', title: 'Stand-up' },
  Series: { name: 'Hours slept', values: [7.2, null, 5.4] },
  Question: { title: 'Capital of Peru?', options: ['Lima', 'Quito'], right: 'Lima' },
  Worked: { rule: 'sum', of: { block: 'shops', field: 'cost' } },
  Filter: { field: 'done', is: false },
};
