import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { git } from '../git.ts';
import { dayOf, overdue } from '../released/features.ts';
import {
  byVersion,
  MADE_FROM,
  type MadeFrom,
  protocolIn,
  SHIPPED,
  SOURCES,
  releasesIn,
} from '../released/folder.ts';
import { checkHistory } from '../released/history.ts';
import type { KeptProtocol } from '../released/proto-diff.ts';
import { type Checks, type Facts, NEEDED, type Run, type UnderWay } from './facts.ts';
import { checkNotes, waiting } from './notes.ts';
import { type Remote, type Seen, type Wanted, secretsNeeded, versionOf } from './remote.ts';
import { branchOf, tagOf } from './steps.ts';
import { has, inTree, lines, silent } from './tree.ts';

export const MAIN = 'refs/remotes/origin/main';
const WORKFLOWS = { ci: 'ci.yml', mac: 'mac.yml', prove: 'prove.yml' } as const;
export const BUILD = 'release-mac.yml';
export const PHONE = 'testflight.yml';
/** The runs that count, each by what starts it. */
export const wanted = {
  pushed: (branch: string, commit: string): Wanted => ({ by: ['push'], branch, commit }),
  asked: (branch: string, commit: string): Wanted => ({ by: ['pull_request'], branch, commit }),
  proof: (branch: string, commit: string): Wanted => ({ by: ['push', 'workflow_dispatch'], branch, commit }),
  build: (version: string, commit: string): Wanted => ({
    ...{ by: ['workflow_dispatch'], branch: tagOf(version), commit },
  }),
  /** It is started on `main`, and its `run-name` says for which version. */
  phone: (version: string): Wanted => ({
    ...{ by: ['workflow_dispatch'], branch: 'main', title: `testflight ${tagOf(version)}` },
  }),
};

const refs = (repo: string, below: string): string[] =>
  lines(git(repo, ['for-each-ref', '--format=%(refname)', below])).map((r) => r.slice(below.length + 1));
const commitOf = (repo: string, ref: string): string => git(repo, ['rev-parse', `${ref}^{commit}`]).trim();
const newest = (versions: readonly string[]): string | undefined => [...versions].sort(byVersion)[0];

/** Asks git and GitHub how far everything is. It changes nothing but what the clone knows of GitHub. */
export function read(repo: string, remote: Remote): Facts {
  git(repo, [...['fetch', '--quiet', '--prune', '--tags', 'origin'], '+refs/heads/*:refs/remotes/origin/*']);
  const main = commitOf(repo, MAIN);
  const releases = remote.releases();
  const offered = remote.offered();
  const tags = refs(repo, 'refs/tags').flatMap((t) => versionOf(t) ?? []);
  return inTree(repo, main, (root) => {
    const kept = releasesIn(root);
    const begun = (['release', 'repair'] as const).flatMap((kind) =>
      refs(repo, `refs/remotes/origin/${kind}`)
        .filter((version) => /^\d+\.\d+\.\d+$/.test(version))
        .map((version) => ({ kind, version })),
    );
    const underWay = beginning({ repo, remote, main, releases, tags, kept, begun });
    return {
      ...{ main, checks: runsOf(remote, wanted.pushed('main', main)) },
      used: [
        ...new Set([...tags, ...kept, ...begun.map((b) => b.version), ...releases.map((r) => r.version)]),
      ],
      ...(offered === undefined ? {} : { offered }),
      ...(underWay === undefined ? {} : { underWay }),
      against: against({
        repo,
        root,
        remote,
        main,
        tags,
        releases,
        ...(offered === undefined ? {} : { offered }),
      }),
      phoneFirst: isPhoneFirst(root, kept),
      isRelayNew:
        offered !== undefined && !has(repo, ['diff', '--quiet', tagOf(offered), main, '--', 'relay']),
    };
  });
}

function runsOf(remote: Remote, of: Wanted): Checks {
  const found: Checks = {};
  for (const name of NEEDED) {
    const run = remote.run(WORKFLOWS[name], of);
    if (run !== undefined) found[name] = run;
  }
  return found;
}

interface Place {
  repo: string;
  remote: Remote;
  main: string;
  releases: readonly Seen[];
  tags: readonly string[];
  kept: readonly string[];
  begun: readonly Pick<UnderWay, 'kind' | 'version'>[];
}

