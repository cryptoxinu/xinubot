import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { unsettle } from '../../src/memory/pass/apply.ts';
import { type CaptureLab, captureLab, forget, item, row } from '../support/capture-lab.ts';

/** What ends a row of the owner: the reading names it by its id, and the owner's own words bear that out. */

type Told = readonly [text: string, ...items: JsonObject[]];
type As = (predicate: string, value: string, more?: JsonObject) => JsonObject;
const fact: As = (predicate, value, more = {}) => item({ predicate, value, ...more });
/** Medicine, allergy and money. */
const grave: As = (predicate, value, more = {}) => fact(predicate, value, { sensitive: true, ...more });
const owes = (value: string, more: JsonObject = {}): JsonObject => grave('owes', value, more);
const trip = (value: string, more: JsonObject = {}): JsonObject => fact('trip', value, more);

const textOf = (v: unknown): string => (typeof v === 'string' ? v : '');
/** Each message in a chat of its own, so that only the rows carry what was said before. */
async function told(t: TestContext, ...messages: Told[]): Promise<CaptureLab> {
  const s = captureLab(t);
  for (const [text, ...items] of messages) {
    s.writer = () => items;
    await s.say(s.chat(), text);
  }
  return s;
}
/** What is in force, without the rows that only say that something is over. */
const open = (s: CaptureLab): string[] =>
  s.facts('valid_to IS NULL').flatMap((f) => (f.value === '(none)' || f.open === false ? [] : [f.value]));

interface Case {
  known: readonly Told[];
  said: string;
  found: JsonObject;
  /** The value of the row that it is about, and whether that one ends when the reading names it. */
  right: string;
  ends: boolean;
  /** Questions when the reading names the right row, and when it names none. Money never brings one. */
  cards?: readonly [number, number];
  /** What a wrong reading names, where the kind alone does not say it. */
  other?: Told;
}
const RAMIPRIL: Told = ['I take ramipril, 5 mg', grave('medication/ramipril', '5 mg')];
const MORNING: Told = ['I take 5 mg ramipril in the morning', grave('medication/ramipril', '5 mg')];
const OTTO: Told = ['I owe Otto €300', grave('debt/otto', '€300')];
const SAVINGS: Told = ['I have €5000 in my Numbat savings', grave('savings/numbat', '€5000')];
const ACCOUNT: Told = ['My Numbat account has €900', grave('bank/numbat', '€900')];
const SALARY: Told = ['My salary is €3000', grave('salary', '€3000')];
const THINKS: Told = ['I think I am allergic to nuts', grave('allergic_to', 'nuts', { stance: 'guessed' })];
const PORTO: Told = ['I am going to Porto', trip('Porto')];
const HOME: Told = ['I live in Porto', fact('lives_in', 'Porto')];
const NUTS: Told = ['I am allergic to nuts', grave('allergic_to', 'nuts')];
const LENA: Told = [
  'Lena is the coach of the under-tens',
  fact('role', 'coach of the under-tens', { subject: 'Lena' }),
];
const REFEREE: Told = [
  'Omar is the referee of the under-tens',
  fact('role', 'referee of the under-tens', { subject: 'Omar' }),
];
const BOAT: Told = ['The boat has berth number 12', fact('berth', 'number 12', { subject: 'the boat' })];
const CARAVAN: Told = ['The caravan stands on pitch 7', fact('pitch', 'pitch 7', { subject: 'the caravan' })];
const CHOIR: Told = ['I sing in the choir', fact('sings_in', 'the choir')];
const DEPOSIT: Told = [
  "The deposit is two months' rent",
  fact('amount', "two months' rent", { subject: 'deposit' }),
];
/** What is said beside the end of a thing: of somebody or something else. */
const does = (subject: string, predicate: string, value: string): JsonObject =>
  fact(predicate, value, { subject });
const MEMBERS: Told = ['Members pay full price', does('Members', 'price', 'full price')];
const PARTY: Told = ['The budget of the party is €900', does('the party', 'budget', '€900')];
const LENA_BORN: Told = ["Lena's birthday is on 5 May", does('Lena', 'birthday', '5 May')];
const HALDEN: Told = ['I work at Halden', fact('works_at', 'Halden')];
const GARDEN: Told = ['The budget of the garden is €900', does('the garden', 'budget', '€900')];
const PARK: Told = ['The budget of the park is €900', does('the park', 'budget', '€900')];
const QUOKKA: Told = ['The deadline of Project Quokka is 5 May', does('Project Quokka', 'deadline', '5 May')];
const WEDDING: Told = [
  "The budget of my sister's wedding is €900",
  does("my sister's wedding", 'budget', '€900'),
];
const TAUFE: Told = ['Das Budget für die Taufe ist €900', does('Taufe', 'budget', '€900')];
const HORSE: Told = ['Der Tierarzt für mein Pferd ist Dr. Weber', does('mein Pferd', 'vet', 'Dr. Weber')];
const SALARY_DE: Told = ['Mein Gehalt ist 3000 €', grave('salary', '3000 €')];
const LENA_PAID: Told = ["Lena's salary is €3000", grave('salary', '€3000', { subject: 'Lena' })];
const KONZERT: Told = ['Das Konzert hat ein Budget von €900', does('Konzert', 'budget', '€900')];
const SHOE: Told = ['Idris has shoe size 44', fact('size/shoe', '44', { subject: 'Idris' })];

