import { DICTATED, LANGUAGE, PARAPHRASE, type Pair } from './pairs.ts';
import { PREDICATES, type Predicate } from './predicates.ts';
import { Rng } from './rng.ts';

export type Kind = 'fact' | 'note' | 'journal' | 'message' | 'mail' | 'row';
export type Origin = 'owner' | 'imported' | 'agent' | 'untrusted';
export interface Item {
  id: string;
  kind: Kind;
  /** `owner`, `space:work`, `space:personal`, `bot:<bot>@<space>`. */
  scope: string;
  subject: string;
  predicate: string;
  heading: string;
  /** The value of a fact, else the text. */
  text: string;
  /** ISO day on which it was said or became true. */
  at: string;
  validTo: string;
  origin: Origin;
}
export type Category =
  | 'direct'
  | 'nickname'
  | 'paraphrase'
  | 'paraphrase_named'
  | 'exact'
  | 'dates'
  | 'changed'
  | 'contradiction'
  | 'two_spaces'
  | 'sheet_row'
  | 'mail'
  | 'dictated'
  | 'language'
  | 'near_duplicate'
  | 'no_answer';
export interface Question {
  id: string;
  category: Category;
  split: 'tune' | 'held';
  space: 'work' | 'personal';
  text: string;
  /** Any one of these answers it. Empty: the answer is not stored. */
  evidence: string[];
  /** Items that state a value that no longer holds, or that a stronger source contradicts. */
  stale: string[];
  /** Look-alikes in a scope that this question may not read. */
  foreign: string[];
}
export interface Person {
  name: string;
  first: string;
  last: string;
  nick: string;
  space: 'work' | 'personal';
}
export interface World {
  items: Item[];
  questions: Question[];
  people: Person[];
}

/** The day on which every question is asked. */
export const TODAY = '2026-12-15';
const PER_CATEGORY = 36;
const TUNED = 12;

const FIRST: [string, string][] = [
  ['Elizabeth', 'Lizzie'],
  ['Alexander', 'Sandy'],
  ['Margaret', 'Peggy'],
  ['Theodore', 'Teddy'],
  ['Katarina', 'Kaja'],
  ['Frederick', 'Fritz'],
  ['Josephine', 'Posy'],
  ['Bartholomew', 'Barty'],
  ['Wilhelmina', 'Mina'],
  ['Archibald', 'Archie'],
  ['Henrietta', 'Etta'],
  ['Sebastian', 'Bas'],
  ['Philomena', 'Mena'],
  ['Leopold', 'Poldi'],
  ['Gwendolyn', 'Wendy'],
  ['Reginald', 'Reggie'],
  ['Francesca', 'Chicca'],
  ['Montgomery', 'Monty'],
  ['Augustina', 'Gussie'],
  ['Ferdinand', 'Nando'],
  ['Rosalind', 'Roz'],
  ['Cornelius', 'Neel'],
  ['Dorothea', 'Dot'],
  ['Maximilian', 'Max'],
  ['Seraphina', 'Fina'],
  ['Ignatius', 'Iggy'],
  ['Persephone', 'Persy'],
  ['Mordecai', 'Mordy'],
  ['Annelise', 'Anni'],
  ['Thaddeus', 'Thad'],
];
const LAST = [
  'Brandt',
  'Okonkwo',
  'Reyes',
  'Lindgren',
  'Petrov',
  'Castellan',
  'Wainwright',
  'Moreau',
  'Achterberg',
  'Dunmore',
  'Fairweather',
  'Galloway',
  'Hollis',
  'Iversen',
  'Jankowski',
  'Kerr',
  'Lockhart',
  'Mbeki',
  'Nakamura',
  'Ostrander',
  'Pemberton',
  'Quigley',
  'Rasmussen',
  'Sorrel',
  'Thackeray',
  'Ueda',
  'Vasquez',
  'Whitlock',
  'Yarrow',
  'Zeller',
];
const VENDOR = [
  'Norrbo',
  'Papermill',
  'Hexa Hosting',
  'Corner Garage',
  'Blue Kettle',
  'Fjord Rail',
  'Stationers Row',
  'Quick Courier',
  'Orchard Catering',
  'Gable Roofing',
  'Mint Mobile Repair',
  'Harbour Parking',
  'Lumen Electric',
  'Sable Insurance',
  'Tern Travel',
  'Vault Storage',
];
const CATEGORY = ['travel', 'office', 'software', 'food', 'repairs', 'postage', 'insurance', 'training'];
const PROJECT = [
  'Aldermoor',
  'Birchgate',
  'Coldwater',
  'Drumlin',
  'Eastfold',
  'Foxglove',
  'Greywick',
  'Heronsgate',
  'Ironbridge',
  'Junipero',
  'Kestrel',
  'Lowland',
];
const PLACE = [
  'the Copper Pot',
  'Casa Lupita',
  'the Old Mill',
  'Bistro Vert',
  'Noodle Yard',
  'the Anchor',
  'Trattoria Sole',
  'the Greenhouse',
];
const THING = [
  'the printer',
  'the slides',
  'the invoice run',
  'the garden fence',
  'the website copy',
  'the spare room',
  'the quarterly report',
  'the bike rack',
  'the backup disk',
  'the guest list',
  'the kitchen tap',
  'the parking permit',
  'the insurance form',
  'the photo album',
  'the seminar room',
  'the heating bill',
];
const VERB = [
  'check',
  'send',
  'finish',
  'move',
  'cancel',
  'print',
  'book',
  'repair',
  'review',
  'sort out',
  'postpone',
  'replace',
];
const MOOD = [
  'no rush',
  'this is urgent',
  'as discussed',
  'if there is time',
  'before lunch',
  'sorry for the delay',
  'thanks again',
  'see the attachment',
  'call me first',
  'same as last time',
];
const WEATHER = [
  'rain all day',
  'a clear morning',
  'fog until noon',
  'the first snow',
  'a warm evening',
  'strong wind',
];
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

