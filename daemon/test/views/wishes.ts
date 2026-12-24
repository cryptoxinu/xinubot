import type { JsonObject } from '@xinu/proto';

/**
 * Twenty-five wishes, each as a middling model answers it after the guide alone: the right idea, and names from other
 * kits. `then` is what the same model sends once it has read the lesson, where the first try comes back.
 */
export interface Wish {
  wish: string;
  first: JsonObject;
  then?: JsonObject;
  /** Words that must stand on the screen in the end: nothing of the answer was lost on the way. */
  says: string[];
}

const w = (wish: string, first: object, says: string[], then?: object): Wish => ({
  ...{ wish, says, first: first as JsonObject },
  ...(then === undefined ? {} : { then: then as JsonObject }),
});

export const WISHES: readonly Wish[] = [
  w(
    'Compare three phone plans for me',
    {
      title: 'Phone plans',
      lead: 'plans',
      blocks: [
        {
          type: 'table',
          id: 'plans',
          columns: [
            { id: 'name', label: 'Plan' },
            { id: 'price', label: 'Price', type: 'currency', unit: 'EUR' },
            { id: 'data', label: 'Data', type: 'number', unit: 'GB' },
          ],
          rows: [
            { name: 'Basic', price: 9.99, data: 5 },
            { name: 'Plus', price: 14.99, data: 20, pick: true },
            { name: 'Max', price: 24.99, data: 100 },
          ],
          means: 'Enough data for what you use, at the lowest price',
        },
      ],
      actions: [{ id: 'switch', label: 'How do I switch?', ask: 'Tell me how to switch to Plus.' }],
    },
    ['Plus', '14.99', 'Data', 'How do I switch?'],
  ),
  w(
    'What do I have on this week?',
    {
      title: 'This week',
      lead: 'week',
      blocks: [
        {
          type: 'calendar',
          id: 'week',
          events: [
            { title: 'Dentist', start: '2027-03-09T10:00', end: '2027-03-09T10:45' },
            { title: 'Team lunch', start: '2027-03-11T12:30', end: '2027-03-11T13:30' },
            { title: 'Football', date: '2027-03-13', time: '15:00' },
          ],
        },
      ],
    },
    ['Dentist', 'Team lunch', 'Football'],
  ),
  w(
    'How did I sleep this week?',
    {
      title: 'Your sleep',
      lead: 'sleep',
      blocks: [
        {
          type: 'chart',
          id: 'sleep',
          title: 'Hours of sleep',
          kind: 'bar',
          x: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
          series: [{ name: 'Hours', points: [7.1, 6.4, 8, 5.9, 7.5] }],
          unit: 'h',
        },
        { type: 'stat', id: 'avg', label: 'Average', value: { rule: 'average', of: 'sleep' }, unit: 'h' },
      ],
    },
    ['Hours of sleep', '6.98'],
  ),
  w(
    'Make me a packing list for a weekend in the mountains',
    {
      title: 'Packing for the mountains',
      lead: 'pack',
      blocks: [
        {
          type: 'checklist',
          id: 'pack',
          title: 'To pack',
          items: [
            { text: 'Hiking boots', checked: false },
            { text: 'Rain jacket', checked: false, note: 'Rain on Sunday' },
            { text: 'Warm socks', checked: true },
            { text: 'Headlamp', checked: false },
          ],
          aside: { rule: 'progress' },
        },
      ],
    },
    ['Hiking boots', 'Rain on Sunday', '1 of 4'],
  ),
  w(
    'Plan my Saturday in Ghent',
    {
      title: 'Saturday in Ghent',
      lead: 'plan',
      blocks: [
        {
          type: 'timeline',
          id: 'plan',
          events: [
            { time: '09:30', title: 'Breakfast', description: 'At the market' },
            { time: '11:00', title: 'Gravensteen castle', description: 'Tickets 13 EUR' },
            { time: '13:00', title: 'Lunch by the water' },
            { time: '15:00', title: 'Boat tour', description: '40 minutes', state: 'upcoming' },
          ],
        },
        { type: 'text', content: 'All of it is within walking distance.' },
      ],
    },
    ['Gravensteen castle', 'Tickets 13 EUR', 'walking distance'],
  ),
  w(
    'What did I spend in February?',
    {
      title: 'February spending',
      lead: 'total',
      blocks: [
        {
          type: 'stat',
          id: 'total',
          label: 'Total',
          value: { rule: 'sum', block: 'cats', field: 'amount' },
          unit: 'EUR',
        },
        {
          type: 'table',
          id: 'cats',
          columns: [
            { key: 'cat', name: 'Category' },
            { key: 'amount', name: 'Amount', kind: 'money', unit: 'EUR' },
          ],
          rows: [
            { cat: 'Rent', amount: 950 },
            { cat: 'Food', amount: 312.4 },
            { cat: 'Transport', amount: 88 },
          ],
        },
      ],
    },
    ['1,350.40', 'Rent', 'Transport'],
  ),
  w(
    'Quiz me on capitals',
    {
      title: 'Capitals',
      lead: 'quiz',
      blocks: [
        {
          type: 'quiz',
          id: 'quiz',
          questions: [
            { question: 'Capital of Peru?', options: ['Lima', 'Quito', 'La Paz'], answer: 'Lima' },
            {
              question: 'Capital of Australia?',
              options: ['Sydney', 'Canberra', 'Perth'],
              answer: 'Canberra',
              explanation: 'It was built as a compromise.',
            },
          ],
        },
      ],
    },
    ['Capital of Peru?', 'It was built as a compromise.'],
  ),
  w(
    'How long until my flight, and what is left to do?',
    {
      title: 'Before the flight',
      lead: 'days',
      blocks: [
        { type: 'stat', id: 'days', label: 'Until the flight', value: { rule: 'until', date: '2027-03-23' } },
        {
          type: 'list',
          id: 'todo',
          title: 'Left to do',
          rows: [
            { name: 'Check in online', due: '2027-03-22' },
            { name: 'Renew travel insurance', due: '2027-03-15' },
          ],
        },
      ],
    },
    ['12 days', 'Check in online'],
  ),
  w(
    'Which of these used bikes should I look at first?',
    {
      title: 'Used bikes',
      subtitle: 'Within 20 km',
      lead: 'bikes',
      blocks: [
        {
          type: 'list',
          id: 'bikes',
          rows: [
            {
              title: 'Gazelle city bike',
              price: '240 EUR',
              description: 'New tyres, 8 km away',
              highlight: true,
            },
            { title: 'Koga touring', price: '420 EUR', description: 'Needs a chain, 15 km away' },
            { title: 'Batavus', price: '180 EUR', description: 'Rust on the frame, 4 km away' },
          ],
          means: 'Ready to ride',
        },
      ],
      actions: [
        { id: 'write', label: 'Write to the seller', does: { ask: 'Draft a message to the seller.' } },
      ],
    },
    ['240 EUR', 'Rust on the frame', 'Within 20 km'],
  ),
  w(
    'Wie viel haben wir für die Reise schon ausgegeben?',
    {
      title: 'Reisekosten',
      lead: 'summe',
      blocks: [
        { type: 'stat', id: 'summe', label: 'Bisher', value: { rule: 'total', of: 'kosten.betrag' } },
        {
          type: 'table',
          id: 'kosten',
          columns: [
            { key: 'was', header: 'Was' },
            { key: 'betrag', header: 'Betrag', kind: 'money', unit: 'EUR' },
          ],
          rows: [
            { was: 'Zug', betrag: '148,60' },
            { was: 'Hotel', betrag: '1.240,00' },
            { was: 'Essen', betrag: '96,40' },
          ],
        },
      ],
    },
    ['1,485 EUR', 'Zug'],
  ),
  w(
    'Track my running for the marathon',
    {
      title: 'Marathon training',
      lead: 'done',
      blocks: [
        {
          type: 'progress',
          id: 'done',
          label: 'This month',
          value: { rule: 'sum', of: 'runs.km' },
          target: 120,
          unit: 'km',
        },
        {
          type: 'list',
          id: 'runs',
          title: 'Runs',
          rows: [
            { title: 'Easy run', date: '2027-03-02', km: 8 },
            { title: 'Intervals', date: '2027-03-05', km: 6.5 },
            { title: 'Long run', date: '2027-03-07', km: 21 },
          ],
        },
        { type: 'calendar', id: 'cal', kind: 'month', rows: 'runs', field: 'km' },
      ],
    },
    ['35.5', 'Long run'],
  ),
  w(
    'What can I cook with what is in the fridge?',
    {
      title: 'Dinner tonight',
      lead: 'recipe',
      blocks: [
        {
          type: 'list',
          id: 'recipe',
          title: 'Ideas',
          rows: [
            { title: 'Frittata', subtitle: '20 minutes', icon: '🍳' },
            { title: 'Lentil soup', subtitle: '35 minutes', icon: '🍲' },
          ],
        },
        {
          type: 'buttons',
          id: 'go',
          buttons: [{ label: 'Give me the frittata recipe', ask: 'Write the frittata recipe.' }],
        },
      ],
    },
    ['Frittata', '20 minutes', 'Give me the frittata recipe'],
  ),
  w(
    'How is the house renovation going?',
    {
      title: 'Renovation',
      lead: 'steps',
      blocks: [
        {
          type: 'timeline',
          id: 'steps',
          events: [
            { date: '2027-02-01', title: 'Old kitchen out', status: 'completed' },
            { date: '2027-02-20', title: 'New pipes', status: 'completed' },
            { date: '2027-03-11', title: 'Tiles', status: 'in progress', note: 'Two days late' },
            { date: '2027-03-25', title: 'Cupboards', status: 'planned' },
          ],
        },
        {
          type: 'columns',
          id: 'sums',
          blocks: [
            { type: 'stat', label: 'Budget', value: 18000, unit: 'EUR', id: 'budget' },
            { type: 'stat', label: 'Paid', value: 11200, unit: 'EUR', id: 'paid' },
            { type: 'stat', label: 'Left', value: { rule: 'left', a: 'budget', b: 'paid' }, id: 'rest' },
          ],
        },
      ],
    },
    ['Two days late', '6,800 EUR', 'Tiles'],
  ),
  w(
    'Help me choose a name for the cat',
    {
      title: 'A name for the cat',
      lead: 'names',
      blocks: [
        {
          type: 'choice',
          id: 'names',
          label: 'Which do you like?',
          options: ['Miso', 'Olive', 'Pixel', 'Bean'],
          multiple: true,
        },
        {
          type: 'button',
          label: 'More like these',
          does: { ask: 'Suggest more names like the chosen ones.' },
        },
      ],
    },
    ['Miso', 'More like these'],
  ),
  w(
    'How much can I put aside each month for a 3000 euro trip?',
    {
      title: 'Saving for the trip',
      lead: 'each',
      blocks: [
        {
          type: 'stat',
          id: 'each',
          label: 'Each month',
          value: { rule: 'per', a: '3000 EUR', b: 'months' },
        },
        {
          type: 'slider',
          id: 'months',
          label: 'Months',
          min: 3,
          max: 24,
          step: 1,
          default: 10,
          unit: 'months',
        },
      ],
    },
    ['300 EUR'],
  ),
  w(
    'Show me my portfolio against the index this year',
    {
      title: 'Portfolio',
      lead: 'chart',
      blocks: [
        {
          type: 'line',
          id: 'chart',
          title: 'Since January',
          data: [
            { x: '2027-01-01', y: 100 },
            { x: '2027-02-01', y: 104 },
            { x: '2027-03-01', y: 101 },
          ],
        },
        { type: 'text', kind: 'note', text: 'Without fees and tax.' },
      ],
    },
    ['Since January', 'Without fees and tax.'],
  ),
  w(
    'Which chores are whose this week?',
    {
      title: 'Chores',
      lead: 'chores',
      blocks: [
        {
          type: 'table',
          id: 'chores',
          columns: ['Chore', 'Who', 'Done'],
          rows: [
            ['Bins', 'Kim', true],
            ['Bathroom', 'Tam', false],
            ['Shopping', 'Noor', false],
          ],
        },
        {
          type: 'stat',
          id: 'open',
          label: 'Open',
          value: { rule: 'count', of: 'chores', where: { Done: false } },
        },
      ],
    },
    ['Bathroom', 'Noor', '2'],
  ),
  w(
    'What is the weather for our hike?',
    {
      title: 'Hike on Sunday',
      lead: 'rain',
      blocks: [
        {
          type: 'stat',
          id: 'rain',
          label: 'Chance of rain',
          value: '60%',
          description: 'Mostly after 14:00',
        },
        {
          type: 'chart',
          id: 'temp',
          title: 'Temperature',
          kind: 'line',
          labels: ['08:00', '11:00', '14:00', '17:00'],
          values: [4, 8, 9, 6],
          unit: '°C',
        },
        { type: 'warning', text: 'Wind up to 60 km/h on the ridge.' },
      ],
    },
    ['60%', 'Mostly after 14:00', 'Wind up to 60 km/h'],
  ),
  w(
    'Remind me what we agreed with the landlord',
    {
      title: 'What we agreed',
      lead: 'terms',
      blocks: [
        {
          type: 'section',
          title: 'Agreed on 2 March',
          items: [
            { type: 'text', id: 'terms', text: 'The boiler is replaced by the end of April, at their cost.' },
            { type: 'text', text: 'Rent stays the same until 2028.' },
          ],
        },
        { type: 'text', kind: 'warning', text: 'Nothing of it is in writing yet.' },
      ],
      actions: [{ label: 'Draft the letter', does: 'Draft a letter that confirms this.' }],
    },
    ['boiler', 'Rent stays the same', 'Draft the letter'],
  ),
  w(
    'Compare the two job offers',
    {
      title: 'Two offers',
      lead: 'offers',
      blocks: [
        {
          type: 'table',
          id: 'offers',
          columns: [
            { key: 'fact', title: '' },
            { key: 'north', title: 'Northlight' },
            { key: 'harbour', title: 'Harbour Labs' },
          ],
          rows: [
            { cells: { fact: 'Salary', north: '62,000 EUR', harbour: '58,500 EUR' } },
            { cells: { fact: 'Days at home', north: 2, harbour: 4 } },
            { cells: { fact: 'Holiday', north: '28 days', harbour: '30 days' } },
          ],
          color: 'blue',
        },
      ],
    },
    ['62,000 EUR', 'Harbour Labs', '30 days'],
  ),
  w(
    'Keep an eye on my tomatoes',
    {
      title: 'Tomatoes',
      lead: 'log',
      blocks: [
        {
          type: 'list',
          id: 'log',
          title: 'Log',
          rows: [
            { title: 'Watered', at: '2027-03-10', amount: '2 l' },
            { title: 'First flowers', at: '2027-03-08' },
            { title: 'Repotted', at: '2027-02-20', pot: '12 l', soil: 'peat free' },
          ],
        },
        { type: 'stat', id: 'last', label: 'Last watered', value: { rule: 'latest', of: 'log.at' } },
      ],
    },
    ['Watered', 'Repotted', 'peat free'],
    {
      title: 'Tomatoes',
      lead: 'log',
      blocks: [
        {
          type: 'list',
          id: 'log',
          title: 'Log',
          rows: [
            { title: 'Watered', at: '2027-03-10', end: '2 l' },
            { title: 'First flowers', at: '2027-03-08' },
            { title: 'Repotted', at: '2027-02-20', detail: 'Pot of 12 l, soil peat free' },
          ],
        },
        { type: 'stat', id: 'last', label: 'Last entry', value: { rule: 'last', of: 'log', show: 'at' } },
      ],
    },
  ),
  w(
    'Split the dinner bill between four of us',
    {
      title: 'The dinner',
      lead: 'each',
      blocks: [
        { type: 'stat', id: 'each', label: 'Each', value: { rule: 'per', a: '168 EUR', b: 'people' } },
        { type: 'stepper', id: 'people', label: 'People', min: 1, max: 10, value: 4 },
        { type: 'text', text: 'The bill was 168 EUR with the tip.' },
      ],
      actions: [{ id: 'send', label: 'Send the request', does: { ask: 'Ask the others for their part.' } }],
    },
    ['42 EUR', 'Ask'],
  ),
  w(
    'Give me an overview of my subscriptions',
    {
      title: 'Subscriptions',
      lead: 'sum',
      blocks: [
        { type: 'stat', id: 'sum', label: 'Per month', value: 47.97, unit: 'EUR' },
        {
          type: 'list',
          id: 'subs',
          title: 'Subscriptions',
          unit: 'EUR',
          rows: [
            { title: 'Films', price: 15.99, renews: '2027-03-20' },
            { title: 'Music', price: 10.99, renews: '2027-03-14' },
            { title: 'Storage', price: 2.99, renews: '2027-04-01' },
            { title: 'Paper', price: 18, renews: '2027-03-31' },
          ],
        },
      ],
    },
    ['47.97', 'Films', '18'],
    {
      title: 'Subscriptions',
      lead: 'sum',
      blocks: [
        { type: 'stat', id: 'sum', label: 'Per month', value: { rule: 'sum', of: 'subs.end' }, unit: 'EUR' },
        {
          type: 'list',
          id: 'subs',
          title: 'Subscriptions',
          unit: 'EUR',
          rows: [
            { title: 'Films', end: 15.99, detail: 'Renews on 20 March' },
            { title: 'Music', end: 10.99, detail: 'Renews on 14 March' },
            { title: 'Storage', end: 2.99, detail: 'Renews on 1 April' },
            { title: 'Paper', end: 18, detail: 'Renews on 31 March' },
          ],
        },
      ],
    },
  ),
  w(
    'Who is coming to the party?',
    {
      title: 'The party',
      lead: 'guests',
      blocks: [
        {
          type: 'list',
          id: 'guests',
          title: 'Guests',
          rows: [
            { name: 'Kim', status: 'coming', bringing: 'Salad' },
            { name: 'Tam', status: 'coming', bringing: 'Drinks' },
            { name: 'Rui', status: 'no answer' },
          ],
        },
        {
          type: 'stat',
          id: 'yes',
          label: 'Coming',
          value: { rule: 'count', of: 'guests', where: { field: 'status', equals: 'coming' } },
        },
      ],
    },
    ['Kim', 'no answer', 'Drinks'],
    {
      title: 'The party',
      lead: 'guests',
      blocks: [
        {
          type: 'list',
          id: 'guests',
          title: 'Guests',
          rows: [
            { title: 'Kim', tag: 'coming', detail: 'Brings salad' },
            { title: 'Tam', tag: 'coming', detail: 'Drinks' },
            { title: 'Rui', tag: 'no answer' },
          ],
        },
        {
          type: 'stat',
          id: 'yes',
          label: 'Coming',
          value: { rule: 'count', of: 'guests', where: { field: 'tag', is: 'coming' } },
        },
      ],
    },
  ),
  w(
    'Teach me three chords',
    {
      title: 'Three chords',
      lead: 'tabs',
      blocks: [
        {
          type: 'tabs',
          id: 'tabs',
          tabs: [
            { label: 'G', content: [{ type: 'text', text: 'Fingers on strings 6, 5 and 1.' }] },
            { label: 'C', content: [{ type: 'text', text: 'Fingers on strings 5, 4 and 2.' }] },
            { label: 'D', content: [{ type: 'text', text: 'Fingers on strings 3, 2 and 1.' }] },
          ],
        },
        { type: 'timer', id: 'practice', label: 'Practise', duration: 300 },
      ],
    },
    ['Fingers on strings 5, 4 and 2.', 'Practise'],
  ),
];