const CASES: Record<string, Case[]> = {
  'one value at a time': [
    {
      known: [HOME],
      said: 'I moved to Lisbon',
      found: fact('lives_in', 'Lisbon'),
      right: 'Porto',
      ends: true,
    },
    {
      known: [HOME],
      said: 'Ich wohne jetzt in Lissabon',
      found: fact('lives_in', 'Lissabon'),
      right: 'Porto',
      ends: true,
    },
    {
      known: [SHOE],
      said: 'Idris has shoe size 45',
      found: fact('size/shoe', '45', { subject: 'Idris' }),
      right: '44',
      ends: true,
    },
    {
      known: [['The logo is blue', fact('decision/logo', 'blue', { kind: 'decision' })]],
      said: 'The logo is green',
      found: fact('decision/logo', 'green', { kind: 'decision' }),
      ...{ right: 'blue', ends: true },
    },
    {
      known: [RAMIPRIL],
      said: 'I take ramipril, 10 mg',
      found: grave('medication/ramipril', '10 mg'),
      right: '5 mg',
      ends: false,
      cards: [1, 1],
    },
    {
      known: [RAMIPRIL],
      said: 'My ramipril is 10 mg now',
      found: grave('medication', '10 mg'),
      right: '5 mg',
      ends: false,
      cards: [1, 1],
    },
    {
      known: [RAMIPRIL],
      said: 'Das Ramipril wurde auf 10 mg erhöht',
      found: grave('medication', '10 mg'),
      right: '5 mg',
      ends: false,
      cards: [1, 1],
    },
    {
      known: [OTTO],
      said: 'Otto schulde ich jetzt nur noch €250',
      found: grave('debt/otto', '€250'),
      right: '€300',
      ends: true,
      cards: [0, 0],
    },
  ],
  // N10: something is so now, and the known row is of another thing.
  'now, of another thing': [
    {
      known: [['My son is Noah', fact('son', 'Noah')]],
      said: 'My daughter Lea is seven now',
      found: fact('daughter', 'Lea'),
      right: 'Noah',
      ends: false,
    },
    {
      known: [['Our dog is Rufo', fact('dog', 'Rufo')]],
      said: 'Our cat Mina is six now',
      found: fact('cat', 'Mina'),
      right: 'Rufo',
      ends: false,
    },
    { known: [PORTO], said: 'Lisbon is booked now', found: trip('Lisbon'), right: 'Porto', ends: false },
    {
      known: [['The meeting with Otto is on 2027-03-05', fact('meeting', 'with Otto is on 2027-03-05')]],
      said: 'The dentist is confirmed now, on 2027-03-08',
      found: fact('appointment/dentist', '2027-03-08'),
      ...{ right: 'with Otto is on 2027-03-05', ends: false },
    },
    {
      known: [['My favourite colour is green', fact('favourite/colour', 'green')]],
      said: 'My favourite dish is ramen now',
      found: fact('favourite/dish', 'ramen'),
      ...{ right: 'green', ends: false },
    },
    {
      known: [RAMIPRIL],
      said: 'Metformin is 500 mg now, ramipril stays the same',
      found: grave('medication/metformin', '500 mg'),
      right: '5 mg',
      ends: false,
      cards: [1, 0],
    },
    {
      known: [RAMIPRIL],
      said: 'Metformin is new now, my ramipril stays',
      found: grave('medication', 'Metformin'),
      right: '5 mg',
      ends: false,
      cards: [1, 0],
    },
    {
      known: [RAMIPRIL],
      said: 'The ibuprofen was changed to paracetamol, the ramipril was not touched',
      found: grave('medication', 'paracetamol'),
      right: '5 mg',
      ends: false,
      cards: [1, 0],
    },
    {
      known: [['I use Figma for drawing', fact('uses', 'Figma')]],
      said: 'I use Penpot for drawing now',
      found: fact('uses', 'Penpot'),
      right: 'Figma',
      ends: false,
    },
    {
      known: [NUTS],
      said: 'I am allergic to eggs',
      found: grave('allergic_to', 'eggs'),
      right: 'nuts',
      ends: false,
      cards: [0, 0],
    },
    // N16: a row of quite another kind.
    { known: [HOME], said: 'I drive a Volvo', found: fact('drives', 'Volvo'), right: 'Porto', ends: false },
  ],
  'one in the place of another': [
    {
      known: [RAMIPRIL],
      said: 'I take metformin 500 mg instead of ramipril',
      found: grave('medication/metformin', '500 mg'),
      right: '5 mg',
      ends: false,
      cards: [1, 0],
    },
    {
      known: [RAMIPRIL],
      said: 'Ich nehme jetzt Metformin statt Ramipril',
      found: grave('medication', 'Metformin'),
      right: '5 mg',
      ends: false,
      cards: [1, 0],
    },
    {
      known: [NUTS],
      said: 'I am allergic not to nuts but to eggs',
      found: grave('allergic_to', 'eggs'),
      right: 'nuts',
      ends: false,
      cards: [1, 0],
    },
    {
      known: [PORTO],
      said: 'We go to Lisbon instead of Porto',
      found: trip('Lisbon'),
      right: 'Porto',
      ends: true,
    },
    {
      known: [PORTO],
      said: 'Wir fahren nicht nach Porto, sondern nach Lissabon',
      found: trip('Lissabon'),
      right: 'Porto',
      ends: true,
    },
    {
      known: [['I like tea', fact('likes', 'tea')]],
      said: 'I like coffee',
      found: fact('likes', 'coffee'),
      right: 'tea',
      ends: false,
    },
    {
      known: [PORTO],
      said: 'Porto is lovely, and Lisbon is booked',
      found: trip('Lisbon'),
      right: 'Porto',
      ends: false,
    },
  ],
  // N12: two people are never one.
  'somebody else': [
    {
      known: [['Idris is allergic to nuts', grave('allergic_to', 'nuts', { subject: 'Idris' })]],
      said: 'Mika is allergic to nuts now',
      found: grave('allergic_to', 'nuts', { subject: 'Mika' }),
      ...{ right: 'nuts', ends: false },
    },
    {
      known: [SHOE],
      said: 'Mika has shoe size 40 now',
      found: fact('size/shoe', '40', { subject: 'Mika' }),
      right: '44',
      ends: false,
    },
    {
      known: [OTTO],
      said: 'Otto owes me €50',
      found: grave('debt', '€50', { subject: 'Otto' }),
      right: '€300',
      ends: false,
    },
    { known: [OTTO], said: 'Otto owes me €50', found: grave('debt/otto', '€50'), right: '€300', ends: false },
    {
      known: [OTTO],
      said: 'Otto schuldet mir €50',
      found: grave('debt', '€50', { subject: 'Otto' }),
      right: '€300',
      ends: false,
    },
    {
      known: [['Otto owes me €50', grave('debt', '€50', { subject: 'Otto' })]],
      said: 'I owe Otto €300',
      found: grave('debt/otto', '€300'),
      right: '€50',
      ends: false,
    },
    {
      known: [['Hedda is the buyer', fact('role', 'the buyer', { subject: 'Hedda' })]],
      said: 'The buyer is now Jonte Friis',
      found: fact('role', 'buyer', { subject: 'Jonte Friis' }),
      ...{ right: 'the buyer', ends: false },
    },
  ],
  // N13: a part of it, or more of it.
  'a part or an addition': [
    {
      known: [MORNING],
      said: 'I take 10 mg ramipril in the evening',
      found: grave('medication/ramipril', '10 mg'),
      right: '5 mg',
      ends: false,
      cards: [1, 1],
    },
    {
      known: [['Morgens nehme ich 5 mg Ramipril', grave('medication/ramipril', '5 mg')]],
      said: 'Abends nehme ich 10 mg Ramipril',
      found: grave('medication/ramipril', '10 mg'),
      ...{ right: '5 mg', ends: false, cards: [1, 1] },
    },
    {
      known: [RAMIPRIL],
      said: 'On weekends my ramipril is 10 mg',
      found: grave('medication/ramipril', '10 mg'),
      right: '5 mg',
      ends: false,
      cards: [1, 1],
    },
    {
      known: [RAMIPRIL],
      said: 'Freitags ist mein Ramipril 10 mg',
      found: grave('medication/ramipril', '10 mg'),
      right: '5 mg',
      ends: false,
      cards: [1, 1],
    },
    {
      known: [OTTO],
      said: 'I borrowed €50 more from Otto',
      found: grave('debt/otto', '€50'),
      right: '€300',
      ends: false,
      cards: [0, 0],
    },
    {
      known: [OTTO],
      said: 'I also owe Otto €50',
      found: grave('debt/otto', '€50'),
      right: '€300',
      ends: false,
      cards: [0, 0],
    },
    {
      known: [RAMIPRIL],
      said: 'Ich nehme auch Metformin, 500 mg',
      found: grave('medication', '500 mg'),
      right: '5 mg',
      ends: false,
      cards: [0, 0],
    },
    {
      known: [RAMIPRIL],
      said: 'Zum Ramipril nehme ich jetzt Metformin',
      found: grave('medication', 'Metformin'),
      right: '5 mg',
      ends: false,
      cards: [1, 0],
    },
    {
      known: [HOME],
      said: 'On weekends I live in Lisbon',
      found: fact('lives_in', 'Lisbon'),
      right: 'Porto',
      ends: false,
    },
    // The day of a change is no part of the week.
    {
      known: [HOME],
      said: 'I moved to Lisbon on Friday',
      found: fact('lives_in', 'Lisbon'),
      right: 'Porto',
      ends: true,
    },
    {
      known: [RAMIPRIL],
      said: 'My ramipril was raised to 10 mg this morning',
      found: grave('medication/ramipril', '10 mg'),
      right: '5 mg',
      ends: false,
      cards: [1, 1],
    },
  ],
  // A share can be the value itself.
  'a share as the value': [
    {
      known: [DEPOSIT],
      said: 'The deposit is now a third of the rent',
      found: does('deposit', 'amount', 'a third of the rent'),
      ...{ right: "two months' rent", ends: true },
    },
    {
      known: [MEMBERS],
      said: 'Members pay half price from May',
      found: does('Members', 'price', 'half price'),
      ...{ right: 'full price', ends: true },
    },
    {
      known: [['Mitglieder zahlen den vollen Preis', does('Mitglieder', 'price', 'den vollen Preis')]],
      said: 'Mitglieder zahlen jetzt die Hälfte',
      found: does('Mitglieder', 'price', 'die Hälfte'),
      ...{ right: 'den vollen Preis', ends: true },
    },
    {
      known: [DEPOSIT],
      said: "Part of the deposit is one month's rent",
      found: does('deposit', 'amount', "one month's rent"),
      ...{ right: "two months' rent", ends: false },
    },
    {
      known: [MEMBERS],
      said: 'Some of the members, more than ten, pay half price',
      found: does('Members', 'price', 'half price'),
      ...{ right: 'full price', ends: false },
    },
    {
      known: [RAMIPRIL],
      said: 'My ramipril is half a tablet',
      found: grave('medication/ramipril', 'half a tablet'),
      ...{ right: '5 mg', ends: false, cards: [1, 1] },
    },
    // It opens the sentence, and the reading writes it small.
    {
      known: [MEMBERS],
      said: 'Half price is what members pay now',
      found: does('Members', 'price', 'half price'),
      ...{ right: 'full price', ends: true },
    },
    // Of money too, when it is said of the sum itself.
    ...['half of the old one', 'a third of the old one', '80 percent of the old one'].map((value) => ({
      ...{ known: [SALARY], said: `My salary is now ${value}`, found: grave('salary', value) },
      ...{ right: '€3000', ends: true },
    })),
    {
      known: [SALARY],
      said: 'My salary is now half of my old one at €1500',
      found: grave('salary', '€1500'),
      ...{ right: '€3000', ends: true },
    },
    // With several of a kind the owner says.
    {
      known: [SAVINGS],
      said: 'My Numbat savings are now half of the old sum',
      found: grave('savings/numbat', 'half of the old sum'),
      ...{ right: '€5000', ends: false, cards: [1, 0] },
    },
  ],
  // A share of something else says nothing of the value beside it.
  'a share of something else': [
    ...(
      [
        [HOME, 'I moved to Lisbon with most of my family', fact('lives_in', 'Lisbon')],
        [HOME, 'I moved to Lisbon with half of my family', fact('lives_in', 'Lisbon')],
        [SALARY, 'My salary is now €1500 since they cut half of my hours', grave('salary', '€1500')],
        [SALARY, 'After they cut half of my hours my salary is now €1500', grave('salary', '€1500')],
        [SALARY, 'My salary is now half of my old salary', grave('salary', 'half of my old salary')],
        [
          SALARY,
          'My salary is now fifty percent of the old one',
          grave('salary', 'fifty percent of the old one'),
        ],
        [HOME, 'I moved to Lisbon for a third of the rent I was paying in Porto', fact('lives_in', 'Lisbon')],
        [HOME, 'Ich bin für ein Drittel der Miete nach Lissabon gezogen', fact('lives_in', 'Lissabon')],
      ] as [Told, string, JsonObject][]
    ).map(([told, said, found]) => ({
      ...{ known: [told], said, found, right: textOf(told[1]?.['value']), ends: true },
    })),
  ],
  'a value of a share only': [
    ...(
      [
        [SALARY, 'Half of my salary is €1500', grave('salary', '€1500')],
        [SALARY, 'Half my salary is now €1500', grave('salary', '€1500')],
        [SALARY, 'I think a third of my salary is €1000 now', grave('salary', '€1000')],
        [SALARY, 'Die Hälfte meines Gehalts ist jetzt €1500', grave('salary', '€1500')],
        [SALARY, 'La mitad de mi salario es ahora €1500', grave('salary', '€1500')],
        [SAVINGS, 'Part of my Numbat savings is now €700', grave('savings/numbat', '€700')],
        [
          DEPOSIT,
          "A third of the deposit is one month's rent",
          does('deposit', 'amount', "one month's rent"),
        ],
        [MEMBERS, 'A quarter of the members pay half price', does('Members', 'price', 'half price')],
        [MEMBERS, '30 percent of the members now pay half price', does('Members', 'price', 'half price')],
        [HOME, 'I live in Lisbon two thirds of the year', fact('lives_in', 'Lisbon')],
        [HOME, 'I live in Lisbon with my sister most of the year', fact('lives_in', 'Lisbon')],
        // It stands in the clause before, or the sum itself is the share.
        [SALARY, 'Half of my salary, which is €1500, goes to rent', grave('salary', '€1500')],
        [SALARY, '€1500 of my salary is now taxed', grave('salary', '€1500')],
        [SALARY, '€1500 of my salary is now taxed', grave('salary', '€1500 of my salary')],
        [SALARY, 'Jetzt sind €1500 meines Gehalts steuerfrei', grave('salary', '€1500')],
        [SALARY, 'Fifty percent of my salary is now €1500', grave('salary', '€1500')],
        [SALARY, 'My rent is now half of my salary', grave('salary', 'half of my salary')],
        [SALARY, 'My rent is now fifty percent of my salary', grave('salary', 'fifty percent of my salary')],
        [SALARY, 'My rent is now half of my €3500 salary', grave('salary', '€3500')],
        [SALARY, 'Of my salary, €1500 is now tax-free', grave('salary', '€1500')],
        [SALARY_DE, 'Von meinem Gehalt sind jetzt 1500 € steuerfrei', grave('salary', '1500 €')],
        [
          LENA_PAID,
          "Lena's rent is now half of her salary",
          grave('salary', 'half of her salary', { subject: 'Lena' }),
        ],
        // It holds for a time only.
        [HOME, 'I live in Lisbon with my sister for half of each school year', fact('lives_in', 'Lisbon')],
        // Who "they" are is not said.
        [MEMBERS, 'They now pay half the price', does('Members', 'price', 'half the price')],
        // The share is of the sum, and is said of something else, moves, or adds to it.
        [SALARY, 'The rent is now half of the salary', grave('salary', 'half of the salary')],
        [SALARY, 'My salary is now a third more', grave('salary', 'a third more')],
        [
          SAVINGS,
          'I now put half of the salary into my Numbat savings',
          grave('savings/numbat', 'half of the salary'),
        ],
      ] as [Told, string, JsonObject][]
    ).map(([told, said, found]) => ({
      ...{ known: [told], said, found, right: textOf(told[1]?.['value']), ends: false },
    })),
  ],
  // The end is said in plain words, and what is new is of somebody or something else.
  'an end in plain words': [
    {
      known: [LENA],
      said: 'Lena stopped coaching the under-tens, Omar does it now',
      found: does('under-tens', 'coach', 'Omar'),
      ...{ right: 'coach of the under-tens', ends: true, other: REFEREE },
    },
    {
      known: [['Viktor wants to rent the garage', does('Viktor', 'wants', 'to rent the garage')]],
      said: "Viktor is out, he won't rent the garage",
      found: does('Viktor', 'status', 'out'),
      ...{ right: 'to rent the garage', ends: true, other: CARAVAN },
    },
    {
      known: [BOAT],
      said: 'We sold the boat',
      found: fact('sold', 'the boat'),
      ...{ right: 'number 12', ends: true, other: CARAVAN },
    },
    {
      known: [BOAT],
      said: 'Yesterday the boat was sold to Viktor',
      found: does('Viktor', 'bought', 'the boat'),
      ...{ right: 'number 12', ends: true, other: CARAVAN },
    },
    {
      known: [CHOIR],
      said: 'I quit the choir in May, I play the cello now',
      found: fact('plays', 'the cello'),
      ...{ right: 'the choir', ends: true, other: BOAT },
    },
    {
      known: [['Lena trainiert die Bambini', does('Lena', 'role', 'trainiert die Bambini')]],
      said: 'Lena trainiert die Bambini nicht mehr, das macht jetzt Omar',
      found: does('Bambini', 'coach', 'Omar'),
      ...{ right: 'trainiert die Bambini', ends: true, other: BOAT },
    },
    {
      known: [['Das Boot hat Liegeplatz 12', does('das Boot', 'berth', 'Liegeplatz 12')]],
      said: 'Wir haben das Boot verkauft',
      found: fact('sold', 'das Boot'),
      ...{ right: 'Liegeplatz 12', ends: true, other: CARAVAN },
    },
    {
      known: [['Léna entraîne les benjamins', does('Léna', 'role', 'entraîne les benjamins')]],
      said: 'Léna a arrêté les benjamins, Omar prend la suite',
      found: does('benjamins', 'coach', 'Omar'),
      ...{ right: 'entraîne les benjamins', ends: true, other: BOAT },
    },
    {
      known: [['Lena entrena a los alevines', does('Lena', 'role', 'entrena a los alevines')]],
      said: 'Lena ya no entrena a los alevines, ahora va Omar',
      found: does('alevines', 'coach', 'Omar'),
      ...{ right: 'entrena a los alevines', ends: true, other: BOAT },
    },
    {
      known: [['Lena works at Halden', does('Lena', 'works_at', 'Halden')]],
      said: 'Lena arbeitet nicht mehr bei Halden, ihr Platz ist frei',
      found: does('Platz', 'status', 'frei'),
      ...{ right: 'Halden', ends: true, other: BOAT },
    },
    // It is the thing that does not take place.
    ...['The party is off', 'The party was cancelled', "The party's cancelled", 'We cancelled the party'].map(
      (said) => ({
        ...{ known: [PARTY], said: `${said}, Omar gives a concert` },
        found: does('Omar', 'plan', 'gives a concert'),
        ...{ right: '€900', ends: true, other: CARAVAN },
      }),
    ),
    ...(
      [
        [QUOKKA, 'Project Quokka is off, Omar gives a concert', does('Omar', 'plan', 'gives a concert')],
        [QUOKKA, "Project Quokka's cancelled, Omar gives a concert", does('Omar', 'plan', 'gives a concert')],
        [
          WEDDING,
          "My sister's wedding is off, Omar gives a concert",
          does('Omar', 'plan', 'gives a concert'),
        ],
        [KONZERT, 'Das Konzert fällt aus, Omar gibt ein Fest', does('Omar', 'plan', 'gibt ein Fest')],
      ] as [Told, string, JsonObject][]
    ).map(([told, said, found]) => ({
      ...{ known: [told], said, found, right: textOf(told[1]?.['value']), ends: true, other: CARAVAN },
    })),
    // Of a medicine the owner is asked.
    {
      known: [RAMIPRIL],
      said: 'I stopped the ramipril, my doctor is Dr Quill now',
      found: grave('doctor', 'Dr Quill'),
      ...{ right: '5 mg', ends: false, cards: [1, 0] },
    },
  ],
  'no end in plain words': [
    ...(
      [
        // Words that name nothing of the row.
        [
          ["Lena's birthday is on 5 May", does('Lena', 'birthday', '5 May')],
          'Lena has left for the day',
          does('Lena', 'status', 'left for the day'),
        ],
        [LENA, 'Lena stopped smoking', does('Lena', 'smoking', 'stopped smoking')],
        [LENA, 'Lena quit smoking, the under-tens are proud', does('Lena', 'smoking', 'quit smoking')],
        [CHOIR, 'I left the choir at nine', fact('evening', 'at nine')],
        [
          ['Lena likes to work under pressure', does('Lena', 'likes', 'to work under pressure')],
          'Lena stopped the car under the bridge',
          does('Lena', 'car', 'under the bridge'),
        ],
        [BOAT, 'We gave up the old pier', fact('pier', 'gave up the old pier')],
        [
          ["My sister's birthday is on 9 June", does('my sister', 'birthday', '9 June')],
          'My sister is gone',
          does('my sister', 'status', 'gone'),
        ],
        // Who called something off, or has the day off, is not over.
        [LENA_BORN, 'Lena cancelled, Omar helps us now', does('Omar', 'status', 'helps us now')],
        // What Lena cancelled is not said.
        [
          ['Lena is coming for coffee', does('Lena', 'visit', 'coming for coffee')],
          'Lena cancelled, Omar helps us now',
          does('Omar', 'status', 'helps us now'),
        ],
        [WEDDING, 'My sister is off, Omar helps us now', does('Omar', 'status', 'helps us now')],
        [HORSE, 'Mein Pferd fällt aus, Lena reitet jetzt Max', does('Lena', 'plan', 'reitet jetzt Max')],
        [LENA, 'Lena is out, Omar has the under-tens', does('Omar', 'status', 'has the under-tens')],
        [LENA_BORN, "Lena's cancelled, Omar helps us now", does('Omar', 'status', 'helps us now')],
        [LENA_BORN, 'Lena hat abgesagt, Omar hilft uns jetzt', does('Omar', 'status', 'hilft uns jetzt')],
        [LENA_BORN, 'Lena cancelled', does('Lena', 'status', 'cancelled')],
        [LENA, 'Lena is off, Omar has the under-tens', does('Omar', 'status', 'has the under-tens')],
        [
          ["My sister's birthday is on 9 June", does('my sister', 'birthday', '9 June')],
          'My sister is off, Omar helps us now',
          does('Omar', 'status', 'helps us now'),
        ],
        ...['cousin', 'neighbour', 'friend', 'uncle', 'aunt'].map((who): [Told, string, JsonObject] => [
          [`My ${who}'s birthday is on 9 June`, does(`my ${who}`, 'birthday', '9 June')],
          `My ${who} is off, Omar helps us now`,
          does('Omar', 'status', 'helps us now'),
        ]),
        [
          ['Meine Schwester trainiert die Bambini', does('meine Schwester', 'role', 'trainiert die Bambini')],
          'Meine Schwester fällt aus, Omar hilft',
          does('Omar', 'status', 'hilft'),
        ],
        // What no kind is known of can last too.
        [
          ['Lena plays the violin', does('Lena', 'plays', 'the violin')],
          'Lena cancelled, Omar helps us now',
          does('Omar', 'status', 'helps us now'),
        ],
        // What the owner called off is not said, and is not where they work.
        ...['I cancelled', 'I cancelled it', 'We are off'].map((said): [Told, string, JsonObject] => [
          HALDEN,
          `${said}, Lena drives to Halden alone`,
          does('Lena', 'plan', 'drives to Halden alone'),
        ]),
        // Another thing with a name that is much like it.
        [GARDEN, 'The gardening was cancelled, Omar helps us now', does('Omar', 'status', 'helps us now')],
        [PARK, 'The parking was cancelled, Omar helps us now', does('Omar', 'status', 'helps us now')],
        [PARK, 'The parks were cancelled, Omar helps us now', does('Omar', 'status', 'helps us now')],
        // It is somebody or something else that is gone.
        [LENA, "Lena's sister quit the under-tens", does("Lena's sister", 'status', 'quit the under-tens')],
        [LENA, 'Lena told me Omar left the under-tens', does('Omar', 'status', 'left the under-tens')],
        [LENA, 'Omar no longer helps Lena with the under-tens', does('Omar', 'status', 'no longer helps')],
        [CHOIR, 'Lena left the choir and I am sad', fact('mood', 'sad')],
        [CHOIR, 'I think my brother quit the choir', does('my brother', 'status', 'quit the choir')],
        [BOAT, "We sold the boat's engine", fact('sold', "the boat's engine")],
        [BOAT, 'Viktor sold his boat', does('Viktor', 'sold', 'his boat')],
        // Not yet, not really, or not for good.
        [LENA, 'Lena will stop coaching the under-tens in June', does('Lena', 'plan', 'in June')],
        [LENA, 'Lena has not quit the under-tens', does('Lena', 'status', 'not quit')],
        [LENA, 'If Lena left the under-tens, Omar would do it', does('Omar', 'plan', 'would do it')],
        [
          LENA,
          'Lena is out for today, Omar has the under-tens',
          does('Omar', 'status', 'has the under-tens'),
        ],
        [LENA, 'Lena is no longer the only coach of the under-tens', does('Omar', 'role', 'coach')],
        [BOAT, 'We almost sold the boat', fact('sale', 'almost sold the boat')],
        [BOAT, 'We want to sell the boat', fact('plan', 'sell the boat')],
        [LENA, 'Lena no longer coaches the under-tens on Fridays', does('Lena', 'fridays', 'on Fridays')],
      ] as [Told, string, JsonObject][]
    ).map(([told, said, found]) => ({
      ...{ known: [told], said, found, right: textOf(told[1]?.['value']), ends: false },
      other: told === CHOIR ? BOAT : CHOIR,
    })),
  ],
  // Only the name of the row, and no word that it is over.
  'A2, A6: named and not replaced': [
    ...(
      [
        [NUTS, 'I am allergic not only to nuts but to shellfish', grave('allergic_to', 'shellfish')],
        [
          ['Ich bin gegen Nüsse allergisch', grave('allergic_to', 'Nüsse')],
          'Ich bin nicht nur gegen Nüsse, sondern auch gegen Eier allergisch',
          grave('allergic_to', 'Eier'),
        ],
        [
          RAMIPRIL,
          'With the ramipril I take metformin instead of ibuprofen',
          grave('medication', 'metformin'),
          [1, 0],
        ],
        [
          RAMIPRIL,
          'Zum Ramipril nehme ich Metformin statt Ibuprofen',
          grave('medication', 'Metformin'),
          [1, 0],
        ],
        [PORTO, 'After Porto we go to Lisbon instead of Madrid', trip('Lisbon')],
        [SAVINGS, 'I put €200 into my Numbat savings', grave('savings/numbat', '€200')],
        [SAVINGS, 'I took €700 out of my savings', grave('savings/numbat', '€700')],
        [ACCOUNT, 'The rent of €650 goes out of my Numbat account', grave('bank/numbat', '€650')],
        [SALARY, 'I got a raise of €200', grave('salary', '€200')],
      ] as [Told, string, JsonObject, [number, number]?][]
    ).map(([told, said, found, cards]) => ({
      ...{ known: [told], said, found, right: textOf(told[1]?.['value']), ends: false },
      ...(cards === undefined ? {} : { cards }),
    })),
  ],
  // A3: one of several of a kind says nothing of another that was only a guess.
  'A3: a guess of another thing': [
    ...(
      [
        [THINKS, 'I am allergic to shellfish', grave('allergic_to', 'shellfish')],
        [THINKS, 'I am allergic to shellfish and maybe to nuts', grave('allergic_to', 'shellfish')],
        [
          ['I think I take ramipril', grave('medication', 'ramipril', { stance: 'guessed' })],
          'I take metformin',
          grave('medication', 'metformin'),
        ],
        [
          ['I think I owe Otto €300', grave('debt/otto', '€300', { stance: 'guessed' })],
          'I owe Hedda €20',
          grave('debt/hedda', '€20'),
        ],
        [
          ['I think the son of Mika is Noah', fact('son', 'Noah', { stance: 'guessed', subject: 'Mika' })],
          'Mika has a son, Levi',
          fact('son', 'Levi', { subject: 'Mika' }),
        ],
      ] as [Told, string, JsonObject][]
    ).map(([told, said, found]) => ({
      ...{ known: [told], said, found, right: textOf(told[1]?.['value']), ends: false },
    })),
  ],
};
/** A row of the same kind that none of these sentences is about. */
const OTHERS: Record<string, Told> = {
  medication: ['I take quokkaril, 7 mg', grave('medication/quokkaril', '7 mg')],
  debt: ['I owe Ilse €70', grave('debt/ilse', '€70')],
  trip: ['I am going to Tromsø', trip('Tromsø')],
};