/** The newest version that has begun and that nobody was offered. One that is older was let go. */
function beginning(p: Place): UnderWay | undefined {
  const { repo, remote, main } = p;
  const published = p.releases.filter((r) => !r.isDraft).map((r) => r.version);
  const version = newest([...p.begun.map((b) => b.version), ...p.tags, ...p.kept]);
  const last = newest(published);
  if (version === undefined || (last !== undefined && byVersion(version, last) >= 0)) return undefined;
  const isRepair = !version.endsWith('.0');
  const kind = p.begun.find((b) => b.version === version)?.kind ?? (isRepair ? 'repair' : 'release');
  const branch = branchOf({ kind, version });
  const newestPull = remote.pull(branch);
  const at = `refs/remotes/origin/${branch}`;
  const head = has(repo, ['rev-parse', '--verify', '--quiet', at])
    ? commitOf(repo, at)
    : (newestPull?.merged ?? main);
  // A number that nobody has kept is used again, and an older request of that name says nothing about the new branch.
  const pull = newestPull?.state === 'closed' && newestPull.head !== head ? undefined : newestPull;
  const madeFrom = `releases/${version}/${MADE_FROM}`;
  const isKept = has(repo, ['cat-file', '-e', `${head}:${madeFrom}`]);
  // Until it is in main its branch is asked, and afterwards the commit that main got with it.
  const runs =
    pull?.merged !== undefined
      ? wanted.pushed('main', pull.merged)
      : kind === 'repair'
        ? wanted.pushed(branch, head)
        : wanted.asked(branch, head);
  const isOld =
    kind === 'release' &&
    isKept &&
    !has(repo, [
      ...['diff', '--quiet'],
      (JSON.parse(git(repo, ['show', `${head}:${madeFrom}`])) as MadeFrom).commit,
      // The release itself writes down which manifests it ships.
      ...[pull?.merged ?? main, '--', ...SOURCES, `:(exclude)${SHIPPED}`],
    ]);
  const proved = remote.run(WORKFLOWS.prove, wanted.proof(branch, head));
  const checks = {
    ...runsOf(remote, runs),
    ...(proved === undefined ? {} : { prove: proved }),
  };
  const its = { version, kind, head, isKept, isOld, checks, ...(pull === undefined ? {} : { pull }) };
  if (!p.tags.includes(version)) return its;
  const tag = commitOf(repo, `refs/tags/${tagOf(version)}`);
  const parts: Record<'build' | 'phone', Run | undefined> = {
    build: remote.run(BUILD, wanted.build(version, tag)),
    phone: remote.run(PHONE, wanted.phone(version)),
  };
  return {
    ...{ ...its, tag },
    ...(parts.build === undefined ? {} : { build: parts.build }),
    ...(parts.phone === undefined ? {} : { phone: parts.phone }),
  };
}

/** Every reason why no release can begin. Those that a check of `ci` knows are said by `ci`. */
function against(p: {
  repo: string;
  root: string;
  remote: Remote;
  main: string;
  tags: readonly string[];
  releases: readonly Seen[];
  offered?: string;
}): string[] {
  const { repo, root, remote, main, tags, releases, offered } = p;
  const reasons: string[] = [];
  const notes = waiting(root);
  if (!notes.some(({ note }) => note !== null && note.for !== 'none'))
    reasons.push('Nobody has said what is new. Add a note under releases/next.');
  for (const { file, note } of checkNotes(root)) reasons.push(`${file}: ${note ?? 'it is no note'}`);
  if (offered !== undefined && tags.includes(offered)) {
    const about = new Set(notes.flatMap(({ note }) => note?.branch ?? []));
    for (const name of silent(repo, main, tagOf(offered), about))
      reasons.push(`${name} changed an app or a bot and has no note. "for: none" with a reason is enough.`);
  }
  reasons.push(...overdue(root, dayOf(new Date())));
  for (const { rule, file } of checkHistory(root)) reasons.push(`${file}: ${rule}`);
  for (const version of tags)
    if (
      !existsSync(join(root, 'releases', version, MADE_FROM)) &&
      releases.some((r) => r.version === version)
    )
      reasons.push(`releases/${version} is not on main, so nothing would be tried on that release.`);
  for (const { version, isDraft } of releases)
    if (isDraft) reasons.push(`${version} is still a draft. Offer it, or delete the draft.`);
  const files = [BUILD, PHONE].map((name) => readFileSync(join(root, '.github/workflows', name), 'utf8'));
  for (const [name, wanted] of secretsNeeded(files)) {
    const there = remote.secrets(name);
    if (there === undefined)
      reasons.push(`GitHub has no environment "${name}". scripts/owner-setup.sh makes it.`);
    else
      for (const secret of wanted)
        if (!there.includes(secret)) reasons.push(`The environment "${name}" on GitHub has no ${secret}.`);
  }
  return reasons;
}

/** The oldest protocol that a build speaks stands in the code, and that of the last release is kept. */
function isPhoneFirst(root: string, kept: readonly string[]): boolean {
  const [last] = kept;
  if (last === undefined) return false;
  const was = JSON.parse(readFileSync(join(root, 'releases', last, 'proto.json'), 'utf8')) as KeptProtocol;
  return protocolIn(root).min > was.protocol.min;
}
