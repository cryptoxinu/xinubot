import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { GitHub, endedName } from './github.ts';
import type { Outside } from './outside.ts';

/**
 * The second half of a release (lane L33, rule 19): it hands in what was tried by hand on the signed draft, and how
 * GitHub is locked, which only an administrator sees. The workflow checks both with everything else, and then it waits for
 * the owner's word. Here nothing is published and no setting is changed.
 */

export const OFFER = 'release-offer.yml';
export const TRIALS = 'st69.json';
/** The words of drill 5 in `docs/operations/drills.md`, as `evals/update/evidence-lists.ts` has them too. */
export const ROUNDS = {
  apps: ['host', 'client'],
  places: ['host', 'node'],
  builds: ['published', 'updated', 'returned'],
  tries: ['click', 'type', 'script', 'link', 'capture', 'observe', 'other_target'],
} as const;
/** The environments that a release goes through. */
export const ROOMS = ['release', 'offer', 'testflight'] as const;
/** GitHub takes no more than this with one start. */
const MOST = 60_000;
/** How old the trials may be, as the check of the release has it too. */
const WEEK = 7 * 24 * 60 * 60_000;

interface Head {
  v: 1;
  tag: string;
  commit: string;
  images: { host: string; client: string };
}
interface Round {
  app: string;
  place: string;
  build: string;
  tries: string[];
  posted: number | null;
  seen: number | null;
  signed: number | null;
}
interface Trials extends Head {
  made: string;
  refused: string[];
  runs: Round[];
}

/** Which build it is about and how its two apps are called, from the list that lies at the draft. */
function draftOf(o: Outside, repository: string, tag: string): { head: Head; ids: string[] } {
  const names = JSON.parse(
    o.gh(['release', 'list', '--repo', repository, '--limit', '1000', '--json', 'tagName,name']),
  ) as { tagName: string; name: string }[];
  const ended = endedName(tag.slice('mac-v'.length));
  if (names.some((r) => r.tagName === tag && r.name === ended))
    throw new Error(`You have let go of ${tag}, so it is offered to nobody. The next one: pnpm release`);
  const said = o.gh([
    ...['release', 'download', tag, '--repo', repository, '--pattern', 'release.json', '--output', '-'],
  ]);
  const list = JSON.parse(said) as Record<
    string,
    Partial<Record<'commit' | 'sha256' | 'bundleId', string>> | undefined
  >;
  const [host, client] = [list['host'], list['clientMac']];
  if (!host?.commit || !host.sha256 || !host.bundleId || !client?.sha256 || !client.bundleId)
    throw new Error(`The draft of ${tag} does not name both apps`);
  return {
    head: { v: 1, tag, commit: host.commit, images: { host: host.sha256, client: client.sha256 } },
    ids: [host.bundleId, client.bundleId],
  };
}

/** The twelve rounds: each app at each place with each build. */
const TWELVE = ROUNDS.apps.flatMap((app) =>
  ROUNDS.places.flatMap((place) => ROUNDS.builds.map((build) => ({ app, place, build }))),
);
const blank = (head: Head): Trials => ({
  ...head,
  made: new Date().toISOString(),
  refused: [],
  runs: TWELVE.map((round) => ({ ...round, tries: [], posted: null, seen: null, signed: null })),
});

const nameOf = (r: Pick<Round, 'app' | 'place' | 'build'>): string => `${r.app}, ${r.place}, ${r.build}`;

