import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GitHub } from './github.ts';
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

/** Which build it is about, from the list that lies at the draft. */
function headOf(o: Outside, repository: string, tag: string): Head {
  const said = o.gh([
    ...['release', 'download', tag, '--repo', repository, '--pattern', 'release.json', '--output', '-'],
  ]);
  const list = JSON.parse(said) as Record<string, { commit?: string; sha256?: string } | undefined>;
  const [host, client] = [list['host'], list['clientMac']];
  if (!host?.commit || !host.sha256 || !client?.sha256)
    throw new Error(`The draft of ${tag} does not name both apps`);
  return { v: 1, tag, commit: host.commit, images: { host: host.sha256, client: client.sha256 } };
}

const blank = (head: Head): Trials => ({
  ...head,
  made: new Date().toISOString(),
  refused: [],
  runs: ROUNDS.apps.flatMap((app) =>
    ROUNDS.places.flatMap((place) =>
      ROUNDS.builds.map((build) => ({
        app,
        place,
        build,
        tries: [],
        posted: null,
        seen: null,
        signed: null,
      })),
    ),
  ),
});

/** The rounds that nobody has written down as a whole. What the numbers say is for the check of the release. */
function openIn(trials: Trials): string[] {
  const isWhole = (r: Round): boolean =>
    ROUNDS.tries.every((t) => r.tries.includes(t)) &&
    [r.posted, r.seen, r.signed].every((n) => typeof n === 'number');
  return trials.runs.filter((r) => !isWhole(r)).map((r) => `${r.app}, ${r.place}, ${r.build}`);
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
  const head = headOf(o, github.repository, tag);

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
  const isOurs =
    trials.tag === head.tag &&
    trials.commit === head.commit &&
    trials.images.host === head.images.host &&
    trials.images.client === head.images.client;
  if (!isOurs) throw new Error(`${TRIALS} in Downloads is about another build. Take it away and start again`);
  const open = openIn(trials);
  if (open.length > 0) throw new Error(`Not written down yet in ${TRIALS}: ${open.join('; ')}`);

  o.say(`2 of 2  How ${github.repository} is locked`);
  const rooms = { ...head, made: new Date().toISOString(), ...github.seen(ROOMS) };
  const inputs = { hand_trials: JSON.stringify(trials), rooms: JSON.stringify(rooms) };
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