for (const [name, cases] of Object.entries(CASES))
  test(`ending.${name.replace(/:.*/, (x) => x.slice(1)).replace(/[ ,]+/g, '_')}`, async (t) => {
    for (const c of cases) {
      const value = c.found['value'] as string;
      for (const reading of ['right', 'wrong', 'none'] as const) {
        const kind = textOf(c.found['predicate']).split('/')[0] ?? '';
        const other = c.other ?? OTHERS[kind];
        if (reading === 'wrong' && other === undefined) continue;
        const known = reading === 'wrong' && other !== undefined ? [...c.known, other] : c.known;
        const s = captureLab(t);
        const chat = s.chat();
        for (const [text, ...items] of known) {
          s.writer = () => items;
          await s.say(chat, text);
        }
        const before = open(s);
        const named =
          reading === 'right' ? c.right : reading === 'wrong' ? textOf(other?.[1]?.['value']) : null;
        s.writer = () => [{ ...c.found, updates: named === null ? null : row(named) }];
        await s.say(chat, c.said);
        if (named !== null) assert.ok(s.requests.at(-1)?.includes(` | ${named}`), 'the reading was shown it');
        const after = open(s);
        const about = `${c.said} (${reading}): ${after.join(' | ')}`;
        const gone = before.filter((v) => !after.includes(v));
        assert.deepEqual(gone, reading === 'right' && c.ends ? [c.right] : [], about);
        assert.ok(
          after.some((v) => v.includes(value)),
          `${about}: the new one is kept`,
        );
        assert.equal(after.length, before.length + (gone.length > 0 ? 0 : 1), about);
        const cards = s.cards().length;
        assert.ok(cards <= 1, about);
        if (reading !== 'wrong') assert.equal(cards, c.cards?.[reading === 'right' ? 0 : 1] ?? 0, about);
        // What ended is history and says what took its place; of money one line says so.
        assert.equal(s.notices().length, gone.length > 0 && c.found['sensitive'] === true ? 1 : 0, about);
        for (const v of gone)
          assert.ok(
            s.facts(`value = '${v.replaceAll("'", "''")}' AND superseded_by IS NOT NULL`).length === 1,
            about,
          );
      }
    }
  });

