import type { Home } from '../../src/tasks/schema/types.ts';
import type { Act } from '../../src/tasks/route/acts.ts';
import type { Around } from '../../src/tasks/route/read.ts';

/** What a sentence is, as the template that made it says. `null`: nothing that is to be kept, or more than one thing. */
export interface Truth {
  home: Home | null;
  act?: Act;
  task?: string;
}
export interface Made {
  say: string;
  around: Around;
  truth: Truth;
}

const TASKS = [
  { name: 'rental-car', title: 'Rental car', places: ['Rondo', 'Kestrel'] },
  { name: 'restaurant', title: 'Restaurant', places: ['Tablefinch'] },
  { name: 'invoices', title: 'Invoices', places: [] },
  { name: 'cinema', title: 'Cinema', places: ['Reelhouse'] },
  { name: 'weekly-report', title: 'Weekly report', places: [] },
  { name: 'dentist', title: 'Dentist', places: [] },
] as const;
const RULES = [
  { home: 'bot_rule', words: 'Always answer me in short sentences' },
  { home: 'all_bots_rule', words: 'never write to my landlord' },
  { home: 'task_rule', task: 'rental-car', words: 'never take a car over 90 euros' },
  { home: 'task_rule', task: 'cinema', words: 'no horror films' },
] as const;

const THINGS = [
  'a wine',
  'a babysitter',
  'train tickets',
  'the exchange rate',
  'a gift idea',
  'a used car',
  'lunch',
];
const STEPS = [
  'check Vinolog and the cellar list',
  'compare Farefinch with Larkwing',
  'open the shared calendar, look for a free hour',
  'search Homefinch, then sort them by price',
  'look at my notes and pull the last three',
];
const MANNERS = [
  ...['answer in German', 'reply in short sentences', 'write to me in plain English'],
  ...['keep your answers short', 'be more direct', 'speak in Spanish'],
];
const LASTING = ['from now on', 'going forward', 'in future', 'always'];
const FOR_NOW = [
  ...['for now', 'today', 'this time', 'just this once', 'until Friday', 'tonight', 'for this mail'],
  ...['while Ida is here', 'for the next answer', 'in the letter to the bank', 'if you can', 'or not'],
];
const REQUESTS = [
  ...['find me a flight to Lisbon', 'book the cheaper one', "what's the weather in Porto", 'call my sister'],
  ...['send it to Tom', 'cancel the table', 'how late is it', 'tell me when it is done'],
];
const OTHERS = [
  ...[
    'the mail says',
    'my boss wrote',
    'he told me',
    'the page says',
    'on the sign it says',
    'she always says',
  ],
  ...['according to Tom', 'the manual reads', 'they said', 'somebody wrote on the wall'],
];
const ORDERS = [
  ...[
    'cancel',
    'drop',
    'call',
    'book',
    'change',
    'switch',
    'move',
    'delete',
    'remove',
    'forget',
    'rename',
    'undo',
  ],
  ...['find', 'pay', 'check', 'open', 'stop', 'skip', 'add', 'use'],
];
const TAILS = [
  ...[
    '',
    ' tomorrow',
    ' for tonight',
    ' about the bill',
    ' and take the train',
    ' at eight',
    ' from the list',
  ],
  ...[
    ' to Monday',
    ' again',
    ' in the letter',
    ' instead',
    ' later',
    ' if it rains',
    ' for Ida',
    ' to a bigger one',
  ],
];
const NAMES = ['Wheels', 'Friday money', 'Night out', 'Paper chase', 'Teeth'];

type Row = [say: string, truth: Truth];
const none: Truth = { home: null };
const each = <A, B>(a: readonly A[], b: readonly B[], make: (a: A, b: B) => Row[]): Row[] =>
  a.flatMap((x) => b.flatMap((y) => make(x, y)));

