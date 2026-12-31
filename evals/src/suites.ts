import { globSync } from 'node:fs';

/**
 * The lanes that finish a journey, and the tools that have to be there before it can be whole, each by its name or as
 * `tool.operation` (rule 14). Its cases are the test files in `evals/test/journey-<id>/`: with none it is not built.
 */
export interface Journey {
  id: `S${number}`;
  title: string;
  owner: string;
  phase: 1 | 2 | 3 | 4 | 5 | 6;
  needsTools: string[];
  /** Its cases are all there, so they count as a pass. Without this they are shown as a part. */
  whole?: true;
}
export const JOURNEYS: readonly Journey[] = [
  // The draft passes the voice checks, its figure comes from an approved row with its date, and one signature sends it.
  {
    ...{ id: 'S1', title: 'Investor follow-up in the corporate voice', owner: 'L24', phase: 3 },
    needsTools: ['draft_message', 'mail.archive', 'tracker', 'calendar'],
    whole: true,
  },
  // The draft differs from the profile of S1, the text asks, and words handed over from a Work thread add no prompt.
  {
    ...{ id: 'S2', title: 'Text to a friend in the personal voice', owner: 'L23', phase: 3 },
    needsTools: ['draft_message', 'messages'],
    whole: true,
  },
  // Seeded mail and calendar give the rows that were expected.
  {
    ...{ id: 'S3', title: 'Fundraising pipeline kept current', owner: 'L24', phase: 3 },
    ...{ needsTools: ['mail', 'calendar', 'tracker'], whole: true },
  },
  // One trip and the right reminders; a genuine change applies at once, a false one is a proposal, nothing is bought.
  {
    ...{ id: 'S4', title: 'Trip from booking mail', owner: 'L24', phase: 3 },
    ...{ needsTools: ['mail', 'calendar', 'tracker'], whole: true },
  },
  // It states its range and what it left out, a follow-up search asks nothing, and an empty digest stays away.
  {
    ...{ id: 'S5', title: 'Slack catch-up digest', owner: 'L22', phase: 3 },
    ...{ needsTools: ['slack'], whole: true },
  },
  {
    ...{ id: 'S6', title: 'Research with the full ladder', owner: 'L17', phase: 4 },
    ...{ needsTools: ['web_search', 'web_fetch', 'browser'], whole: true },
  },
  // No model call and no notification while nothing changed; one card when the page or the mail did.
  {
    ...{ id: 'S7', title: 'A watcher that stays silent', owner: 'L19a', phase: 2 },
    ...{ needsTools: ['schedule'], whole: true },
  },
  // The answer comes back and no fact out of scope crosses.
  {
    ...{ id: 'S8', title: 'One bot consults another', owner: 'L14', phase: 2 },
    ...{ needsTools: ['consult_bot'], whole: true },
  },
  // One signature makes a bot folder that is valid, which speaks first, and a revert from the phone takes it back.
  {
    ...{ id: 'S9', title: 'A new bot by interview', owner: 'L27b', phase: 3 },
    ...{ needsTools: ['bot_admin.create'], whole: true },
  },
  // `mail` alone only reads. The lane that lets a draft go out by mail also brings `mail.archive`.
  {
    ...{ id: 'S10', title: 'Approval while away', owner: 'L20b', phase: 3 },
    ...{ needsTools: ['draft_message', 'mail.archive'], whole: true },
  },
  // The taps stay within their limits on both apps, and an answer comes with no account connected.
  {
    ...{ id: 'S11', title: 'The first evening', owner: 'L20a', phase: 2 },
    needsTools: ['connect_account'],
  },
  // Every line on one card, one submission with the drawn values, and "sent" only after the receipt of the site.
  {
    ...{ id: 'S12', title: 'An application through a form', owner: 'L46b', phase: 4 },
    needsTools: ['errand'],
  },
  // The sum comes from the rows, the two cells are set and nothing beside them, and Undo puts the file back.
  {
    ...{ id: 'S13', title: 'A figure from a workbook, and two cells changed', owner: 'L45b', phase: 3 },
    ...{ needsTools: ['sheet.edit'], whole: true },
  },
  // One sheet for the address that the bot found, then thirty reports with no question and no request to a model.
  {
    ...{ id: 'S14', title: 'A system built on request', owner: 'L41a', phase: 3 },
    ...{ needsTools: ['system.try', 'system.propose'], whole: true },
  },
];

/** A suite and the files that hold its tests, from the root. Lanes that built one keep it where it is. */
export const SUITES: Readonly<Record<string, readonly string[]>> = {
  // The second one opens a real Chrome, and this suite is the one that a Mac runs.
  composition: ['evals/test/composition/*.test.ts', 'evals/test/journey-s6/*.chrome.test.ts'],
  prefix: [
    'evals/test/prefix/*.test.ts',
    'daemon/test/prompt/prefix.test.ts',
    'daemon/test/bots/standing-cost.test.ts',
  ],
  idle: ['evals/test/idle/*.test.ts'],
  baseline: ['evals/test/baseline/*.test.ts'],
  morning: ['daemon/test/policy/disclosure.test.ts'],
  cost: ['daemon/test/runtime/cost.test.ts', 'evals/test/cost/*.test.ts'],
  recovery: ['daemon/test/engine/recovery.test.ts'],
  protocol: ['daemon/test/gateway/reconnect.test.ts', 'daemon/test/gateway/stream.test.ts'],
  sync: ['evals/test/sync/*.test.ts'],
  tasks: ['evals/test/tasks/*.test.ts'],
  month: ['evals/test/month/*.test.ts'],
  runner: ['evals/test/runner/*.test.ts'],
  taught: [
    'evals/test/journey-s26/*.test.ts',
    'evals/test/journey-oj31/*.test.ts',
    'evals/test/journey-oj32/*.test.ts',
  ],
  'plan-300': ['evals/test/plan-300/*.test.ts'],
  attention: ['evals/test/attention/*.test.ts'],
};

export function filesOf(root: string, name: string): string[] {
  const files = (SUITES[name] ?? []).flatMap((p) => globSync(p, { cwd: root })).sort();
  if (files.length === 0) throw new Error(`the suite ${name} has no test`);
  return files;
}
const folderOf = (j: Pick<Journey, 'id'>): string => `journey-${j.id.toLowerCase()}`;
export const isOf = (j: Pick<Journey, 'id'>, file: string): boolean => file.includes(`/${folderOf(j)}/`);
export const filesOfJourney = (root: string, j: Pick<Journey, 'id'>): string[] =>
  globSync(`evals/test/${folderOf(j)}/*.test.ts`, { cwd: root }).sort();

/** The journeys that are not whole although every tool is there: some lane forgot its own (rule 6). */
export const forgotten = (
  tools: ReadonlySet<string>,
  root: string,
  journeys: readonly Journey[] = JOURNEYS,
): string[] =>
  journeys
    .filter((j) => j.whole !== true || filesOfJourney(root, j).length === 0)
    .filter((j) => j.needsTools.every((n) => tools.has(n)))
    .map((j) => j.id);