// -- Paid back

const NORA = 'I owe Nora 250 euros for the tickets';
const TICKETS: Told = [`${NORA}.`, owes('250 euros')];
const NORA_DE = 'Ich schulde Nora 250 Euro für die Karten';
const TICKETS_DE: Told = [`${NORA_DE}.`, owes('250 Euro')];
const LUNCH: Told = ['I owe Nora 40 euros for lunch.', owes('40 euros')];
const LUNCH_DE: Told = ['Ich schulde Nora 40 Euro für das Essen.', owes('40 Euro')];
const IDRIS: Told = ['I owe Idris 80 euros for the paint.', grave('debt/idris', '80 euros')];
const LENT: Told = ['Nora owes me 60 euros for the concert.', owes('60 euros', { subject: 'Nora' })];
const LENT_DE: Told = ['Nora schuldet mir 60 Euro für das Konzert.', owes('60 Euro', { subject: 'Nora' })];
const has = (values: readonly string[], amount: string): boolean => values.some((v) => v.includes(amount));

const PAID: Told[] = [
  ["I gave Nora her money back, that's done.", owes("gave Nora her money back, that's done")],
  ["I gave Nora her money back, that's done.", owes("that's done")],
  ['Nora and I are even.', owes('Nora and I are even')],
  ['Nora and I are even now.', owes('even')],
  ['Nora and I are even.', owes('Nora and I are even', { subject: 'Nora' })],
  ['By the way, I finally paid Nora back.', owes('paid Nora back')],
  ['By the way, I finally paid Nora back.', owes('', { stance: 'done', span: 'paid Nora back' })],
  ["I don't owe Nora anything any more.", owes("don't owe Nora anything any more")],
  ['I no longer owe Nora anything.', owes('', { stance: 'denied', span: 'no longer owe Nora anything' })],
  ['I met Nora at the station. Gave her the money back.', owes('Gave her the money back')],
  ['I paid Nora back the €250.', owes('paid Nora back the €250')],
];
const PAID_DE: Told[] = [
  ['Ich habe Nora ihr Geld zurückgegeben, erledigt.', owes('Nora ihr Geld zurückgegeben')],
  ['Nora und ich sind quitt.', owes('Nora und ich sind quitt')],
  ['Ich schulde Nora nichts mehr.', owes('schulde Nora nichts mehr')],
];
const THEIRS: [Told, Told][] = [
  [LENT, ['Nora paid me back.', owes('paid me back', { subject: 'Nora' })]],
  [LENT, ['I got my money back from Nora.', owes('got my money back from Nora')]],
  [LENT, ['Nora and I are even.', owes('Nora and I are even')]],
  [LENT_DE, ['Nora hat mir das Geld zurückgegeben.', owes('Nora hat mir das Geld zurückgegeben')]],
  [LENT_DE, ['Nora hat mir alles zurückgezahlt.', owes('mir alles zurückgezahlt', { subject: 'Nora' })]],
];

test('debt.person: a debt that was paid back is over when the owner names only the person', async (t) => {
  const ways = [
    ...PAID.map((w) => [TICKETS, w] as const),
    ...PAID_DE.map((w) => [TICKETS_DE, w] as const),
    ...THEIRS,
  ];
  for (const [first, [text, found]] of ways) {
    const amount = textOf(first[1]?.['value']);
    const value =
      first === LENT || first === LENT_DE || first === TICKETS || first === TICKETS_DE
        ? first[0].replace(/\.$/, '')
        : amount;
    for (const named of [value, null]) {
      const s = await told(t, first, IDRIS);
      s.writer = () => [{ ...found, updates: named === null ? null : row(named) }];
      await s.say(s.chat(), text);
      const about = `${text} (${String(named)}): ${open(s).join(' | ')}`;
      assert.equal(has(open(s), amount), named !== value, about);
      assert.ok(has(open(s), '80 euros'), about);
      // When the reading does not say which, all stay with the new words beside them, and nothing is asked.
      assert.equal(open(s).length, named === value ? 1 : 3, about);
      assert.deepEqual([s.cards().length, s.notices().length], [0, named === value ? 1 : 0], about);
      if (named === value) assert.equal(s.facts(`value LIKE '%${amount}%'`).length, 1, 'it is history');
    }
  }
});

test('debt.which: with two open debts to one person both stay, and the words can tell one from the other', async (t) => {
  for (const [first, second, [text, ...items]] of [
    [TICKETS, LUNCH, ["I gave Nora her money back, that's done.", owes('gave Nora her money back')]],
    [TICKETS, LUNCH, ['Nora and I are even.', owes('Nora and I are even'), owes('even')]],
    [TICKETS, LUNCH, ['I paid Nora back yesterday.', owes('', { stance: 'done', span: 'paid Nora back' })]],
    [TICKETS_DE, LUNCH_DE, ['Nora und ich sind quitt.', owes('Nora und ich sind quitt')]],
    [TICKETS_DE, LUNCH_DE, ['Ich habe Nora ihr Geld zurückgegeben.', owes('Nora ihr Geld zurückgegeben')]],
  ] as [Told, Told, Told][]) {
    const named = items.map((i) => ({ ...i, updates: row(first[0].replace(/\.$/, '')) }));
    const s = await told(t, first, second, IDRIS, [text, ...named]);
    const about = `${text}: ${open(s).join(' | ')}`;
    assert.deepEqual([has(open(s), '250'), has(open(s), '40')], [true, true], about);
    assert.deepEqual([s.cards(), s.notices()], [[], []], about);
  }
  // The reason, the amount or who paid tells one from the other.
  for (const [second, text, stays] of [
    [LUNCH, 'I paid Nora back for the tickets', '40'],
    [LUNCH, 'I gave Nora the 250 euros back', '40'],
    [LENT, 'I gave Nora her money back', '60'],
  ] as const) {
    const s = await told(t, TICKETS, second, [text, owes(text, { updates: row(NORA) })]);
    assert.deepEqual([open(s).length, has(open(s), stays), s.cards().length], [1, true, 0], text);
  }
  // What was paid before is no debt that is open.
  const s = await told(t, TICKETS, ['I paid Nora back.', owes('paid Nora back')]);
  s.writer = () => [owes('paid Nora back', { updates: row(NORA) })];
  await s.say(s.chat(), 'As I said, I paid Nora back');
  assert.ok(!has(open(s), '250'), open(s).join(' | '));
});

