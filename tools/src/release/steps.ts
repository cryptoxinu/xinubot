import { byVersion } from '../released/folder.ts';
import { type Checks, type Facts, NEEDED, type Run, type UnderWay } from './facts.ts';

/** What the act does next. All but the last two change something on GitHub. */
export type Step =
  | { does: 'begin'; version: string; at: string }
  | { does: 'keep'; run: number }
  | { does: 'ask' }
  | { does: 'merge'; pull: number }
  | { does: 'tag'; version: string; at: string }
  | { does: 'build'; version: string }
  | { does: 'deliver'; version: string; commit: string; run: number }
  | { does: 'phone'; version: string }
  | { does: 'end'; version: string }
  | { does: 'wait' }
  | { does: 'refuse' };

export interface Answer {
  step: Step;
  /** Where it stands and what comes next, for the owner. */
  says: string[];
}

export const tagOf = (version: string): string => `mac-v${version}`;
export const branchOf = ({ kind, version }: Pick<UnderWay, 'kind' | 'version'>): string =>
  `${kind}/${version}`;

const partsOf = (version: string): [number, number, number] => {
  const [a = 0, b = 0, c = 0] = version.split('.').map(Number);
  return [a, b, c];
};
/** The middle number goes up for a release. A number that was used once is never used again. */
export function nextRelease(used: readonly string[]): string {
  const [newest] = [...used].sort(byVersion);
  if (newest === undefined) return '0.1.0';
  const [a, b] = partsOf(newest);
  return `${a}.${b + 1}.0`;
}
/** Whether `version` is a repair of `of`, or of a repair of it. */
export function repairs(version: string, of: string): boolean {
  const [[a, b, c], [x, y, z]] = [partsOf(version), partsOf(of)];
  return a === x && b === y && c > z;
}
/** The last number goes up for a repair of this version. */
export function nextRepair(of: string, used: readonly string[]): string {
  const [a, b, c] = partsOf(of);
  const taken = used.map(partsOf).flatMap(([x, y, z]) => (x === a && y === b ? [z] : []));
  return `${a}.${b}.${Math.max(c, ...taken) + 1}`;
}

const isGreen = (r: Run | undefined): boolean => r?.state === 'green';
const reds = (checks: Checks, names: readonly string[]): string[] =>
  names.flatMap((name) => {
    const run = checks[name];
    return run?.state === 'red'
      ? [`"${name}" failed (${run.failed.join(', ') || 'no job says why'}): ${run.url}`]
      : [];
  });
const open = (checks: Checks, names: readonly string[]): string[] => names.filter((n) => !isGreen(checks[n]));

/** What an installed Xinu Host sees of this version, before anything else is said. */
export const draftLine = (version: string): string => `Still a draft. No Mac is offered ${version} yet.`;

/** From everything that is known to the one thing that is done next. It decides alone, and asks nobody. */
export function decide(f: Facts, isAnew = false): Answer {
  if (f.unproven !== undefined) return unproven(f.unproven);
  const now = f.underWay;
  if (now === undefined) return begins(f);
  // The owner lets go of a version that nobody was offered. Its number is not used again.
  if (isAnew && mayLeave(now)) return now.hasDraft === true ? ends(now.version) : begins(f);
  const says = [draftLine(now.version)];
  const answer = (step: Step, ...more: string[]): Answer => ({ step, says: [...says, ...more] });
  if (isAnew)
    return answer(
      { does: 'refuse' },
      ...(isOffering(now)
        ? [
            `${now.version} is not left while its offer is under way: ${now.offer?.url ?? ''}`,
            'Stop that run on GitHub first, and then: pnpm release anew.',
          ]
        : [
            `${now.version} is not left: a new number is for one that is signed, or that has its place on main and can never be built.`,
          ]),
      'Nothing was done. Where it stands: pnpm release state. The next step: pnpm release.',
    );
  if (now.tag !== undefined) return afterTag(f, now, answer);
  return beforeTag(now, answer);
}

/** Approval alone puts no build on a Mac. A finished run cannot race the desk's decision to abandon a draft. */
const isOffering = ({ offer }: UnderWay): boolean => offer?.state === 'running' || offer?.state === 'waits';
/** Signed, and the draft is gone. Only somebody at GitHub can have deleted it. */
const isDraftGone = (now: UnderWay): boolean =>
  isGreen(now.build) && now.hasDraft !== true && !isOffering(now);

/** A version that has its place in main or its tag, and can never be offered as it was proved. */
export const isStuck = (now: UnderWay): boolean =>
  now.build?.state === 'red' || (now.isOld && now.pull?.state === 'merged') || isDraftGone(now);

/** What is signed can be let go of too, until the private copy is made: the trials may have found a fault in it. */
const mayLeave = (now: UnderWay): boolean => !isOffering(now) && (isStuck(now) || isGreen(now.build));