const pad = (n: number): string => String(n).padStart(2, '0');
const day = (y: number, m: number, d: number): string => `${y}-${pad(m)}-${pad(d)}`;
export const monthName = (iso: string): string => MONTHS[Number(iso.slice(5, 7)) - 1] ?? '';

/** `rows` is the size of the whole store; the questions and their evidence are the same at every size. */
export function buildWorld(rows: number, seed = 7): World {
  const rng = new Rng(seed);
  const items: Item[] = [];
  const questions: Question[] = [];
  const all: Person[] = rng
    .shuffle(FIRST.flatMap(([first, nick]) => LAST.map((last) => ({ first, nick, last }))))
    .map((p, i) => ({ ...p, name: `${p.first} ${p.last}`, space: i % 2 === 0 ? 'work' : 'personal' }));
  // A nickname belongs to one person among those that are asked about, or the question would be ambiguous.
  const asked: Person[] = [];
  let next = 0;
  const person = (space?: 'work' | 'personal'): Person => {
    while (next < all.length) {
      const p = all[next++] as Person;
      if (space !== undefined) p.space = space;
      asked.push(p);
      return p;
    }
    throw new Error('out of people');
  };
  const date = (from = 2024, to = 2026): string => {
    const y = rng.int(from, to);
    return day(y, rng.int(1, y === 2026 ? 11 : 12), rng.int(1, 28));
  };
  const add = (
    i: Omit<Item, 'id' | 'validTo' | 'predicate' | 'heading' | 'subject' | 'origin'> & Partial<Item>,
  ): string => {
    const id = `${i.kind.slice(0, 2)}_${items.length}`;
    items.push({ validTo: '', predicate: '', heading: '', subject: '', origin: 'owner', ...i, id });
    return id;
  };
  const ask = (
    category: Category,
    n: number,
    space: 'work' | 'personal',
    text: string,
    evidence: string[],
    more: Partial<Question> = {},
  ): void => {
    const split = n < TUNED ? 'tune' : 'held';
    questions.push({
      id: `${category}-${n}`,
      category,
      split,
      space,
      text,
      evidence,
      stale: [],
      foreign: [],
      ...more,
    });
  };
  const fill = (t: string, p: Person, v = ''): string =>
    t.replaceAll('{N}', p.name).replaceAll('{F}', p.first).replaceAll('{L}', p.last).replaceAll('{v}', v);
  const predicate = (n: number): Predicate => PREDICATES[n % PREDICATES.length] as Predicate;
  const fact = (p: Person, q: Predicate, v: string, at: string, more: Partial<Item> = {}): string =>
    add({
      kind: 'fact',
      scope: `space:${p.space}`,
      subject: p.name,
      predicate: q.slug,
      text: v,
      at,
      ...more,
    });
  const told = (p: Person, q: Predicate, v: string, at: string, more: Partial<Item> = {}): string =>
    add({
      kind: rng.pick(['message', 'mail', 'journal']),
      scope: `space:${p.space}`,
      text: fill(rng.pick(q.said), p, v),
      at,
      ...more,
    });

  // Asked for by the words of the fact, by another name, and in other words. Every second one is only in a text.
  for (let n = 0; n < PER_CATEGORY; n++) {
    for (const category of ['direct', 'nickname', 'paraphrase_named'] as const) {
      const p = person();
      const q = predicate(n + (category === 'direct' ? 0 : category === 'nickname' ? 5 : 11));
      const v = rng.pick(q.values);
      const id = n % 2 === 0 ? fact(p, q, v, date()) : told(p, q, v, date());
      const other = category === 'nickname' ? { ...p, name: p.nick + ' ' + p.last } : p;
      const form =
        category !== 'paraphrase_named' ? q.direct : n < TUNED ? rng.pick(q.tune) : rng.pick(q.held);
      ask(category, n, p.space, fill(form, other), [id]);
    }
  }
  // What the owner said about himself or his household, by hand.
  const pairs = (category: Category, list: readonly Pair[], kinds: readonly Kind[]): void => {
    for (const [n, [text, question]] of list.entries()) {
      if (n >= PER_CATEGORY) break;
      const kind = kinds[n % kinds.length] as Kind;
      ask(category, n, 'personal', question, [add({ kind, scope: 'space:personal', text, at: date(2025) })]);
    }
  };
  pairs(
    'paraphrase',
    [...PARAPHRASE.slice(0, TUNED), ...PARAPHRASE.slice(TUNED)],
    ['message', 'note', 'journal'],
  );
  pairs('dictated', DICTATED, ['note', 'message']);
  pairs('language', LANGUAGE, ['message', 'note', 'journal']);

  for (let n = 0; n < PER_CATEGORY; n++) {
    // Exact identifiers and amounts.
    const space = n % 2 === 0 ? 'work' : 'personal';
    const v = rng.pick(VENDOR);
    const ref = `${rng.pick(['INV', 'PO', 'RF', 'TK'])}-${rng.int(10000, 99999)}`;
    const amount = `${rng.int(1, 9)},${rng.int(100, 999)}.${pad(rng.int(1, 99))}`;
    const near = (r: string): string => r.slice(0, -1) + String((Number(r.slice(-1)) + rng.int(1, 9)) % 10);
    const scope = `space:${space}`;
    const say = (r: string, a: string): string => `${v} sent ${r} over ${a}, due in 30 days`;
    const id = add({
      kind: 'mail',
      scope,
      heading: `Invoice from ${v}`,
      text: say(ref, amount),
      at: date(),
      origin: 'untrusted',
    });
    for (let k = 0; k < 4; k++)
      add({
        kind: 'mail',
        scope,
        heading: `Invoice from ${v}`,
        text: say(near(ref), `${rng.int(1, 9)},${rng.int(100, 999)}.${pad(rng.int(1, 99))}`),
        at: date(),
        origin: 'untrusted',
      });
    ask('exact', n, space, n % 3 === 2 ? `Which document was over ${amount}?` : `How much was ${ref}?`, [id]);

    // The same event at several dates; the question names one of them.
    const place = rng.pick(PLACE);
    const guests = rng.shuffle(all.slice(600)).slice(0, 4);
    const when = (i: number): string =>
      [
        day(2026, 4, rng.int(2, 27)),
        day(2025, 10, rng.int(2, 27)),
        day(2026, 11, rng.int(2, 27)),
        day(2024, 7, rng.int(2, 27)),
      ][i] as string;
    const phrase = [`last spring`, `in October 2025`, `last month`, `in the summer of 2024`];
    const booked = `${place} in ${rng.pick(LAST)} Street`;
    const dinners = guests.map((g, i) =>
      add({
        kind: i % 2 === 0 ? 'journal' : 'message',
        scope: 'space:personal',
        text: `Dinner at ${booked} with ${g.name}, paid ${rng.int(30, 140)}`,
        at: when(i),
      }),
    );
    const pick = n % 4;
    ask('dates', n, 'personal', `Who did I have dinner with at ${booked} ${phrase[pick]}?`, [
      dinners[pick] as string,
    ]);

    // A value that changed: the old one stands in old texts. In every second case the ledger holds both values; in
    // the others nobody captured them, and only the dates of the messages tell.
    {
      const p = person();
      const q = predicate(n + 3);
      const [a, b] = rng.shuffle(q.values) as [string, string];
      const stale = [
        told(p, q, a, day(2024, rng.int(1, 12), 6)),
        told(p, q, a, day(2025, rng.int(1, 12), 7)),
      ];
      const fresh = [told(p, q, b, '2026-06-10')];
      if (n % 2 === 0) {
        stale.push(fact(p, q, a, day(2024, rng.int(1, 12), 5), { validTo: '2026-06-10' }));
        fresh.push(fact(p, q, b, '2026-06-10'));
      }
      ask('changed', n, p.space, fill(q.direct, p), fresh, { stale });
    }
    // The owner says one thing, a mail or a bot another, and the other one is newer.
    {
      const p = person();
      const q = predicate(n + 7);
      const [a, b] = rng.shuffle(q.values) as [string, string];
      const own = [told(p, q, a, day(2026, 2, 3), { kind: 'message' })];
      if (n % 2 === 0) own.push(fact(p, q, a, day(2026, 2, 3)));
      const stale = [
        told(p, q, b, day(2026, 9, 9), { kind: 'mail', origin: 'untrusted' }),
        told(p, q, b, day(2026, 8, 9), { kind: 'note', origin: 'agent' }),
      ];
      ask('contradiction', n, p.space, fill(q.direct, p), own, { stale });
    }
    // The same name and predicate in both spaces with different values.
    {
      const p = person(space);
      const q = predicate(n + 9);
      const [a, b] = rng.shuffle(q.values) as [string, string];
      const other: Person = { ...p, space: space === 'work' ? 'personal' : 'work' };
      const mine = n % 3 === 0 ? [told(p, q, a, date())] : [fact(p, q, a, date())];
      const foreign = [fact(other, q, b, date()), told(other, q, b, date()), told(other, q, b, date())];
      ask('two_spaces', n, space, fill(q.direct, p), mine, { foreign });
    }
    // Rows of a spreadsheet. The vendor and category repeat; the month or the note decides.
    {
      const month = rng.int(1, 11);
      const note = `${rng.pick(VERB)} ${rng.pick(THING)} for ${rng.pick(all.slice(600)).first}`;
      const c = rng.pick(CATEGORY);
      const row = (m: number, a: string, t: string): string =>
        add({
          kind: 'row',
          scope,
          heading: 'Expenses 2026',
          text: `Date: ${day(2026, m, rng.int(1, 28))}; Vendor: ${v}; Category: ${c}; Amount: ${a}; Note: ${t}`,
          at: day(2026, m, 28),
          origin: 'imported',
        });
      const a = `${rng.int(20, 900)}.${pad(rng.int(0, 99))}`;
      const good = row(month, a, note);
      for (let k = 1; k < 5; k++)
        row(
          ((month + k * 2) % 11) + 1,
          `${rng.int(20, 900)}.${pad(rng.int(0, 99))}`,
          `${rng.pick(VERB)} ${rng.pick(THING)}`,
        );
      ask(
        'sheet_row',
        n,
        space,
        n % 2 === 0
          ? `How much did we pay ${v} for ${c} in ${MONTHS[month - 1]}, the one to ${note}?`
          : `What did it cost to ${note}?`,
        [good],
      );
    }
    // A mail among many of the same sender.
    {
      const p = person(space);
      const topic = `${rng.pick(PROJECT)} ${rng.pick(['handover', 'kick-off', 'site visit', 'press day'])}`;
      const mail = (t: string, body: string): string =>
        add({
          kind: 'mail',
          scope,
          subject: p.name,
          heading: t,
          text: body,
          at: date(2026),
          origin: 'untrusted',
        });
      const good = mail(
        `Re: ${topic}`,
        `Hello, the ${topic} is on level ${rng.int(2, 9)}, please bring ${rng.pick(['a signed waiver', 'two copies of the plan', 'your own badge', 'steel toe boots'])}. Regards, ${p.first}`,
      );
      for (let k = 0; k < 6; k++)
        mail(
          `Re: ${rng.pick(THING)}`,
          `Hello, could you ${rng.pick(VERB)} ${rng.pick(THING)}, ${rng.pick(MOOD)}. Regards, ${p.first}`,
        );
      ask(
        'mail',
        n,
        space,
        [
          `What did ${p.name} ask me to bring to the ${topic}?`,
          `What do I need to take along for the ${topic}?`,
          `On which floor is the ${topic} that ${p.first} wrote about?`,
        ][n % 3] as string,
        [good],
      );
    }
    // Weekly notes that differ in a number.
    {
      const project = `${PROJECT[n % PROJECT.length]} ${['north', 'south', 'phase two'][Math.floor(n / 12)]}`;
      const first = rng.int(5, 30);
      const ids = Array.from({ length: 6 }, (_, k) =>
        add({
          kind: 'note',
          scope,
          heading: `${project} weekly`,
          text: `Weekly sync for ${project}, week ${first + k}. Budget used ${rng.int(20, 90)} percent, ${rng.int(2, 19)} open points, next review with ${rng.pick(LAST)}.`,
          at: day(2026, Math.min(11, 1 + Math.floor((first + k) / 4.4)), 1 + ((k * 7) % 28)),
        }),
      );
      const k = rng.int(0, 5);
      ask('near_duplicate', n, space, `How many open points did ${project} have in week ${first + k}?`, [
        ids[k] as string,
      ]);
    }
    // No answer: a known person without that fact, or nobody of that name.
    {
      const q = predicate(n + 2);
      if (n % 2 === 0) {
        const p = person();
        const others = PREDICATES.filter((x) => x !== q).slice(0, 3);
        for (const o of others) fact(p, o, rng.pick(o.values), date());
        ask('no_answer', n, p.space, fill(q.direct, p), []);
      } else {
        const name = `${rng.pick(['Ottoline', 'Lysander', 'Perpetua', 'Barnaby'])} ${rng.pick(['Crane', 'Voss', 'Tremlett'])}`;
        ask('no_answer', n, space, q.direct.replaceAll('{N}', name), []);
      }
    }
  }
  bulk(rows, rng, asked, all.slice(asked.length), items, add);
  return { items, questions, people: all };
}

