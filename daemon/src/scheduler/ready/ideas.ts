import type { ReadyAbout, ReadyWhen } from '@xinu/proto';
import { DISK_ROOM } from './free-disk.ts';
import {
  type Filled,
  type Made,
  birthdays,
  code,
  day,
  daysBefore,
  each,
  monthly,
  page,
  work,
} from './made.ts';

/** Work that is ready to be switched on: the owner picks one and fills in when, and about what. */
export interface Idea {
  id: string;
  web?: true;
  title: string;
  line: string;
  when: ReadyWhen;
  about?: ReadyAbout;
  /** Tools without which it can do nothing. A bot that may not use one of them is not offered it. */
  needs?: readonly string[];
  /** It asks for several things, each of its own, so having one takes the offer from nobody. */
  many?: true;
  make(f: Filled): Made;
}

const WEEKDAYS = '1-5';
/** These ideas share their names with starter files in older homes. */
export const isStarter = (id: string): boolean => id === 'week-ahead' || id === 'morning-brief';
/** What the owner wrote, as a part of what they sign. */
const first = (about: string): string => `The owner said what matters to them here: “${about}”.`;

/** In the order in which they are shown. */
export const IDEAS: readonly Idea[] = [
  {
    id: 'morning-brief',
    ...{ title: 'Morning card', line: 'Today’s deadlines, replies and changes' },
    when: { kind: 'time', ask: 'On weekdays at', usual: '07:30' },
    about: { kind: 'text', ask: 'What comes first?', usual: 'what is due today and what waits for me' },
    make: (f) =>
      work(f, {
        ...{ name: 'Morning card', trigger: each(f.at, WEEKDAYS), brief: true, notify: 'push' },
        prompt: `Write the card for today: what is due, what waits for an answer, and what changed since yesterday. ${first(f.about)} Put that first. Leave out a part with nothing in it.`,
        why: 'The things of a day differ each morning and have to be weighed against each other.',
        tools: ['memory.search', 'task.list', 'tracker.query', 'calendar.list'],
      }),
  },
  {
    id: 'week-ahead',
    ...{ title: 'The week ahead', line: 'Open promises and upcoming dates' },
    when: { kind: 'week', ask: 'Every week on', usual: '17:00', day: 0 },
    about: { kind: 'text', ask: 'About what?', usual: 'everything that is open' },
    make: (f) =>
      work(f, {
        ...{ name: 'The week ahead', trigger: each(f.at, String(f.day)) },
        prompt: `List what was promised in the last seven days and is still open, then what has a date in the next seven days. ${first(f.about)} At most ten lines, the most urgent first, each with where you have it from.`,
        why: 'What counts as a promise can only be read from the text of the conversations.',
        tools: ['memory.search', 'task.list', 'tracker.query', 'schedule.list', 'calendar.list'],
      }),
  },
  {
    id: 'slack-digest',
    needs: ['slack.history', 'slack.thread'],
    ...{ title: 'What is new in Slack', line: 'Questions and decisions, in the morning card' },
    when: { kind: 'time', ask: 'On weekdays at', usual: '07:25' },
    make: (f) =>
      work(f, {
        // The morning card names the part after it.
        ...{ name: 'Slack', trigger: each(f.at, WEEKDAYS), notify: 'brief' },
        gate: { builtin: 'slack.unread', params: {} },
        prompt:
          'Make one digest of what the check before this run has found in Slack: first what waits for an answer of the owner, then what was decided, then what is good to know. Post nothing and answer nobody.',
        why: 'Whether a message asks for an answer or decides something can only be read from its words.',
        tools: ['slack.history', 'slack.thread'],
      }),
  },
  {
    id: 'trial-ends',
    many: true,
    ...{ title: 'A free trial ends', line: 'A reminder up to two days before you pay' },
    when: { kind: 'date', ask: 'It ends on' },
    about: { kind: 'text', ask: 'Which one?', example: 'the film service' },
    make: (f) => ({
      reminders: [
        {
          text: `The free trial of ${f.about} ends on ${day(f.at)}. Cancel it before then if you do not want to pay.`,
          when: daysBefore(f, [2, 1, 0]),
        },
      ],
    }),
  },
  {
    id: 'subscription-dearer',
    needs: ['mail.search', 'mail.read'],
    ...{ title: 'Subscription price increases', line: 'Compare each new bill with the previous one' },
    when: { kind: 'time', ask: 'Every day at', usual: '08:00' },
    about: { kind: 'text', ask: 'Which ones?', usual: 'all of them' },
    make: (f) =>
      work(f, {
        ...{ name: 'Subscription price increases', trigger: each(f.at) },
        prompt: `Search the mail of the last two days for bills and notices of subscriptions. Compare each price with the bill before from the same sender. ${first(f.about)} Tell the owner only of a price that went up or will go up: the service, the old price, the new one, from when, and the mail that says so. Otherwise end without a card.`,
        why: 'Every sender words its bills in another way, so no rule finds the price in all of them.',
        tools: ['mail.search', 'mail.read', 'memory.search', 'tracker.query'],
      }),
  },
  {
    id: 'unused-subscriptions',
    ...{
      title: 'Subscriptions you do not use',
      line: 'A monthly review of what you could cancel',
    },
    when: { kind: 'time', ask: 'On the first of the month at', usual: '09:00' },
    about: { kind: 'text', ask: 'Which ones?', usual: 'all of them' },
    make: (f) =>
      work(f, {
        ...{ name: 'Subscriptions you do not use', trigger: monthly(f.at) },
        prompt: `List the subscriptions that the owner pays for, as far as you know them from your trackers, your memory and, where you have it, the mail. ${first(f.about)} For each say the price, when it renews and the last sign that it was used, with where you have it from; say so when you know of none. Name those that could go, dearest first, and what they cost a year. If you know of no subscription at all, ask once for the list. Cancel nothing.`,
        why: 'What a subscription is and whether it is used stands in notes and mails, not in one place.',
        tools: ['tracker.query', 'memory.search', 'mail.search', 'mail.read'],
      }),
  },
  {
    id: 'price-fell',
    web: true,
    many: true,
    ...{ title: 'Price drop after purchase', line: 'Watch a price until the return deadline' },
    when: { kind: 'date', ask: 'You can return it until' },
    about: { kind: 'link', ask: 'Where is it sold?', example: 'https://shop.example/lamp' },
    make: (f) =>
      work(f, {
        ...{ name: 'Price drop after purchase', trigger: page(f.about, 6 * 60), notify: 'push' },
        prompt: `The owner can return the item on this page until ${day(f.at)}. Tell them only when the price has fallen since the previous check: the old price, the new one and the page. Otherwise end without a card.`,
        tools: [],
        until: f.at,
      }),
  },
  {
    id: 'receipts',
    needs: ['mail.search', 'mail.read', 'tracker.query', 'tracker.upsert'],
    ...{ title: 'Receipts into a list', line: 'Save receipts from email in a table' },
    when: { kind: 'time', ask: 'Every day at', usual: '20:00' },
    about: { kind: 'text', ask: 'Which ones?', usual: 'all of them' },
    make: (f) =>
      work(f, {
        ...{ name: 'Receipts into a list', trigger: each(f.at) },
        prompt: `Search the mail of the last two days for receipts and bills that were paid. ${first(f.about)} Put each into the tracker \`receipts\` with the id of its mail as the source, one row for each, and leave out what is there already. Tell the owner only when a receipt could not be read, or when the answer says that a row may be the same purchase as another. Otherwise end without a card.`,
        why: 'Every shop words its receipts in another way, so no rule reads all of them.',
        tools: ['mail.search', 'mail.read', 'tracker.query', 'tracker.upsert'],
      }),
  },
  {
    id: 'next-meeting',
    needs: ['calendar.list'],
    ...{ title: 'Ready for the next meeting', line: 'Guests, past notes and open questions' },
    when: { kind: 'time', ask: 'On weekdays at', usual: '07:00' },
    about: { kind: 'text', ask: 'Which meetings?', usual: 'all with other people' },
    make: (f) =>
      work(f, {
        ...{ name: 'Ready for the next meeting', trigger: each(f.at, WEEKDAYS), notify: 'inbox' },
        prompt: `Look at the meetings of today. ${first(f.about)} For each write who comes, what was said the last time, and what is still open between them and the owner. At most five lines for each. When there is no such meeting, end without a card.`,
        why: 'What matters before a meeting has to be read out of mails, notes and earlier talks.',
        tools: ['calendar.list', 'mail.search', 'mail.read', 'memory.search', 'task.list', 'tracker.query'],
      }),
  },
  {
    id: 'unanswered-mails',
    needs: ['mail.search', 'mail.read'],
    ...{
      title: 'Unanswered email',
      line: 'Questions waiting at least two days for a reply',
    },
    when: { kind: 'time', ask: 'On weekdays at', usual: '16:00' },
    about: { kind: 'text', ask: 'From whom?', usual: 'everybody who asked me something' },
    make: (f) =>
      work(f, {
        ...{ name: 'Unanswered email', trigger: each(f.at, WEEKDAYS) },
        prompt: `Look through the mail of the last two weeks for messages that ask something of the owner and have had no answer for two days or more. ${first(f.about)} One line for each: who, what they ask, since when. The most urgent first, at most ten. Leave out newsletters and what a machine sent. When there is none, end without a card.`,
        why: 'Whether a mail asks for an answer can only be read from its words.',
        tools: ['mail.search', 'mail.read', 'mail.thread', 'memory.search'],
      }),
  },
  {
    id: 'page-changed',
    web: true,
    many: true,
    ...{ title: 'A page changed', line: 'Summarize changes to a web page' },
    when: {
      ...{ kind: 'choice', ask: 'Check', usual: '360' },
      options: [
        { value: '60', label: 'every hour' },
        { value: '360', label: 'four times a day' },
        { value: '1440', label: 'once a day' },
      ],
    },
    about: { kind: 'link', ask: 'Which page?', example: 'https://town.example/news' },
    make: (f) =>
      work(f, {
        ...{ name: 'A page changed', trigger: page(f.about, Number(f.at)) },
        prompt:
          'Say in at most three lines what is new on this page, with its address. When only the date, a counter or an advertisement changed, end without a card.',
        tools: [],
      }),
  },
  {
    id: 'birthday',
    many: true,
    ...{ title: 'A birthday comes up', line: 'A week before, every year' },
    when: { kind: 'date', ask: 'The birthday is on' },
    about: { kind: 'text', ask: 'Whose?', example: 'my sister' },
    make: (f) => ({ reminders: birthdays(f, 7) }),
  },
  {
    id: 'disk-full',
    ...{ title: 'The disk gets full', line: 'An alert when your Mac is low on space' },
    when: {
      ...{ kind: 'choice', ask: 'When free space falls below', usual: '20' },
      options: ['10', '20', '50', '100'].map((value) => ({ value, label: `${value} GB` })),
    },
    make: (f) =>
      code(f, {
        ...{ name: 'The disk gets full', runner: DISK_ROOM, params: { leastGb: Number(f.at) } },
        trigger: { kind: 'cron', expr: '20 * * * *', tz: 'owner' },
      }),
  },
];