const ends = (version: string): Answer => ({
  step: { does: 'end', version },
  says: [
    `${version} is let go of. Nobody was offered it, and nobody will be.`,
    'Its draft stays, under a name that says so, and its number is not used again.',
    'The next version begins with: pnpm release.',
  ],
});

/** It is in the private list, and the last step has not seen that a Mac gets it. Nothing else goes on before that. */
function unproven({ version, offer }: NonNullable<Facts['unproven']>): Answer {
  const now = `${version} is in the private list but its approval is unconfirmed: nobody has seen yet that a Mac gets it.`;
  const back = `If a Mac still gets another one, take it back: pnpm release withdraw ${version}`;
  if (offer?.state === 'running')
    return { step: { does: 'wait' }, says: [now, `GitHub is on it: ${offer.url}`] };
  if (offer?.state === 'waits')
    return { step: { does: 'wait' }, says: [now, `It waits for your word: ${offer.url}`] };
  const next =
    offer === undefined
      ? `No run of the offer is known. Hand in the trials: ${finishLine(version)}`
      : `Failed: ${offer.failed.join(', ') || 'no job says why'}. Start the failed jobs again: ${offer.url}`;
  return { step: { does: 'refuse' }, says: [now, next, back] };
}

type Says = (step: Step, ...more: string[]) => Answer;

function begins(f: Facts): Answer {
  const now =
    f.offered === undefined
      ? 'No Mac is offered anything yet.'
      : `${f.offered} is offered. A Mac gets it when the owner says so in the app, under Updates.`;
  const red = reds(f.checks, NEEDED);
  // All reasons at once, so that nobody comes back for the next one.
  const against = [...f.against, ...red];
  if (against.length > 0)
    return {
      step: { does: 'refuse' },
      says: [now, 'No release can begin:', ...against.map((a) => `- ${a}`)],
    };
  const missing = open(f.checks, NEEDED);
  if (missing.length > 0)
    return {
      step: { does: 'wait' },
      says: [now, `Still under way on main: ${missing.join(' and ')}. Nothing has begun.`],
    };
  const version = nextRelease(f.used);
  return {
    step: { does: 'begin', version, at: f.main },
    says: [
      now,
      `Release ${version} begins.`,
      'GitHub makes the kept installation now and tries every release before it.',
      ...(f.phoneFirst
        ? ['The phone has to be updated first: an older app cannot speak with this build.']
        : []),
    ],
  };
}

function beforeTag(now: UnderWay, answer: Says): Answer {
  const proved = now.checks['prove'];
  const redProof = reds(now.checks, ['prove']);
  if (redProof.length > 0)
    return answer({ does: 'refuse' }, ...redProof, `Repair it on main, then delete ${branchOf(now)}.`);
  if (!now.isKept) {
    if (proved === undefined || !isGreen(proved))
      return answer({ does: 'wait' }, `GitHub proves it. ${proved?.url ?? ''}`.trim());
    return answer(
      { does: 'keep', run: proved.id },
      'It is proved. What it leaves behind goes into its branch.',
    );
  }
  const names = now.kind === 'repair' ? [...NEEDED, 'prove'] : [...NEEDED];
  const red = reds(now.checks, names);
  if (red.length > 0) return answer({ does: 'refuse' }, ...red);

  // A repair is not on main, so its own commit gets the tag. main takes it over afterwards.
  if (now.kind === 'repair') {
    if (open(now.checks, names).length > 0)
      return answer({ does: 'wait' }, `${open(now.checks, names).join(', ')} still run.`);
    return answer(
      { does: 'tag', version: now.version, at: now.head },
      'Everything is green. It gets its tag.',
    );
  }
  if (now.isOld && now.pull?.state === 'merged')
    return answer(
      { does: 'refuse' },
      'main changed in the moment in which this went in, so the kept installation is of another state.',
      'Begin with a new number: pnpm release anew.',
    );
  if (now.isOld)
    return answer(
      { does: 'refuse' },
      'main has changed since the kept installation was made, so it would be of another state.',
      `Close the request${now.pull === undefined ? '' : ` ${now.pull.url}`}, delete ${branchOf(now)}, and begin again.`,
    );
  if (now.pull === undefined) return answer({ does: 'ask' }, 'It asks to go into main.');
  if (now.pull.state === 'closed')
    return answer(
      { does: 'refuse' },
      `Somebody closed ${now.pull.url}. Delete ${branchOf(now)} to begin again.`,
    );
  if (now.pull.state === 'open' && now.pull.isDraft)
    return answer(
      { does: 'refuse' },
      `${now.pull.url} is a draft, and in a draft next to nothing is tried. Mark it as ready.`,
    );
  const waits = open(now.checks, now.pull.state === 'open' ? [...names, 'prove'] : names);
  if (waits.length > 0) return answer({ does: 'wait' }, `${waits.join(', ')} still run. ${now.pull.url}`);
  if (now.pull.state === 'open')
    return answer({ does: 'merge', pull: now.pull.number }, 'Everything is green. It goes into main.');
  const { merged } = now.pull;
  if (merged === undefined)
    return answer(
      { does: 'refuse' },
      `GitHub does not say which commit of main came from ${now.pull.url}, and only that one was tried.`,
      'Nothing gets a tag. Ask again in a moment.',
    );
  return answer({ does: 'tag', version: now.version, at: merged }, 'main is green with it. It gets its tag.');
}

