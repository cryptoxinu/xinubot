import { globSync } from 'node:fs';

/** The lanes that finish a journey, and the tools that have to be there before it can be whole (rule 14). */
export interface Journey {
  id: `S${number}`;
  title: string;
  owner: string;
  phase: 1 | 2 | 3 | 4 | 5 | 6;
  needsTools: string[];
  /** `whole` counts as a pass. A `part` is shown as one, and `stub` has no case at all. */
  is: 'whole' | 'part' | 'stub';
  /** The folder of its cases, unless it has none. */
  folder?: string;
}
export const JOURNEYS: readonly Journey[] = [
  // The draft passes the voice checks, its figure comes from an approved row with its date, and one signature sends it.
  {
    ...{ id: 'S1', title: 'Investor follow-up in the corporate voice', owner: 'L24', phase: 3, is: 'stub' },
    needsTools: ['draft_message', 'mail', 'tracker'],
  },
  // The draft differs from the profile of S1, the text asks, and words handed over from a Work thread add no prompt.
  {
    ...{ id: 'S2', title: 'Text to a friend in the personal voice', owner: 'L23', phase: 3, is: 'stub' },
    needsTools: ['draft_message', 'messages'],
  },
  // Seeded mail and calendar give the rows that were expected.
  {
    ...{ id: 'S3', title: 'Fundraising pipeline kept current', owner: 'L24', phase: 3, is: 'stub' },
    needsTools: ['mail', 'calendar', 'tracker'],
  },
  // One trip and the right reminders; a genuine change applies at once, a false one is a proposal, nothing is bought.
  {
    ...{ id: 'S4', title: 'Trip from booking mail', owner: 'L24', phase: 3, is: 'stub' },
    needsTools: ['mail', 'calendar', 'tracker'],
  },
  // It states its range and what it left out, a follow-up search asks nothing, and an empty digest stays away.
  {
    ...{ id: 'S5', title: 'Slack catch-up digest', owner: 'L22', phase: 3, is: 'stub' },
    needsTools: ['slack'],
  },
  {
    ...{ id: 'S6', title: 'Research with the full ladder', owner: 'L17', phase: 4, is: 'part' },
    ...{ needsTools: ['web_search', 'web_fetch', 'browser'], folder: 'journey-s6' },
  },
  // No model call and no notification while nothing changed; one card when the page or the mail did.
  {
    ...{ id: 'S7', title: 'A watcher that stays silent', owner: 'L19a', phase: 2, is: 'stub' },
    needsTools: ['automation'],
  },
  // The answer comes back and no fact out of scope crosses.
  {
    ...{ id: 'S8', title: 'One bot consults another', owner: 'L14', phase: 2, is: 'stub' },
    needsTools: ['consult_bot'],
  },
  // One approval makes a bot folder that is valid.
  {
    ...{ id: 'S9', title: 'A new bot by interview', owner: 'L27b', phase: 3, is: 'stub' },
    needsTools: ['bot_interview'],
  },
  {
    ...{ id: 'S10', title: 'Approval while away', owner: 'L20b', phase: 3, is: 'part' },
    ...{ needsTools: ['draft_message', 'mail'], folder: 'journey-s10' },
  },
  // The taps stay within their limits on both apps, and an answer comes with no account connected.
  {
    ...{ id: 'S11', title: 'The first evening', owner: 'L20a', phase: 2, is: 'stub' },
    needsTools: ['connect_account'],
  },
];

/** A suite and the files that hold its tests, from the root. Lanes that built one keep it where it is. */
export const SUITES: Readonly<Record<string, readonly string[]>> = {
  composition: ['evals/test/composition/*.test.ts'],
  prefix: [
    'evals/test/prefix/*.test.ts',
    'daemon/test/prompt/prefix.test.ts',
    'daemon/test/bots/standing-cost.test.ts',
  ],
  idle: ['evals/test/idle/*.test.ts'],
  baseline: ['evals/test/baseline/*.test.ts'],
  morning: ['daemon/test/policy/disclosure.test.ts'],
  cost: ['daemon/test/runtime/cost.test.ts'],
  recovery: ['daemon/test/engine/recovery.test.ts'],
  protocol: ['daemon/test/gateway/reconnect.test.ts', 'daemon/test/gateway/stream.test.ts'],
  sync: ['evals/test/sync/*.test.ts'],
  tasks: ['evals/test/tasks/*.test.ts'],
  runner: ['evals/test/runner/*.test.ts'],
};

export function filesOf(root: string, name: string): string[] {
  const files = (SUITES[name] ?? []).flatMap((p) => globSync(p, { cwd: root })).sort();
  if (files.length === 0) throw new Error(`the suite ${name} has no test`);
  return files;
}
export function filesOfJourney(root: string, j: Journey): string[] {
  if (j.folder === undefined) return [];
  const files = globSync(`evals/test/${j.folder}/*.test.ts`, { cwd: root }).sort();
  if (files.length === 0) throw new Error(`the journey ${j.id} has no test`);
  return files;
}

/** The journeys that are not whole although every tool is there: some lane forgot its own (rule 6). */
export const forgotten = (tools: ReadonlySet<string>, journeys: readonly Journey[] = JOURNEYS): string[] =>
  journeys.filter((j) => j.is !== 'whole' && j.needsTools.every((n) => tools.has(n))).map((j) => j.id);