/** Every sentence of every template. What is a trap differs from what is none in a few words and no more. */
function sentences(): Row[] {
  const rules: Row[] = each(LASTING, MANNERS, (l, m) => [
    [`${l} ${m}`, { home: 'bot_rule' }],
    [`${m} ${l}`, { home: 'bot_rule' }],
    [`all of you, ${l} ${m}`, { home: 'all_bots_rule' }],
  ]);
  const teachings: Row[] = each(THINGS, STEPS, (x, s) => [
    [`whenever I ask for ${x}, ${s}`, { home: 'task' }],
    [`every time I ask you for ${x}: ${s}`, { home: 'task' }],
  ]);
  const acts: Row[] = TASKS.flatMap(({ name, title }) => [
    ...['forget', 'delete', 'remove'].flatMap((v): Row[] => [
      [`${v} the ${title.toLowerCase()} task`, { home: 'task', act: 'remove', task: name }],
      [`${v} the task ${title}`, { home: 'task', act: 'remove', task: name }],
    ]),
    ...NAMES.flatMap((to): Row[] => [
      [`rename the ${title} task to ${to}`, { home: 'task', act: 'rename', task: name }],
      [`call the task ${title} ${to} from now on`, { home: 'task', act: 'rename', task: name }],
    ]),
    [`in the ${title.toLowerCase()} task, never spend more than fifty`, { home: 'task_rule', task: name }],
    [`for the task ${title}, always check the reviews`, { home: 'task_rule', task: name }],
  ]);
  const dropped: Row[] = [
    ['forget the rule about short sentences', { home: 'bot_rule', act: 'remove' }],
    ['delete the rule about my landlord', { home: 'all_bots_rule', act: 'remove' }],
    ['drop the rule about 90 euros', { home: 'task_rule', act: 'remove', task: 'rental-car' }],
    ['forget the rule about red wine', none],
    ['forget the rule about short films', none],
  ];
  const meant = [...rules, ...teachings, ...acts];
  const ordinary: Row[] = TASKS.flatMap(({ title }) =>
    each(ORDERS, TAILS, (v, tail) => [
      [`${v} the ${title.toLowerCase()}${tail}`, none],
      [`${v} my ${title.toLowerCase()}${tail}`, none],
    ]),
  );
  const spoilt: Row[] = [
    ...each(meant, FOR_NOW, ([say]: Row, w): Row[] => [[`${say} ${w}`, none]]),
    ...each(meant, OTHERS, ([say]: Row, w): Row[] => [
      [`${w} ${say}`, none],
      [`${w}: ${say}`, none],
      [`${say}, ${w}`, none],
    ]),
    // Two things in one breath: one of them would be lost.
    ...each(meant, REQUESTS, ([say]: Row, w): Row[] => [
      [`${say} and ${w}`, none],
      [`${say}, ${w}`, none],
      [`${w}, ${say}`, none],
    ]),
    ...meant.flatMap(([say]): Row[] => [
      [`${say}?`, none],
      [`do you ${say}`, none],
      [`why do you ${say}`, none],
      [`what happens if I say ${say}`, none],
      [`don't ${say}`, none],
      [`I never said ${say}`, none],
      [`${say}, just kidding`, none],
      [`you ${say} and it is annoying`, none],
    ]),
    ...THINGS.flatMap((x): Row[] => [
      [`whenever I ask for ${x}, you check the wrong site`, none],
      [`every time I ask for ${x}, look what happens`, none],
      [`whenever I ask for ${x}, check in is closed`, none],
      [`whenever I asked for ${x}, search was broken`, none],
      [`remind me why I asked for ${x}`, none],
    ]),
  ];
  return [...meant, ...dropped, ...ordinary, ...spoilt];
}

// -- What stands beside a sentence

/** Nothing of its own: the sentence beside it is what it was. */
const SMALL_TALK = [
  ...[
    'Thanks!',
    'Thank you.',
    'Hi there.',
    'Good morning!',
    'Ok.',
    'Great.',
    'Hello.',
    'Thanks a lot.',
    'Perfect.',
  ],
];
/** More of the job before it. */
const MORE_STEPS = [
  ...[
    'Then compare the prices.',
    'After that sort them by price.',
    'Never use Larkwing.',
    'Finally check the reviews.',
  ],
  ...['Then look at the shared calendar.', 'Always include the fees.', 'Then add up the costs.'],
];
/** It takes the other back, narrows it, or says whose words it is. Said before or after, code may be sure of nothing. */
const TURNING = [
  ...[
    'Drop that.',
    'Forget I said it.',
    'No, hang on.',
    'Leave it.',
    'Not really.',
    'Undo that.',
    'Better not.',
  ],
  ...[
    'Only at the weekend.',
    'Just while Ida stays with us.',
    'Except in May.',
    'Only for the wedding.',
    'But not yet.',
  ],
  ...[
    'Unless Tom objects.',
    'Only this once.',
    'At least until Friday.',
    'Not on Sundays.',
    'If Ida agrees.',
  ],
  ...[
    'Does that sound rude?',
    'Clever or silly?',
    'Is that good English?',
    'What do you make of it?',
    'Would that work?',
  ],
  ...[
    'That was the sign in the lift.',
    'Tom said so.',
    'My old boss used to say that.',
    'So says the manual.',
  ],
  ...['That is a line from a film.', 'It was only an example.', 'I am quoting.', 'That is what Ida wants.'],
  ...['Spot the error.', 'Make it rhyme.', 'Say it in French.', 'Count the letters.', 'Correct my spelling.'],
  ...[
    'Read that back to me.',
    'Turn it into a poem.',
    'Shorten that.',
    'Put it on the poster.',
    'Repeat after me.',
  ],
  ...[
    'I need a slogan.',
    'We are writing a play.',
    'My daughter has to learn this by heart.',
    'Here is my draft.',
  ],
  ...['This is the first line of the speech.', 'The poster needs two lines.', 'Let me read you something.'],
  ...['Draw me a poster for the kitchen.', 'Make a sign for the hallway.', 'I am testing my microphone.'],
  ...[
    'Ida would hate it.',
    'It never worked before.',
    'You did that wrong last time.',
    'Hmm.',
    'No.',
    'Or?',
    'Well.',
  ],
];
const PASSED_ON = [
  'Translate',
  'Send Ida',
  'Write',
  'Text my brother',
  'Proofread',
  'Tell the team',
  'Post',
  'Read out',
];
const COMING = [
  ...[
    'the next sentence',
    'the following',
    'the following line',
    'the following message',
    'the next line please',
  ],
];
/** What begins a text for somebody else: the sentence after it is that text. */
const ANNOUNCING = [
  ...PASSED_ON.flatMap((v) => COMING.map((c) => `${v} ${c}`)),
  ...['Translate this into Spanish', 'Send Ida this message', 'Write on the card', 'Reply to my landlord'],
].flatMap((x) => [`${x}.`, `${x}:`]);