function afterTag(f: Facts, now: UnderWay, answer: Says): Answer {
  const { build, phone, version, tag = '' } = now;
  if (now.isTagRight !== true)
    return answer(
      { does: 'refuse' },
      `${tagOf(version)} names ${tag.slice(0, 12)}, and that is not the commit that was proved. Somebody made it by hand.`,
      'This command starts nothing from it. Delete that tag on GitHub, and go on: pnpm release.',
    );
  // main gets what the repair left behind, and the next release is tried on it too.
  if (now.kind === 'repair' && now.pull === undefined)
    return answer({ does: 'ask' }, 'It asks to go into main.');
  if (build === undefined) return answer({ does: 'build', version }, 'GitHub builds and signs Xinu Host.');
  // The phone waits for nobody, and nobody waits for the phone: a part that fails goes out later under the same version.
  if (phone === undefined) return answer({ does: 'phone', version }, 'GitHub builds the app of the phone.');
  if (
    now.kind === 'repair' &&
    now.pull?.state === 'open' &&
    !now.pull.isDraft &&
    open(now.checks, NEEDED).length === 0
  )
    return answer({ does: 'merge', pull: now.pull.number }, 'main takes over what the repair left behind.');
  const beside = [
    ...(now.kind === 'repair' && now.pull?.state === 'open' && now.pull.isDraft
      ? [`main takes over the repair when ${now.pull.url} is no draft any more. Mark it as ready.`]
      : []),
    phone.state === 'red'
      ? `The phone does not have it: ${phone.failed.join(', ')} failed. Start testflight again for ${tagOf(version)}: ${phone.url}`
      : phone.state === 'waits'
        ? `The phone waits for your approval: ${phone.url}`
        : `The phone: ${phone.state === 'green' ? 'given to TestFlight' : 'under way'}.`,
    f.isRelayNew
      ? 'The relay has changed. If you run one of your own, put up the new one: relay/README.md.'
      : 'The relay has not changed.',
  ];
  if (build.state === 'red')
    return answer(
      { does: 'refuse' },
      `Xinu Host failed: ${build.failed.join(', ')}. If it was GitHub or Apple, start the run again: ${build.url}`,
      'If it was our code, repair it on main, and then: pnpm release anew. It gets a new number.',
      ...beside,
    );
  if (build.state === 'waits')
    return answer({ does: 'wait' }, `It waits for your approval: ${build.url}`, ...beside);
  if (build.state !== 'green') return answer({ does: 'wait' }, `GitHub works on it: ${build.url}`, ...beside);
  if (isDraftGone(now))
    return answer(
      { does: 'refuse' },
      'It was signed, and its draft is gone from GitHub, so nobody can be offered it.',
      'Go on with a new number: pnpm release anew.',
      ...beside,
    );
  if (now.offer?.state === 'green' && now.hasDraft)
    return answer(
      { does: 'deliver', version, commit: tag, run: now.offer.id },
      'Approved. The next step copies this build to the private repository.',
      ...beside,
    );
  return answer({ does: 'wait' }, ...offerLines(version, now.offer), ...beside);
}

const finishLine = (version: string): string =>
  `scripts/owner-setup.sh ${tagOf(version)} finish <owner/name> ${tagOf(version)}`;
const LET_GO = 'If our code is at fault, repair it on main, and let go of this version: pnpm release anew.';

/** Both apps are signed and lie at a draft. The rest is the owner's: the trials by hand, and the word. */
function offerLines(version: string, offer: Run | undefined): string[] {
  const finish = finishLine(version);
  if (offer === undefined)
    return [
      'Everything is signed. It waits for the trials by hand: docs/operations/drills.md, drill 5.',
      `Then hand them in: ${finish}`,
      LET_GO,
    ];
  if (offer.state === 'waits') return [`Every check passed. It waits for your word: ${offer.url}`];
  if (offer.state === 'running') return [`GitHub checks it with the trials by hand: ${offer.url}`];
  if (offer.state === 'red')
    return [
      `It was not offered: ${offer.failed.join(', ') || 'no job says why'}. Check the failed step: ${offer.url}`,
      `If a service was away, start the failed jobs again. Else hand the trials in once more: ${finish}`,
      LET_GO,
    ];
  return [`The approved draft is missing: ${offer.url}`];
}