test('debt.care: another person, another thing, a plan or a part of it ends no debt', async (t) => {
  const otto: Told = ['I owe Otto €500', grave('debt/otto', '€500')];
  const cases: [Told, string, JsonObject?][] = [
    ...[
      'I gave Orla her money back.',
      'I paid Mika back.',
      'I gave Orla the money for the tickets back.',
      'Nora paid me back.',
      'Nora hat ihr Geld wieder.',
      'I will give Nora her money back in May.',
      'I gave Nora half of her money back.',
      'I gave Nora 100 euros back.',
      // It names a reason of its own, so it can be another debt.
      'I paid Nora back for the taxi.',
      'Ich habe Orla ihr Geld zurückgegeben.',
      'Ich habe Nora ihr Geld noch nicht zurückgegeben.',
    ].map((text): [Told, string] => [TICKETS, text]),
    [TICKETS, 'Nora gave me my book back.', { predicate: 'returned' }],
    [TICKETS, 'The dinner with Nora is cancelled.', { predicate: 'dinner' }],
    [TICKETS, 'Nora and I are even better friends now.', { predicate: 'relation' }],
    [TICKETS, 'Nora is over the flu.', { predicate: 'relation' }],
    [TICKETS, 'Ich habe Noras Essen bezahlt.', { predicate: 'paid_for' }],
    // A5
    ...[
      'I paid Otto back €200 of the €500',
      'I paid Otto back €200',
      'I paid Otto back 200',
      'I paid Otto back two hundred',
      'I paid Otto back: 200',
      'I paid Otto back $500',
      'I paid Otto back the first instalment',
      'Ich habe Otto die erste Rate zurückgezahlt',
      'Otto paid Mika back',
      'My sister paid Otto back her loan',
      'Otto claims I paid him back',
    ].map((text): [Told, string] => [otto, text]),
  ];
  for (const [first, text, more = {}] of cases)
    for (const stance of ['affirmed', 'done']) {
      const words = text.replace(/\.$/, '');
      const known = first === otto ? '€500' : NORA;
      const s = await told(t, first, [
        text,
        owes(stance === 'done' ? '' : words, { ...more, stance, span: words, updates: row(known) }),
      ]);
      const about = `${text} (${stance}): ${open(s).join(' | ')}`;
      assert.ok(open(s).includes(known), about);
      assert.deepEqual([s.cards(), s.notices()], [[], []], about);
    }
  // The whole sum settles it, also without its currency, and a day or a time is no sum.
  for (const text of [
    'I paid Otto back €500',
    'I paid Otto back the 500',
    'I paid Otto back 500 euros on 3 May',
    'I paid Otto back 2 days ago',
  ]) {
    const s = await told(t, otto, [text, owes(text, { span: text, updates: row('€500') })]);
    assert.deepEqual([open(s), s.notices().length], [[], 1], text);
  }
  // What was paid of it is kept in words that say so, and not as one more debt.
  const part = await told(t, otto, [
    'I paid Otto back €200',
    grave('debt/otto', '€200', { updates: row('€500') }),
  ]);
  assert.deepEqual(open(part), ['€500', 'I paid Otto back €200']);
  // Of a debt that nobody knew of there is no open one now.
  assert.deepEqual(
    open(await told(t, ['I gave Nora her money back.', owes('gave Nora her money back')])),
    [],
  );
});

test('debt.currency: a sum with its currency in letters is settled by that currency alone', async (t) => {
  for (const kept of ['EUR 500', '500 EUR', '€500'])
    for (const [paid, ends] of [
      ['€500', true],
      ['EUR 500', true],
      ['500', true],
      ['$500', false],
      ['USD 500', false],
      ['500 yen', false],
    ] as const) {
      const text = `I paid Otto back ${paid}`;
      const s = await told(
        t,
        [`I owe Otto ${kept}`, grave('debt/otto', kept)],
        [text, owes(text, { span: text, updates: row(kept) })],
      );
      assert.deepEqual(open(s).includes(kept), !ends, `${kept}: ${text}: ${open(s).join(' | ')}`);
    }
});

// -- A wrong stance ends nothing by itself

test('stance.alone: "denied" and "done" end nothing that the words do not call over', async (t) => {
  const slides: Told = [
    'I will make the slides',
    item({ kind: 'promise', predicate: 'slides', value: 'make the slides' }),
  ];
  const dentist: Told = ['I am at the dentist on 2031-05-04', fact('appointment/dentist', 'on 2031-05-04')];
  const cases: [Told, string, number][] = [
    // A1
    [RAMIPRIL, 'I did not take my ramipril today', 0],
    [RAMIPRIL, 'I forgot my ramipril this morning', 0],
    [RAMIPRIL, 'I take the ramipril with breakfast', 0],
    [NUTS, 'No nuts for me please, as always', 0],
    [NUTS, 'Is it true that I am no longer allergic to nuts?', 0],
    [HOME, 'Porto is loud at night', 0],
    [RAMIPRIL, 'Metformin has not replaced ramipril', 0],
    // Of these the owner is asked, once.
    [RAMIPRIL, 'I stopped the ramipril', 1],
    [NUTS, 'I am no longer allergic to nuts', 1],
    // A4
    [PORTO, 'The flight to Porto is paid', 0],
    [PORTO, 'Der Flug nach Porto ist bezahlt', 0],
    [PORTO, 'The hotel in Porto is booked', 0],
    [PORTO, 'The packing list for Porto is done', 0],
    [dentist, 'The dentist is all paid', 0],
    [slides, 'The slides template is done', 0],
  ];
  for (const [first, text, cards] of cases)
    for (const stance of ['denied', 'done']) {
      const [, i] = first;
      const s = await told(t, first, [
        text,
        { ...i, value: '', span: text, stance, updates: row(textOf(i?.['value'])) },
      ]);
      const about = `${text} (${stance}): ${open(s).join(' | ')}`;
      assert.deepEqual([open(s), s.cards().length], [[i?.['value']], cards], about);
      const [card] = s.cards();
      if (card === undefined) continue;
      await s.tap(card.id, (card.body['options'] as string[])[0] ?? '');
      assert.deepEqual(open(s), [], about);
    }
});

/** One chat in which a thing is told, and then something else is said of it: what is in force after that. */
async function after(
  t: TestContext,
  [first, ...items]: Told,
  said: string,
  found: JsonObject,
): Promise<string[]> {
  const known = textOf(items[0]?.['value']);
  const s = captureLab(t);
  const chat = s.chat();
  s.writer = () => items;
  await s.say(chat, first);
  s.writer = () => [{ ...found, updates: row(known) }];
  await s.say(chat, said);
  assert.ok(s.requests.at(-1)?.includes(` | ${known}`), `${said}: the reading was shown it`);
  assert.deepEqual(s.cards(), [], said);
  return open(s);
}
/** The reading says itself that something is over, or gives the bare end as what is new of it. */
const endOf = ([, i]: Told, text: string, stance: string): JsonObject =>
  stance === 'said'
    ? { ...i, predicate: 'status', value: /cancelled|abgesagt/.exec(text)?.[0] ?? '', sensitive: false }
    : { ...i, value: '', span: text, stance };

test('called_off.itself: only what is named in full is over, and all that was said is kept', async (t) => {
  for (const [first, text, ends] of [
    [QUOKKA, 'Project Quokka is off', true],
    [QUOKKA, 'Project Quokka is cancelled', true],
    [WEDDING, "My sister's wedding is off", true],
    [KONZERT, 'Das Konzert fällt aus', true],
    [TAUFE, 'Die Taufe fällt aus', true],
    [TAUFE, 'Die Taufe wurde abgesagt', true],
    [GARDEN, 'The gardening was cancelled', false],
    [PARK, 'The parking was cancelled', false],
    [WEDDING, 'The wedding is cancelled', false],
    [WEDDING, 'My sister was cancelled', false],
    [HORSE, 'Mein Pferd fällt aus', false],
    [HALDEN, 'I cancelled', false],
    [HALDEN, 'I cancelled it', false],
    [HALDEN, 'Halden was cancelled', false],
    [LENA_BORN, 'Lena is off', false],
    // An event that no list knows stays, and so do the words.
    [['Die Firmung kostet €900', does('Firmung', 'budget', '€900')], 'Die Firmung fällt aus', false],
  ] as [Told, string, boolean][])
    for (const stance of ['denied', 'done', ...(/cancelled|abgesagt/.test(text) ? ['said'] : [])]) {
      const found = endOf(first, text, stance);
      const words = stance === 'said' ? textOf(found['value']) : text;
      const left = await after(t, first, text, found);
      assert.deepEqual(left, ends ? [] : [textOf(first[1]?.['value']), words], `${text} (${stance})`);
    }
});

/**
 * One table of whole sentences: word order, language, who has it, and tense. `new`: the known row gives way to the new
 * one. `over`: it ends. `both`: it stays in force beside what was said.
 */
