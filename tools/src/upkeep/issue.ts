import type { Kind, List, Thing } from './list.ts';

export const TITLE = 'Upkeep';
/** GitHub's own name for a run of a workflow. Anybody may open an issue, and one of theirs is never taken for ours. */
const OURS = 'github-actions[bot]';

const code = (text: string): string => `\`${text}\``;
const newer = ({ name, have, newest = '', on }: Thing): string =>
  `${code(name)} ${code(have)}: ${code(newest)} is ${on === undefined ? 'there' : `out since ${on}`}.`;

/** Each sentence is ours. What was found stands in it as code, so that it can neither call anybody nor lead anywhere. */
const NOW: readonly [Kind, (t: Thing) => string][] = [
  ['fault', ({ name, have }) => `${code(name)} ${code(have)} has a published fault.`],
  [
    'roots',
    () =>
      'Sigstore has other roots than `daemon/src/update/trusted-root.json`. Take the new file, and make a release soon.',
  ],
  ['ends', ({ name, on = '' }) => `${code(name)} ends on ${on}, and nothing here may need it then.`],
  ['gone', ({ name }) => `GitHub has no machine ${code(name)} any more.`],
  ['read', ({ name, on = '' }) => `${code(name)}: nobody has read its pages since ${on}.`],
  [
    'marks',
    ({ name, on = '' }) =>
      `${code(name)}: its maker no longer marks every release as a first try, as one of ${on} shows. Take \`allMarkedFirstTry\` out of its entry in \`tools/pinned-tools.json\`.`,
  ],
];
const LATER: readonly [Kind, string][] = [
  ['node', 'Node'],
  ['program', 'Programs that come along'],
  ['action', 'Actions'],
  ['swift', 'Swift packages'],
  ['package', 'Packages'],
];

/** What is held on purpose is named, and is nothing to do. */
const isLeft = ({ things, unread }: List): boolean =>
  unread.length > 0 || things.some(({ kind }) => kind !== 'held');

/** Null: there is nothing to say, and everybody has answered. */
export function wordsOf({ day, things, unread }: List): string | null {
  if (things.length === 0 && unread.length === 0) return null;
  const of = (kind: Kind): Thing[] => things.filter((t) => t.kind === kind);
  const now = NOW.flatMap(([kind, says]) => of(kind).map((t) => `- ${says(t)}`));
  const later = LATER.flatMap(([kind, title]) => {
    const its = of(kind);
    return its.length === 0 ? [] : [`### ${title}`, '', ...its.map((t) => `- ${newer(t)}`), ''];
  });
  const [systems, held] = [of('system'), of('held')];
  return [
    `What Xinu Bot stands on, looked at on ${day}. This text is written anew each month, and the issue closes by itself once nothing is left.`,
    'How each of these is brought up to date stands in `docs/MAINTAIN.md` under "After a year away".',
    '',
    ...(now.length === 0 ? [] : ['## Needed now', '', ...now, '']),
    ...(later.length === 0
      ? []
      : ['## Can wait', '', 'Each has been out for a week at least.', '', ...later]),
    ...(systems.length === 0
      ? []
      : [
          '## Machines of GitHub',
          '',
          'GitHub does not say since when. Wait a week before you take one.',
          '',
          ...systems.map((t) => `- ${newer(t)}`),
          '',
        ]),
    ...(held.length === 0
      ? []
      : [
          '## Held',
          '',
          'A newer one is not taken on purpose, so this does not keep the issue open. The reason stands under `held` at its entry in `tools/pinned-tools.json`. From that day on, or once a fault is published for the version that we have, it is work again. If the reason still holds then, write the new day there.',
          '',
          ...held.map(
            ({ name, have, newest = '', on = '' }) =>
              `- ${code(name)} ${code(have)}: held until ${on}. ${code(newest)} is out.`,
          ),
          '',
        ]),
    ...(unread.length === 0
      ? []
      : [
          '## Not known',
          '',
          'Nobody answered there, or in a new way, or without a full release that has been out for a week:',
          '',
          ...unread.map((n) => `- ${code(n)}`),
          '',
        ]),
  ].join('\n');
}

export interface Issue {
  number: number;
  title: string;
  state: string;
  user: { login: string } | null;
  pull_request?: unknown;
}
export type Send = (method: 'GET' | 'POST' | 'PATCH', path: string, body?: object) => Promise<unknown>;

/** One issue for ever: written the first time, then brought up to date, closed and opened again. */
export async function writeIssue(send: Send, list: List): Promise<string> {
  const ours = `issues?state=all&creator=${encodeURIComponent(OURS)}&sort=created&direction=asc&per_page=100`;
  const issue = ((await send('GET', ours)) as Issue[]).find(
    (i) => i.title === TITLE && i.user?.login === OURS && i.pull_request === undefined,
  );
  const body = wordsOf(list);
  if (!isLeft(list)) {
    if (issue === undefined || issue.state === 'closed') return 'nothing is left to do';
    const last = { ...(body === null ? {} : { body }), state: 'closed', state_reason: 'completed' };
    await send('PATCH', `issues/${issue.number}`, last);
    return 'closed, as nothing is left to do';
  }
  if (issue === undefined) {
    await send('POST', 'issues', { title: TITLE, body });
    return 'written';
  }
  await send('PATCH', `issues/${issue.number}`, { body, state: 'open' });
  return 'brought up to date';
}