/** All that is missing on the sheet or too much, at once. What the numbers say is for the check of the release. */
function faultsOf(trials: Trials, ids: readonly string[]): string[] {
  const isWhole = (r: Round): boolean =>
    Array.isArray(r.tries) &&
    r.tries.length === ROUNDS.tries.length &&
    ROUNDS.tries.every((t) => r.tries.includes(t)) &&
    [r.posted, r.seen, r.signed].every((n) => typeof n === 'number');
  const [wanted, there] = [TWELVE.map(nameOf), trials.runs.map(nameOf)];
  const { refused } = trials;
  // A date that cannot be read is no number, and no number is smaller.
  const isYoung = Date.now() - Date.parse(trials.made) < WEEK;
  const parts: [string, string[]][] = [
    [
      'Not written down yet',
      trials.runs
        .filter((r) => !isWhole(r))
        .map(nameOf)
        .filter((name) => wanted.includes(name)),
    ],
    ['Taken out', wanted.filter((name) => !there.includes(name))],
    ['There twice', wanted.filter((name) => there.filter((t) => t === name).length > 1)],
    ['No round of the drill', there.filter((name) => !wanted.includes(name))],
    ['Missing in "refused"', ids.filter((id) => !refused.includes(id))],
    ['There twice in "refused"', refused.filter((id, i) => refused.indexOf(id) !== i)],
    ['Not of this release, in "refused"', refused.filter((id) => !ids.includes(id))],
  ];
  return [
    ...parts.filter(([, names]) => names.length > 0).map(([what, names]) => `${what}: ${names.join('; ')}`),
    ...(isYoung ? [] : ['The sheet is older than seven days. Take it away, and do the rounds again']),
  ];
}

function read(file: string): Trials {
  try {
    const trials = JSON.parse(readFileSync(file, 'utf8')) as Partial<Trials>;
    if (Array.isArray(trials.runs) && Array.isArray(trials.refused)) return trials as Trials;
  } catch {
    // The next line says it for this case too.
  }
  throw new Error(`${TRIALS} in Downloads cannot be read. Put it right, or take it away and start again`);
}

export function finish(o: Outside, tag: string): void {
  if (!/^mac-v\d+\.\d+\.\d+$/.test(tag)) throw new Error(`"${tag}" is no release, such as mac-v0.2.0`);
  const github = new GitHub(o.gh, o.repository);
  const { head, ids } = draftOf(o, github.repository, tag);

  o.say(`1 of 2  The trials by hand on ${tag}: docs/operations/drills.md, drill 5`);
  const file = join(o.downloads, TRIALS);
  if (!existsSync(file)) {
    writeFileSync(file, `${JSON.stringify(blank(head), null, 2)}\n`, { mode: 0o600 });
    o.say(
      `  ${TRIALS} lies in Downloads now, with a place for each of the twelve rounds. It counts for seven days.`,
    );
    o.say(`  Write into "tries" what was tried (${ROUNDS.tries.join(', ')}), and the three numbers.`);
    o.say('  Write into "refused" the two bundle ids that the helper refuses. Then start this line again.');
    o.open({ file });
    return;
  }
  const trials = read(file);
  const buildOf = ({ tag: of, commit, images }: Head): unknown[] => [of, commit, images];
  if (!isDeepStrictEqual(buildOf(trials), buildOf(head)))
    throw new Error(`${TRIALS} in Downloads is about another build. Take it away and start again`);
  const faults = faultsOf(trials, ids);
  if (faults.length > 0)
    throw new Error(`${TRIALS} is not whole, and nothing was sent.\n${faults.join('\n')}`);

  o.say(`2 of 2  How ${github.repository} is locked`);
  const rooms = { ...head, made: new Date().toISOString(), ...github.seen(ROOMS) };
  // A note added to the sheet by hand must never reach a public workflow.
  const sheet: Trials = {
    ...head,
    made: new Date(trials.made).toISOString(),
    refused: trials.refused,
    runs: trials.runs.map(({ app, place, build, tries, posted, seen, signed }) => ({
      app,
      place,
      build,
      tries,
      posted,
      seen,
      signed,
    })),
  };
  if (!isDeepStrictEqual(trials, sheet))
    throw new Error('Use only the fields of the original sheet. Nothing was sent.');
  const inputs = { hand_trials: JSON.stringify(sheet), rooms: JSON.stringify(rooms) };
  if (inputs.hand_trials.length + inputs.rooms.length > MOST)
    throw new Error('Both records together are longer than GitHub takes');
  o.gh(
    [
      'api',
      '--method',
      'POST',
      `repos/${github.repository}/actions/workflows/${OFFER}/dispatches`,
      '--input',
      '-',
    ],
    JSON.stringify({ ref: tag, inputs }),
  );
  o.say(
    'Done. GitHub looks at everything once more, and then it waits for your word. Nothing is offered before that:',
  );
  o.say(`  https://github.com/${github.repository}/actions/workflows/${OFFER}`);
}