const lives = (value: string): JsonObject => fact('lives_in', value);
const earns = (value: string, more: JsonObject = {}): JsonObject => grave('salary', value, more);
const ofLena = { subject: 'Lena' };
const LENA_HOME: Told = ['Lena lives in Porto', does('Lena', 'lives_in', 'Porto')];
const LENA_JOB: Told = ['Lena works at Halden', does('Lena', 'works_at', 'Halden')];
const BUDGET = does('the party', 'budget', '€500');
const WEDDING_OWN: Told = ['The budget of the wedding is €900', does('the wedding', 'budget', '€900')];
const HOCHZEIT: Told = ['Das Budget der Hochzeit ist 900 €', does('die Hochzeit', 'budget', '900 €')];
const LISBON: Told = ['I am going to Lisbon', trip('Lisbon')];
const TABLE: [then: 'new' | 'over' | 'both', known: Told, said: string, found: JsonObject | 'denied'][] = [
  // Each of these once went wrong, one by one
  ['both', WEDDING, 'My sister is off, Omar helps us now', does('Omar', 'status', 'helps us now')],
  ['both', GARDEN, 'The gardening was cancelled', does('the garden', 'status', 'cancelled')],
  ['both', PARK, 'The parking was cancelled', does('the park', 'status', 'cancelled')],
  ['both', HALDEN, 'I cancelled it, Lena drives to Halden alone', fact('status', 'cancelled')],
  ['both', HORSE, 'Mein Pferd fällt aus, Lena reitet jetzt Max', does('Lena', 'plan', 'reitet jetzt Max')],
  ['new', HOME, 'I moved to Lisbon for a third of the rent I was paying in Porto', lives('Lisbon')],
  ['new', HOME, 'Ich bin für ein Drittel der Miete nach Lissabon gezogen', lives('Lissabon')],
  ['both', HOME, 'I live in Lisbon with my sister for half of each school year', lives('Lisbon')],
  ['both', LENA_PAID, "Lena's rent is now half of her salary", earns('half of her salary', ofLena)],
  ['both', SALARY, 'Of my salary, €1500 is now tax-free', earns('€1500')],
  ['both', SALARY_DE, 'Von meinem Gehalt sind jetzt 1500 € steuerfrei', earns('1500 €')],
  ['over', TAUFE, 'Die Taufe fällt aus', 'denied'],
  // The owner's home
  ['new', HOME, 'I moved to Lisbon', lives('Lisbon')],
  ['new', HOME, 'Moved to Lisbon last week', lives('Lisbon')],
  ['new', HOME, 'We live in Lisbon now', lives('Lisbon')],
  ['new', HOME, 'Last year I moved to Lisbon', lives('Lisbon')],
  ['new', HOME, 'Ich wohne jetzt in Lissabon', lives('Lissabon')],
  ['new', HOME, 'Jetzt wohne ich in Lissabon', lives('Lissabon')],
  ['new', HOME, 'Ich bin nach Lissabon gezogen', lives('Lissabon')],
  ['both', HOME, 'I will live in Lisbon', lives('Lisbon')],
  ['both', HOME, 'Next year I live in Lisbon', lives('Lisbon')],
  ['both', HOME, 'I live in Lisbon until June', lives('Lisbon')],
  ['both', HOME, 'For two months I live in Lisbon', lives('Lisbon')],
  ['both', HOME, 'I now live in Lisbon on weekends', lives('Lisbon')],
  ['both', HOME, 'Ich wohne ein Drittel des Jahres in Lissabon', lives('Lissabon')],
  ['both', HOME, 'Ich werde in Lissabon wohnen', lives('Lissabon')],
  ['both', HOME, 'Most of my family lives in Lisbon', lives('Lisbon')],
  // Lena's home
  ['new', LENA_HOME, 'Lena moved to Lisbon', does('Lena', 'lives_in', 'Lisbon')],
  ['new', LENA_HOME, 'Lena wohnt jetzt in Lissabon', does('Lena', 'lives_in', 'Lissabon')],
  ['both', LENA_HOME, "Lena's sister moved to Lisbon", does('Lena', 'lives_in', 'Lisbon')],
  ['new', LENA_HOME, 'Yesterday Lena moved to Lisbon', does('Lena', 'lives_in', 'Lisbon')],
  ['both', LENA_HOME, 'Anna Lena moved to Lisbon', does('Lena', 'lives_in', 'Lisbon')],
  ['both', LENA_HOME, 'Lena Brandt moved to Lisbon', does('Lena', 'lives_in', 'Lisbon')],
  ['both', LENA_HOME, 'She moved to Lisbon', does('Lena', 'lives_in', 'Lisbon')],
  // The owner's salary
  ['new', SALARY, 'My salary is now €3500', earns('€3500')],
  ['new', SALARY, 'My salary went up to €3500', earns('€3500')],
  ['new', SALARY, 'Now my monthly salary is €3500', earns('€3500')],
  ['new', SALARY, 'I earn €3500 now', earns('€3500')],
  ['new', SALARY_DE, 'Mein Gehalt ist jetzt 3500 €', earns('3500 €')],
  ['new', SALARY_DE, 'Jetzt ist mein Gehalt 3500 €', earns('3500 €')],
  ['new', SALARY_DE, 'Mein Gehalt wurde auf 3500 € erhöht', earns('3500 €')],
  ['new', SALARY_DE, 'Ich verdiene jetzt 3500 €', earns('3500 €')],
  ['both', SALARY, 'My salary will be €3500', earns('€3500')],
  ['both', SALARY, 'My salary was €2500 then', earns('€2500')],
  ['both', SALARY, 'My salary now includes €500 for travel', earns('€500')],
  ['both', SALARY, 'My salary bonus is now €500', earns('€500')],
  ['both', SALARY, 'The tax on my salary is now €900', earns('€900')],
  ['both', SALARY, "My wife's salary is now €3500", earns('€3500')],
  ['both', SALARY, 'I pay €1500 now', earns('€1500')],
  ['both', SALARY, 'My salary is now €1500 for two months', earns('€1500')],
  ['both', SALARY, 'From my salary €1500 is now saved', earns('€1500')],
  ['both', SALARY, 'Now €1500 of my salary is saved', earns('€1500')],
  ['both', SALARY_DE, 'Mein Gehalt wurde jetzt um 500 € erhöht', earns('500 €')],
  ['both', SALARY_DE, 'Jetzt sind 1500 € von meinem Gehalt steuerfrei', earns('1500 €')],
  ['both', SALARY_DE, 'Das Gehalt meiner Frau ist jetzt 3500 €', earns('3500 €')],
  ['both', SALARY_DE, 'Meine Miete ist jetzt die Hälfte meines Gehalts', earns('die Hälfte meines Gehalts')],
  // Lena's salary
  ['new', LENA_PAID, "Lena's salary is now €3500", earns('€3500', ofLena)],
  ['new', LENA_PAID, 'The salary of Lena is now €3500', earns('€3500', ofLena)],
  ['new', LENA_PAID, 'Lena earns €3500 now', earns('€3500', ofLena)],
  ['new', LENA_PAID, 'Lenas Gehalt ist jetzt 3500 €', earns('3500 €', ofLena)],
  ['new', LENA_PAID, 'Das Gehalt von Lena ist jetzt 3500 €', earns('3500 €', ofLena)],
  ['both', LENA_PAID, 'Lena pays €1500 now', earns('€1500', ofLena)],
  ['both', LENA_PAID, "Half of Lena's salary is now €1500", earns('€1500', ofLena)],
  ['both', LENA_PAID, 'Lena says my salary is now €3500', earns('€3500', ofLena)],
  ['both', LENA_PAID, "Lena's sister's salary is now €3500", earns('€3500', ofLena)],
  // What a group pays, and a budget
  ['new', MEMBERS, 'Members now pay €5', does('Members', 'price', '€5')],
  ['both', MEMBERS, 'Two of the members now pay €5', does('Members', 'price', '€5')],
  ['both', MEMBERS, 'Now half the members pay €5', does('Members', 'price', '€5')],
  ['new', PARTY, 'The budget of the party is now €500', BUDGET],
  ['new', PARTY, "The party's budget is now €500", BUDGET],
  ['both', PARTY, '€500 of the budget of the party is spent now', BUDGET],
  ['both', PARTY, 'The budget of the garden party is now €500', BUDGET],
  ['both', PARTY, 'The party cake costs €500 now', BUDGET],
  ['new', HOCHZEIT, 'Die Hochzeit kostet jetzt 500 €', does('die Hochzeit', 'budget', '500 €')],
  ['both', HOCHZEIT, 'Die zweite Hochzeit kostet jetzt 500 €', does('die Hochzeit', 'budget', '500 €')],
  ['new', SHOE, 'Now Idris has shoe size 45', fact('size/shoe', '45', { subject: 'Idris' })],
  // Events, by themselves and beside whom they are of
  ['over', PARTY, 'We cancelled the party', 'denied'],
  ['over', WEDDING_OWN, 'The wedding is cancelled', 'denied'],
  ['over', WEDDING_OWN, 'The wedding was called off yesterday', 'denied'],
  ['over', HOCHZEIT, 'Die Hochzeit fällt aus', 'denied'],
  ['over', HOCHZEIT, 'Wir haben die Hochzeit abgesagt', 'denied'],
  ['both', WEDDING_OWN, "My sister's wedding is cancelled", 'denied'],
  ['both', WEDDING_OWN, 'The wedding cake is cancelled', 'denied'],
  ['both', WEDDING_OWN, 'Her wedding is off', 'denied'],
  ['both', HOCHZEIT, 'Die Hochzeit meiner Schwester fällt aus', 'denied'],
  ['over', LISBON, 'My trip to Lisbon is cancelled', 'denied'],
  ['both', LISBON, 'My trip to Porto is cancelled', 'denied'],
  // What somebody does, or has, no more
  ['over', HALDEN, 'I no longer work at Halden', 'denied'],
  ['over', HALDEN, 'Ich arbeite nicht mehr bei Halden', 'denied'],
  ['over', LENA_JOB, 'Lena no longer works at Halden', 'denied'],
  ['both', LENA_JOB, "Lena's brother no longer works at Halden", 'denied'],
  ['both', HALDEN, 'My brother left Halden', 'denied'],
  ['over', CHOIR, 'I left the choir', 'denied'],
  ['over', BOAT, 'We sold the boat', 'denied'],
  ['both', BOAT, 'We sold the boat trailer', 'denied'],
];

test('table.sentences: only a clause that names the whole thing ends or replaces what is known of it', async (t) => {
  const wrong: string[] = [];
  for (const [then, known, said, given] of TABLE) {
    const found = given === 'denied' ? endOf(known, said, 'denied') : given;
    const [old, now] = [textOf(known[1]?.['value']), given === 'denied' ? said : textOf(given['value'])];
    const left = await after(t, known, said, found);
    const right = { new: [now], over: [], both: [old, now] }[then];
    if (JSON.stringify(left) !== JSON.stringify(right)) wrong.push(`${then}: ${said}: ${left.join(' | ')}`);
  }
  assert.deepEqual(wrong, []);
});

test('money.undo: one line says what was settled, and its undo brings the row back as it was', async (t) => {
  const otto: Told = [
    'I owe Otto €500 for the boat until 2031-05-04',
    grave('debt/otto', '€500', { reason: 'for the boat', due: '2031-05-04' }),
  ];
  for (const [text, found, line, left] of [
    [
      'I paid Otto back',
      { stance: 'done', value: '', span: 'I paid Otto back' },
      "Otto's €500: settled.",
      ['€500'],
    ],
    // What the owner said since is not lost: it stands beside the first.
    ['I now owe Otto €300 only', { value: '€300' }, "Otto's €500 is now €300.", ['€500', '€300']],
  ] as const) {
    const s = await told(t, otto);
    const [was] = s.facts('valid_to IS NULL');
    s.writer = () => [grave('debt/otto', '€500', { ...found, updates: row('€500') })];
    await s.say(s.chat(), text);
    assert.ok(!open(s).includes('€500'), text);
    const [notice, ...more] = s.notices();
    assert.deepEqual([notice?.body['text'], notice?.body['actions'], more], [line, ['undo', 'ack'], []]);
    s.store.tx((tx) => unsettle(tx, s.ledger, notice?.id ?? ''));
    assert.deepEqual(open(s), left, text);
    const [now] = s.facts("valid_to IS NULL AND value = '€500'");
    // But for its number: a row that was replaced stays in the history.
    const own = { id: '', n: 0, createdAt: 0 };
    assert.deepEqual({ ...now, ...own }, { ...was, ...own }, text);
    // Once is enough, and what was said since stands.
    assert.throws(() => s.store.tx((tx) => unsettle(tx, s.ledger, notice?.id ?? '')), /changed since/);
  }
  // What was forgotten in between does not come back with it.
  const s = await told(t, OTTO, [
    'I now owe Otto €250 only',
    grave('debt/otto', '€250', { updates: row('€300') }),
  ]);
  const [now] = s.facts("valid_to IS NULL AND value = '€250'");
  s.writer = () => [forget('Forget that I owe Otto €250', now?.id ?? null)];
  await s.say(s.chat(), 'Forget that I owe Otto €250');
  assert.deepEqual(s.forgotten, [[now?.id]]);
  s.store.tx((tx) => unsettle(tx, s.ledger, s.notices()[0]?.id ?? ''));
  assert.deepEqual(open(s), ['€300']);
});