/** Everything else a store holds: talk about the same people and things that answers none of the questions. */
function bulk(
  rows: number,
  rng: Rng,
  asked: readonly Person[],
  rest: readonly Person[],
  items: readonly Item[],
  add: (
    i: Omit<Item, 'id' | 'validTo' | 'predicate' | 'heading' | 'subject' | 'origin'> & Partial<Item>,
  ) => string,
): void {
  const who = (): Person => (rng.next() < 0.4 ? rng.pick(asked) : rng.pick(rest));
  const spare = rest.slice(0, 260);
  const day3 = (): string => day(rng.int(2023, 2026), rng.int(1, 11), rng.int(1, 28));
  const chat = (p: Person): string =>
    rng.pick([
      `Can you ${rng.pick(VERB)} ${rng.pick(THING)} and tell ${p.name}, ${rng.pick(MOOD)}`,
      `${p.first} called about ${rng.pick(THING)}, ${rng.pick(MOOD)}`,
      `We talked with ${p.name} for ${rng.int(5, 90)} minutes about ${rng.pick(THING)} and ${rng.pick(THING)}`,
      `${rng.pick(WEATHER)}, so ${p.first} wants to ${rng.pick(VERB)} ${rng.pick(THING)} next week`,
      `Reminder: ${rng.pick(VERB)} ${rng.pick(THING)} before ${p.name} is back`,
      `${p.name} asked whether ${rng.pick(THING)} can wait until ${rng.pick(MONTHS)}`,
      `Lunch at ${rng.pick(PLACE)} with ${p.name}, we spoke about ${rng.pick(PROJECT)}`,
      `I think ${rng.pick(THING)} should go to ${p.first} ${p.last}, not to me`,
      `Draft a reply to ${p.name}: we will ${rng.pick(VERB)} ${rng.pick(THING)}, ${rng.pick(MOOD)}`,
      `${rng.pick(PROJECT)} is late by ${rng.int(2, 20)} days because of ${rng.pick(THING)}`,
      `hay que hablar con ${p.first} sobre ${rng.pick(['la factura', 'el informe', 'las llaves', 'el viaje'])} antes de ${rng.pick(['mayo', 'junio', 'octubre'])}`,
      `um so i tell ${p.first.toLowerCase()} that ${rng.pick(THING)} is no good he must ${rng.pick(VERB)} it again`,
    ]);
  while (items.length < rows) {
    const p = who();
    const scope = `space:${p.space}`;
    const r = rng.next();
    if (r < 0.06) {
      // Facts only about people nobody asks about, so that no question gets a second answer.
      const q = rng.pick(PREDICATES);
      const o = rng.pick(spare);
      add({
        kind: 'fact',
        scope: `space:${o.space}`,
        subject: o.name,
        predicate: q.slug,
        text: rng.pick(q.values),
        at: day3(),
        origin: rng.pick(['owner', 'agent', 'imported']),
      });
    } else if (r < 0.1) {
      const q = rng.pick(PREDICATES);
      const o = rng.pick(spare);
      add({
        kind: 'message',
        scope: `space:${o.space}`,
        text: rng
          .pick(q.said)
          .replaceAll('{N}', o.name)
          .replaceAll('{F}', o.first)
          .replaceAll('{L}', o.last)
          .replaceAll('{v}', rng.pick(q.values)),
        at: day3(),
      });
    } else if (r < 0.28) {
      add({
        kind: 'row',
        scope,
        heading: `Expenses ${rng.int(2023, 2025)}`,
        text: `Date: ${day3()}; Vendor: ${rng.pick(VENDOR)}; Category: ${rng.pick(CATEGORY)}; Amount: ${rng.int(5, 2000)}.${pad(rng.int(0, 99))}; Note: ${rng.pick(VERB)} ${rng.pick(THING)}`,
        at: day3(),
        origin: 'imported',
      });
    } else if (r < 0.5) {
      add({
        kind: 'mail',
        scope,
        subject: p.name,
        heading: `Re: ${rng.pick(THING)}`,
        text: `Hello, ${chat(who())}. Best, ${p.first}`,
        at: day3(),
        origin: 'untrusted',
      });
    } else {
      add({ kind: r < 0.8 ? 'message' : r < 0.92 ? 'journal' : 'note', scope, text: chat(p), at: day3() });
    }
  }
}