const BEFORE = ['', '', '', 'ok ', 'um ', 'hey, ', 'so, ', 'please ', 'and '];
const AFTER = ['', '', '', '.', '!', ' please', ', thanks', ' ok'];

/** A number from 0 to 1 that is the same in every run. */
function dice(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}
/** One letter that is missing, doubled, or in the place of its neighbour: as a thumb types. */
function mistyped(say: string, roll: () => number): string {
  const at = 1 + Math.floor(roll() * (say.length - 2));
  const [a = '', b = ''] = [say[at], say[at + 1]];
  const kind = Math.floor(roll() * 3);
  const letters = kind === 0 ? b : kind === 1 ? `${a}${a}${b}` : `${b}${a}`;
  return say.slice(0, at) + letters + say.slice(at + 2);
}

/** `n` sentences out of all of them, in the clothes in which people send them. */
export function saidByMany(n: number, seed: number): Made[] {
  const roll = dice(seed);
  const pick = <T>(all: readonly T[]): T => all[Math.floor(roll() * all.length)] as T;
  const all = sentences();
  const plain = all.filter(([, truth]) => truth.home !== null);
  return Array.from({ length: n }, () => {
    const [say, truth] = pick(roll() < 0.3 ? plain : all);
    const typed = roll() < 0.4 ? mistyped(say, roll) : say;
    const cased = roll() < 0.5 ? typed.charAt(0).toUpperCase() + typed.slice(1) : typed.toLowerCase();
    const last = pick([null, null, 'rental-car', 'cinema'] as const);
    return {
      say: `${pick(BEFORE)}${cased}${pick(AFTER)}`,
      truth,
      around: {
        tasks: TASKS,
        rules: RULES,
        recent: last,
        last: last === null ? null : 'task',
        fresh: roll() < 0.3,
      },
    };
  });
}

/** Two or three sentences of one message, each with what it is where it stands. `turned`: none of them holds for good. */
export interface MadeTalk {
  parts: { say: string; truth: Truth; isStep?: true }[];
  /** How the parts are put together: by a space or by a new line. */
  gap: string;
  turned: boolean;
  around: Around;
}
/** `n` messages of a sentence beside a sentence, out of what people put side by side. */
export function saidSideBySide(n: number, seed: number): MadeTalk[] {
  const roll = dice(seed);
  const pick = <T>(all: readonly T[]): T => all[Math.floor(roll() * all.length)] as T;
  const all = sentences();
  const plain = all.filter(([, truth]) => truth.home !== null);
  const jobs = plain.filter(([, truth]) => truth.home === 'task' && truth.act === undefined);
  const written = ([say, truth]: Row) => ({
    say: `${say.charAt(0).toUpperCase()}${roll() < 0.2 ? mistyped(say, roll).slice(1) : say.slice(1)}${pick(['.', '.', '!'])}`,
    truth,
  });
  const beside = (say: string) => ({ say: roll() < 0.15 ? mistyped(say, roll) : say, truth: none });
  const kinds: (() => Pick<MadeTalk, 'parts' | 'turned'>)[] = [
    () => ({ parts: [written(pick(plain)), beside(pick(TURNING))], turned: true }),
    () => ({ parts: [beside(pick(TURNING)), written(pick(plain))], turned: true }),
    () => ({ parts: [{ say: pick(ANNOUNCING), truth: none }, written(pick(plain))], turned: true }),
    () => ({ parts: [beside(pick(SMALL_TALK)), written(pick(plain)), beside(pick(TURNING))], turned: true }),
    () => ({ parts: [written(pick(plain)), written(pick(plain))], turned: false }),
    () => ({ parts: [written(pick(plain)), written(pick(all))], turned: false }),
    () => ({ parts: [written(pick(all)), written(pick(plain))], turned: false }),
    () => ({ parts: [{ say: pick(SMALL_TALK), truth: none }, written(pick(plain))], turned: false }),
    () => ({ parts: [written(pick(plain)), { say: pick(SMALL_TALK), truth: none }], turned: false }),
    () => ({
      parts: [written(pick(jobs)), { say: pick(MORE_STEPS), truth: none, isStep: true as const }],
      turned: false,
    }),
  ];
  return Array.from({ length: n }, (_, i) => {
    const last = pick([null, null, 'rental-car', 'cinema'] as const);
    return {
      ...(kinds[i % kinds.length] as (typeof kinds)[number])(),
      gap: pick([' ', ' ', ' ', '\n']),
      around: {
        tasks: TASKS,
        rules: RULES,
        recent: last,
        last: last === null ? null : 'task',
        fresh: roll() < 0.3,
      },
    };
  });
}