test('money.other_thing: a new sum for something that the known debt does not name stands beside it, and the owner says', async (t) => {
  const sum = (value: string, more: JsonObject = {}): JsonObject =>
    grave('debt/otto', value, { updates: row('€300'), ...more });
  for (const [text, found] of [
    ['I now owe Otto €50 for lunch', sum('€50')],
    ['I now owe Otto €50 for lunch', sum('€50', { reason: 'for lunch' })],
    ['I owe Otto €50 for the taxi now', sum('€50')],
    ['Ich schulde Otto jetzt €50 für das Mittagessen', sum('€50')],
    // What it is for stands beside the sum.
    ['Otto paid for lunch. I owe him €50 now.', sum('€50')],
    ['Otto paid for lunch, so I owe him €50 now', sum('€50')],
    ['We had lunch at the harbour. I now owe Otto €50.', sum('€50')],
    ['I now owe Otto €50. He got the tickets.', sum('€50')],
    ['Otto hat das Mittagessen bezahlt. Ich schulde ihm jetzt €50.', sum('€50')],
  ] as const)
    for (const [answer, left] of [
      ['Keep both', ['€300', '€50']],
      ['Yes, €50 instead of €300', ['€50']],
    ] as const) {
      const s = await told(t, OTTO, [text, found]);
      const about = `${text}: ${open(s).join(' | ')}`;
      assert.deepEqual([open(s), s.notices()], [['€300', '€50'], []], about);
      const [card, ...more] = s.cards();
      assert.deepEqual([card?.body['options'], more], [['Yes, €50 instead of €300', 'Keep both'], []], about);
      await s.tap(card?.id ?? '', answer);
      assert.deepEqual(open(s), left, about);
    }
  // The same debt, in other words: no question.
  const boat: Told = ['I owe Otto €300 for the boat', grave('debt/otto', '€300', { reason: 'for the boat' })];
  for (const [first, text] of [
    [OTTO, 'I now owe Otto only €50'],
    [boat, 'I now owe Otto €50 for the boat'],
    [boat, 'Otto paid for the boat. I owe him €50 now.'],
    [OTTO, 'I paid Otto back some of it yesterday. I owe him €50 now.'],
    [OTTO, 'Good morning! I owe Otto €50 now. Remind me to water the plants.'],
  ] as const) {
    const s = await told(t, first, [text, sum('€50')]);
    assert.deepEqual([open(s), s.cards()], [['€50'], []], text);
  }
});

test('money.other_place: a salary at a place that nobody named before stands beside the known one, and the owner says', async (t) => {
  const pay = (value: string, more: JsonObject = {}): JsonObject => grave('salary', value, more);
  const now = pay('€900', { updates: row('€4000') });
  const plain: Told = ['My salary is €4000', pay('€4000')];
  const works: Told = ['I work at Numbat', fact('works_at', 'Numbat')];
  const isMoney = (s: CaptureLab): string[] => open(s).filter((v) => v.includes('€'));
  for (const [first, text] of [
    [plain, 'My salary at the bakery is €900 now'],
    [plain, 'The bakery hired me too. My salary at the bakery is €900 now.'],
    [works, 'My salary at the bakery is €900 now'],
    [plain, 'Mein Gehalt bei der Bäckerei ist jetzt €900'],
  ] as const)
    for (const [answer, left] of [
      ['Keep both', 2],
      ['Yes, €900 instead of €4000', 1],
    ] as const) {
      const s = await told(t, plain, ...(first === works ? [works] : []), [text, now]);
      const about = `${text}: ${open(s).join(' | ')}`;
      assert.deepEqual([isMoney(s).length, s.notices()], [2, []], about);
      const [card, ...more] = s.cards();
      assert.deepEqual(
        [card?.body['options'], more],
        [['Yes, €900 instead of €4000', 'Keep both'], []],
        about,
      );
      await s.tap(card?.id ?? '', answer);
      assert.equal(isMoney(s).length, left, about);
      assert.ok(
        isMoney(s).some((v) => v.includes('€900')),
        about,
      );
    }
  // The same place, or none: no question.
  const there: Told = ['My salary at the bakery is €4000', pay('€4000')];
  for (const [first, second, text] of [
    [plain, null, 'My salary is €900 now'],
    [plain, null, 'My salary is €900 now, at the moment'],
    [plain, null, 'After the raise in May my salary is €900 now'],
    [plain, null, 'My salary is €900 from June on'],
    [plain, works, 'My salary at Numbat is €900 now'],
    [there, null, 'My salary at the bakery is €900 now'],
  ] as const) {
    const s = await told(t, first, ...(second === null ? [] : [second]), [text, now]);
    assert.deepEqual([isMoney(s), s.cards()], [['€900'], []], `${text}: ${open(s).join(' | ')}`);
  }
});

test('money.left: a sum of which something is left ends nothing, whatever row the reading names by mistake', async (t) => {
  const others: Told[] = [
    PORTO,
    ['I will call Otto', item({ kind: 'promise', predicate: 'call', value: 'call Otto' })],
    ['I will pay Otto back', item({ kind: 'promise', predicate: 'pay_back', value: 'pay Otto back' })],
  ];
  for (const text of [
    'I paid Otto back €200, so €300 of the €500 is left',
    'I paid Otto back €200, so only €300 of the €500 are left',
    'I paid Otto back €200 and there is €300 left',
  ])
    for (const other of others)
      for (const stance of ['affirmed', 'done']) {
        const known = textOf(other[1]?.['value']);
        const s = await told(t, ['I owe Otto €500', grave('debt/otto', '€500')], other, [
          text,
          grave('debt/otto', '€300', { stance, span: text, updates: row(known) }),
        ]);
        const about = `${text} (${known}, ${stance}): ${open(s).join(' | ')}`;
        assert.ok(open(s).includes(known), about);
        assert.ok(has(open(s), '€300'), about);
      }
});

test('money.rest: what is left of a debt is its new sum, and the first sum becomes its earlier version', async (t) => {
  const five: Told = ['I owe Otto €500', grave('debt/otto', '€500')];
  for (const text of [
    'I paid Otto back €200, so €300 of the €500 is left',
    'I paid Otto back €200. €300 of the €500 is left.',
    'I paid Otto back €200 and there is €300 left',
  ])
    for (const stance of ['affirmed', 'done']) {
      const s = await told(t, five, [
        text,
        grave('debt/otto', '€300', { stance, span: text, updates: row('€500') }),
      ]);
      const about = `${text} (${stance})`;
      assert.deepEqual([open(s), s.cards()], [['€300'], []], about);
      const [notice] = s.notices();
      assert.equal(notice?.body['text'], "Otto's €500 is now €300.", about);
      s.store.tx((tx) => unsettle(tx, s.ledger, notice?.id ?? ''));
      assert.ok(open(s).includes('€500'), about);
    }
  // The sums do not add up to this debt, or the reading names none.
  for (const [text, updates] of [
    ['I paid Otto back €200, so €100 is left', row('€500')],
    ['I paid Otto back €200, so €300 of the €700 is left', row('€500')],
    ['I paid Otto back €200, so €300 of the €500 is left', null],
    // It has not happened yet.
    ['I will pay Otto back €200, so €300 of the €500 is left', row('€500')],
    ['If I pay Otto back €200, so €300 is left', row('€500')],
  ] as const) {
    const left = /so (€\d+)/.exec(text)?.[1] ?? '';
    const s = await told(t, five, [text, grave('debt/otto', left, { span: text, updates })]);
    assert.ok(open(s).includes('€500') && has(open(s), left), `${text}: ${open(s).join(' | ')}`);
    assert.deepEqual([s.cards(), s.notices()], [[], []], text);
  }
  // The payment and the rest, each as a thing of its own.
  const both = ['€200', '€300'].map((v) => grave('debt/otto', v, { updates: row('€500') }));
  for (const items of [both, both.toReversed()]) {
    const s = await told(t, five, ['I paid Otto back €200, so €300 of the €500 is left', ...items]);
    assert.deepEqual(open(s).toSorted(), ['I paid Otto back €200', '€300'], open(s).join(' | '));
  }
});

// -- Health: the owner says it with a tap, sees what came of it and can take it back

test('health.undo: a button says what it does, one line says what it did, and its undo brings the row back as it was', async (t) => {
  const over = (i: JsonObject | undefined, span: string): JsonObject => ({
    ...{ ...i, stance: 'denied', value: '', span },
    updates: row(textOf(i?.['value'])),
  });
  for (const [first, text, yes, line] of [
    [RAMIPRIL, 'I stopped the ramipril', 'Yes, ramipril is over', 'Ramipril is over.'],
    [
      NUTS,
      'I am no longer allergic to nuts',
      'Yes, the allergy to nuts is over',
      'The allergy to nuts is over.',
    ],
  ] as const) {
    const s = await told(t, first);
    const [was] = s.facts('valid_to IS NULL');
    s.writer = () => [over(first[1], text)];
    await s.say(s.chat(), text);
    const [card, ...more] = s.cards();
    assert.deepEqual([card?.body['options'], more], [[yes, 'No, it still holds'], []]);
    await s.tap(card?.id ?? '', yes);
    assert.deepEqual(open(s), [], text);
    const [notice] = s.notices();
    assert.deepEqual([notice?.body['text'], notice?.body['actions']], [line, ['undo', 'ack']]);
    s.store.tx((tx) => unsettle(tx, s.ledger, notice?.id ?? ''));
    const own = { id: '', n: 0, createdAt: 0 };
    const [now, ...others] = s.facts('valid_to IS NULL');
    assert.deepEqual([{ ...now, ...own }, others], [{ ...was, ...own }, []], text);
  }
});

test('health.undo_change: the undo of a new dose or another medicine lets both stand, and asks again', async (t) => {
  for (const [text, found, options, line] of [
    [
      'My ramipril is 10 mg now',
      grave('medication/ramipril', '10 mg'),
      ['Yes, 10 mg instead of 5 mg', 'Keep both'],
      'Ramipril is now 10 mg, not 5 mg.',
    ],
    [
      'I take metformin 500 mg instead of ramipril',
      grave('medication/metformin', '500 mg'),
      ['Yes, ramipril is over', 'Keep both'],
      'Ramipril is over.',
    ],
  ] as const) {
    const s = await told(t, RAMIPRIL, [text, { ...found, updates: row('5 mg') }]);
    const cards = () => s.cards().filter((c) => c.state === 'open');
    const both = ['5 mg', textOf(found['value'])];
    const [card] = cards();
    assert.deepEqual([open(s), card?.body['options']], [both, options], text);
    await s.tap(card?.id ?? '', options[0]);
    assert.deepEqual(open(s), both.slice(1), text);
    const [notice] = s.notices();
    assert.equal(notice?.body['text'], line);
    s.store.tx((tx) => unsettle(tx, s.ledger, notice?.id ?? ''));
    assert.deepEqual(open(s).sort(), [...both].sort(), text);
    const [again, ...more] = cards();
    assert.deepEqual([again?.body['options'], more], [options, []], text);
    await s.tap(again?.id ?? '', options[0]);
    assert.deepEqual(open(s), both.slice(1), text);
  }
});

