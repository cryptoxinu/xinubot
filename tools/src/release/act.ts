import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Facts, UnderWay } from './facts.ts';
import { keep } from './keep.ts';
import type { Remote } from './remote.ts';
import { refusals, repair } from './repair.ts';
import { BUILD, PHONE, previous, read, wanted } from './state.ts';
import { type Step, branchOf, decide, draftLine, isStuck, tagOf } from './steps.ts';

export interface Desk {
  repo: string;
  remote: Remote;
  /** Waits a moment, while GitHub writes down what it was asked to start. */
  pause: () => Promise<void>;
}
export interface Said {
  says: string[];
  /** Whether somebody has to do something before it goes on. */
  isRefused: boolean;
}

/** GitHub names a new run a little later. A second act in between would start another one. */
const LOOKS = 20;

const retryWithdrawal = (version: string): Said => ({
  says: [`${version} is marked withdrawn but GitHub still offers it. Run pnpm release withdraw ${version}`],
  isRefused: true,
});

/** One step of a release: reads how far it is, does what comes next and says it. */
export async function go(desk: Desk, o: { isAnew?: boolean; isLook?: boolean } = {}): Promise<Said> {
  const facts = read(desk.repo, desk.remote);
  if ('withdrawal' in facts) return retryWithdrawal(facts.withdrawal);
  const { step, says } = decide(facts, o.isAnew);
  const isRefused = step.does === 'refuse';
  if (o.isLook === true) return { says: asIfNext(step, says), isRefused };
  await does(desk, facts, step);
  if (step.does === 'deliver')
    return {
      says: [`${step.version} is offered privately. Install it in Updates.`, ...says.slice(2)],
      isRefused: false,
    };
  return { says, isRefused };
}

/** For who only looks: what would be done is not said as if it was. */
const asIfNext = (step: Step, says: string[]): string[] =>
  step.does === 'wait' || step.does === 'refuse' ? says : [...says, 'Nothing was done. Next: pnpm release'];

async function does(desk: Desk, facts: Facts, step: Step): Promise<void> {
  const { remote, repo } = desk;
  const now = (): UnderWay => {
    if (facts.underWay === undefined) throw new Error('nothing is under way');
    return facts.underWay;
  };
  switch (step.does) {
    case 'begin':
      return remote.branch(branchOf({ kind: 'release', version: step.version }), step.at);
    case 'keep': {
      const folder = mkdtempSync(join(tmpdir(), 'xinu-kept-'));
      try {
        remote.take(step.run, `kept-${now().version}`, folder);
        return keep(repo, now(), folder);
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    }
    case 'ask':
      return remote.ask({
        branch: branchOf(now()),
        title: `Release ${now().version}`,
        body: 'What this version leaves behind, so that every later one is tried on it. Made by `pnpm release`.',
      });
    case 'merge':
      return remote.merge(step.pull, now().head);
    case 'tag':
      return remote.tag(tagOf(step.version), step.at);
    case 'build': {
      const { tag = '' } = now();
      return starts(
        desk,
        () => remote.run(BUILD, wanted.build(step.version, tag)),
        () => remote.start(BUILD, tagOf(step.version), {}),
      );
    }
    case 'phone':
      return starts(
        desk,
        () => remote.run(PHONE, wanted.phone(step.version)),
        () => remote.start(PHONE, 'main', { tag: tagOf(step.version) }),
      );
    case 'deliver':
      return remote.deliver(step.version, step.commit, step.run);
    case 'end':
      return remote.end(tagOf(step.version));
    case 'wait':
    case 'refuse':
      return;
  }
}

/**
 * Starts a run and waits until it is seen. An act before this one may have ended between the two, so it first looks once
 * more.
 */
async function starts({ pause }: Desk, look: () => unknown, start: () => void): Promise<void> {
  await pause();
  if (look() !== undefined) return;
  start();
  for (let i = 0; i < LOOKS; i += 1) {
    if (look() !== undefined) return;
    await pause();
  }
  throw new Error(
    'GitHub was asked to start it and shows no run yet. Look at the page "Actions" before you go on',
  );
}

/** Begins a repair of what is offered now. From there it goes on like any release. */
export function goRepair({ repo, remote }: Desk, commits: string[]): Said {
  const facts = read(repo, remote);
  if ('withdrawal' in facts) return retryWithdrawal(facts.withdrawal);
  const { offered, underWay, unproven, used } = facts;
  const no = (...says: string[]): Said => ({ says: ['No repair can begin:', ...says], isRefused: true });
  if (offered === undefined) return no('- No version is offered yet, so there is nothing to repair.');
  const against = [
    ...(unproven === undefined
      ? []
      : [
          `${unproven.version} is in the private list but its approval is unconfirmed. Where it stands: pnpm release state`,
        ]),
    ...(underWay === undefined || isStuck(underWay)
      ? []
      : [`${underWay.version} is under way. Offer it first, or let go of it: pnpm release anew.`]),
    ...refusals(repo, commits),
  ];
  if (against.length > 0) return no(...against.map((a) => `- ${a}`));
  const version = repair(repo, { offered, used, commits });
  return { says: [draftLine(version), `It repairs ${offered}. GitHub proves it now.`], isRefused: false };
}

/** Makes the version before it the one that is offered. It deletes nothing. */
export function goBack({ repo, remote }: Desk, version: string): Said {
  const facts = read(repo, remote);
  const offered = 'withdrawal' in facts ? facts.withdrawal : facts.offered;
  if (offered !== version && 'withdrawal' in facts) return retryWithdrawal(facts.withdrawal);
  if (offered !== version)
    return {
      says: [`${version} is not offered. ${offered === undefined ? 'Nothing is.' : `${offered} is.`}`],
      isRefused: true,
    };
  const before = previous(repo, remote, version);
  if (before === undefined)
    return {
      says: [
        'withdrawal' in facts
          ? `No earlier proven version remains to offer. The withdrawal of ${version} is incomplete.`
          : `No earlier proven version remains to offer. Repair ${version}: pnpm release repair`,
      ],
      isRefused: true,
    };
  remote.withdraw(version, before);
  return {
    says: [
      `No further Mac is offered ${version}. ${before} is offered again.`,
      `A Mac that has it goes back by its own page "Update", or waits for the next usual release. A repair of ${before} has a lower number than ${version}, so it is never offered there.`,
    ],
    isRefused: false,
  };
}