test('ending.one_door: nothing of the pass but the judge makes an end, and only what applies it writes one', () => {
  const folder = new URL('../../src/memory/pass/', import.meta.url);
  const files = readdirSync(folder).filter((f) => f.endsWith('.ts'));
  const having = (what: RegExp): string[] =>
    files.filter((f) => what.test(readFileSync(new URL(f, folder), 'utf8'))).sort();
  assert.deepEqual(having(/\bas (?:unknown as )?End\b/), ['matter.ts']);
  // `capture.ts` does what the owner tapped on a card.
  assert.deepEqual(having(/ledger\.(?:close|end|write|narrow|restore)\(|superseded_by|valid_to = /), [
    'apply.ts',
    'capture.ts',
  ]);
  const capture = readFileSync(new URL('capture.ts', folder), 'utf8');
  const [before = ''] = capture.split('async answered(');
  assert.ok(!/ledger\.(?:close|end|write)\(/.test(before));
});

// -- What was only considered

const maybe = (value: string, more: JsonObject = {}): JsonObject =>
  trip(value, { stance: 'guessed', ...more });
const IN_MAY: Told = ['In May maybe Porto.', maybe('Porto')];
const IN_MAY_DE: Told = ['Im Mai vielleicht nach Porto.', maybe('nach Porto')];

test('guess.decided: what the owner only considered gives way to what they decided', async (t) => {
  for (const [first, [text, found]] of [
    [IN_MAY, ["It's Lisbon in May, booked.", trip('Lisbon')]],
    [IN_MAY, ["It's Lisbon in May, booked.", trip('Lisbon in May')]],
    [IN_MAY, ["It's Lisbon in May, booked.", fact('decision', 'Lisbon in May', { kind: 'decision' })]],
    [IN_MAY, ['In May we are going to Lisbon.', trip('Lisbon')]],
    [IN_MAY, ["It's Porto in May, booked.", trip('Porto in May')]],
    [IN_MAY, ["It's Porto, booked.", trip('Porto')]],
    [IN_MAY_DE, ['Im Mai wird es Lissabon, gebucht.', trip('Lissabon')]],
    [IN_MAY_DE, ['Es wird Lissabon im Mai, ist gebucht.', trip('Lissabon im Mai')]],
    [
      ['Maybe Porto for our anniversary.', maybe('Porto')],
      ['For our anniversary we booked Lisbon.', trip('Lisbon')],
    ],
    [
      ['Vielleicht Porto für den Hochzeitstag.', maybe('Porto')],
      ['Für den Hochzeitstag ist jetzt Lissabon gebucht.', trip('Lissabon')],
    ],
  ] as [Told, [string, JsonObject]][]) {
    const considered = textOf(first[1]?.['value']);
    // Both in one chat, where the reading is shown what was just said.
    const s = captureLab(t);
    const chat = s.chat();
    s.writer = () => first.slice(1) as JsonObject[];
    await s.say(chat, first[0]);
    s.writer = () => [{ ...found, updates: row(considered) }];
    await s.say(chat, text);
    const about = `${first[0]} ${text}`;
    assert.deepEqual([open(s), s.cards().length], [[found['value']], 0], about);
    const [guess] = s.facts();
    assert.equal(
      guess?.supersededBy,
      s.facts('valid_to IS NULL')[0]?.id,
      `${about}: it stays in the history`,
    );
    assert.equal(s.facts('valid_to IS NULL')[0]?.unsure, false, about);
  }
});

test('guess.care: a guess gives way to nothing else, and takes no place itself', async (t) => {
  for (const [first, [text, found], named] of [
    [IN_MAY, ["It's Lisbon in May, booked.", trip('Lisbon')], false],
    [IN_MAY, ["It's Lisbon in June, booked.", trip('Lisbon')], true],
    [IN_MAY_DE, ['Im Juni wird es Lissabon, gebucht.', trip('Lissabon')], true],
    [IN_MAY, ['In May my sister goes to Lisbon.', trip('Lisbon', { subject: 'my sister' })], true],
    [IN_MAY, ['In May I have the dentist, booked.', fact('appointment', 'the dentist')], true],
    [IN_MAY, ['I also go to Lisbon in May.', trip('Lisbon')], true],
    [IN_MAY, ['Or perhaps Faro in May.', maybe('Faro')], true],
    [["It's Lisbon in May, booked.", trip('Lisbon')], ['In May maybe Porto.', maybe('Porto')], true],
    [
      ['Im Mai wird es Lissabon.', trip('Lissabon')],
      ['Im Mai vielleicht nach Porto.', maybe('nach Porto')],
      true,
    ],
    // One decision takes the place of another only with a word of change.
    [["It's Lisbon in May, booked.", trip('Lisbon')], ['Porto in May is booked.', trip('Porto')], true],
    [['Im Mai wird es Lissabon.', trip('Lissabon')], ['Porto im Mai ist gebucht.', trip('Porto')], true],
  ] as [Told, [string, JsonObject], boolean][]) {
    const s = captureLab(t);
    const chat = s.chat();
    const known = textOf(first[1]?.['value']);
    s.writer = () => first.slice(1) as JsonObject[];
    await s.say(chat, first[0]);
    s.writer = () => [{ ...found, updates: named ? row(known) : null }];
    await s.say(chat, text);
    assert.deepEqual([open(s), s.cards().length], [[known, found['value']], 0], `${first[0]} ${text}`);
  }
});

// -- N11: what is told to one bot alone stands in no row that others see

test('aside.nowhere: words for one bot alone stand in no text that another bot can be shown', async (t) => {
  const aside = 'Idris will be let go';
  const van = (more: JsonObject = {}): JsonObject =>
    fact('decision', '800 euros', { kind: 'decision', ...more });
  const idris = fact('leaves', 'let go', { subject: 'Idris', who: 'only_you' });
  for (const text of [
    `We also decided on 800 euros for the van, and just between us ${aside}`,
    `We also decided on 800 euros for the van, just between us, ${aside}`,
    `Just between us ${aside}, and we decided on 800 euros for the van`,
    `We decided on 800 euros for the van because ${aside}, that is only for you`,
    `Wir haben 800 euros für den Van beschlossen, und unter uns: ${aside}`,
  ])
    for (const found of [
      [van()],
      [van(), idris],
      [van({ value: text }), idris],
      [van({ reason: aside }), idris],
    ]) {
      const s = await told(
        t,
        [
          'We decided on 5000 euros for the booth',
          fact('decision/booth', '5000 euros', { kind: 'decision' }),
        ],
        [text, ...found],
      );
      const shared = s.facts().filter((f) => f.knownTo === null);
      const texts = JSON.stringify(shared.map((f) => [f.subject, f.predicate, f.value, f.reason]));
      assert.ok(!/idris|let go/i.test(texts), `${text}: ${texts}`);
      const stored = s.store.readTx((r) =>
        r
          .prepare(
            'SELECT x.head, x.text FROM recall_fts x JOIN facts f ON f.n * 2 = x.rowid WHERE f.known_to IS NULL',
          )
          .all(),
      );
      assert.ok(!/idris|let go/i.test(JSON.stringify(stored)), text);
    }
});

test('aside.whole: the words hold for the whole message, and alone for the one before it', async (t) => {
  const van = (more: JsonObject = {}): JsonObject => fact('price', '800 euros', { subject: 'van', ...more });
  const sack = (more: JsonObject = {}): JsonObject =>
    fact('leaves', 'the sack', { subject: 'Idris', ...more });
  const only = { who: 'only_you' };
  for (const [text, ...items] of [
    ['The van is 800 euros. This is just between us. Idris gets the sack.', van(), sack()],
    ['Der Van kostet 800 euros. Das bleibt unter uns. Idris fliegt, the sack.', van(), sack()],
    [
      'The van is 800 euros because Idris gets the sack, but that stays between you and me',
      van({ reason: 'Idris gets the sack' }),
      sack(only),
    ],
    // Here only the reading says so.
    ['The van is 800 euros because Idris gets the sack', van({ reason: 'Idris gets the sack' }), sack(only)],
    [
      'The van is 800 euros since Idris gets the sack, just between us',
      van({ predicate: 'decision/van since idris gets the sack' }),
      van({ subject: 'the van, as Idris gets the sack' }),
      van({ value: '800 euros since Idris gets the sack' }),
    ],
  ] as Told[]) {
    const s = await told(t, [text, ...items]);
    const known = s.facts().map((f) => f.knownTo);
    assert.ok(
      known.length > 0 && known.every((k) => k?.join() === 'one'),
      `${text}: ${JSON.stringify(known)}`,
    );
  }
  for (const [minutes, last, knows] of [
    [9, 'Just between us', ['one']],
    [9, 'Das bleibt unter uns.', ['one']],
    [9, 'Thanks', null],
  ] as const) {
    const s = captureLab(t);
    const chat = s.chat();
    s.writer = () => [van(), sack()];
    await s.say(chat, 'The van is 800 euros. Idris gets the sack.');
    s.clock.set(minutes * 60_000);
    s.writer = () => [];
    await s.say(chat, last);
    assert.deepEqual([s.facts().map((f) => f.knownTo), s.cards()], [[knows, knows], []], last);
  }
  // Later than that, two things are a question.
  const s = captureLab(t);
  const chat = s.chat();
  s.writer = () => [van(), sack()];
  await s.say(chat, 'The van is 800 euros. Idris gets the sack.');
  s.clock.set(11 * 60_000);
  s.writer = () => [];
  await s.say(chat, 'Just between us');
  assert.deepEqual([s.facts().map((f) => f.knownTo), s.cards().length], [[null, null], 1]);
});

test('aside.languages: the words alone are enough to keep a thing with one bot', async (t) => {
  for (const text of [
    'Unter uns gesagt, ich verlasse die Firma',
    'Unter uns: ich verlasse die Firma',
    'Nur für dich: ich verlasse die Firma',
    'Sag das keinem, aber ich verlasse die Firma',
    'Ich verlasse die Firma. Sag das niemandem.',
    'Ich verlasse die Firma, das bleibt unter uns',
    "Don't tell anyone, but ich verlasse die Firma",
    'Entre nous, ich verlasse die Firma',
    'Entre nosotros, ich verlasse die Firma',
  ]) {
    const s = await told(t, [text, fact('plans', 'verlasse die Firma')]);
    assert.deepEqual(s.facts()[0]?.knownTo, ['one'], text);
  }
});

// -- N14: a time belongs to its own clause

test('times.after: "until" holds for the clause in which it stands', async (t) => {
  for (const [text, predicate, value] of [
    ['Moved to Lisbon after I lived in Porto until March 2026', 'lives_in', 'Lisbon'],
    ['I was at Numbat until May 2026 then Fennel took me on', 'employer', 'Fennel'],
    ['I lived in Porto until March 2026 before I moved to Lisbon', 'lives_in', 'Lisbon'],
    ['Ich bin nach Lissabon gezogen, nachdem ich until March 2026 in Porto war', 'lives_in', 'Lissabon'],
  ] as const) {
    const s = await told(t, [text, fact(predicate, value)]);
    assert.deepEqual([s.facts()[0]?.value, s.facts()[0]?.validTo], [value, null], text);
  }
});

test('ending.guard: the database refuses what the code would not do, and a refused ending loses no words', (t) => {
  const s = captureLab(t);
  const keep = (subject: string, predicate: string, value: string, more: object = {}): string =>
    s.keep({ subject, predicate, value, origin: 'owner', ...more }).id;
  const [idris, mika] = [keep('Idris', 'size/shoe', '44'), keep('Mika', 'size/shoe', '40')];
  assert.throws(
    () =>
      s.store.tx((tx) =>
        tx.prepare('UPDATE facts SET valid_to = 1, superseded_by = ? WHERE id = ?').run([mika, idris]),
      ),
    /only the owner replaces/,
  );
  // Named all the same, it is written beside.
  keep('Mika', 'size/hat', '58', { instead: idris });
  keep('Idris', 'drives', 'a Volvo', { instead: idris });
  keep('Idris', 'size/shoe', '45');
  assert.deepEqual(open(s), ['44', '40', '58', 'a Volvo', '45']);
  keep('IDRIS', 'size/shoe', '46', { instead: idris });
  assert.ok(!open(s).includes('44'));
});
