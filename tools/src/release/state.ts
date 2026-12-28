import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { git } from '../git.ts';
import { dayOf, overdue } from '../released/features.ts';
import { byVersion, MADE_FROM, type MadeFrom, protocolIn, SHIPPED, releasesIn } from '../released/folder.ts';
import { checkHistory } from '../released/history.ts';
import type { KeptProtocol } from '../released/proto-diff.ts';
import { type Checks, type Facts, NEEDED, type Run, type UnderWay } from './facts.ts';
import { checkNotes, waiting, wasTold } from './notes.ts';
import { OFFER, type Remote, type Seen, type Wanted, secretsNeeded, versionOf } from './remote.ts';
import { branchOf, isStuck, repairs, tagOf } from './steps.ts';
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
  /** One that has read the published version back as a Mac does. A later one that failed takes nothing from it. */
  proven: (version: string, commit: string): Wanted => ({
    ...wanted.build(version, commit),
    hasPassed: true,
  }),
  /** It is started on `main`, and its `run-name` says for which version. */
  phone: (version: string): Wanted => ({
    ...{ by: ['workflow_dispatch'], branch: 'main', title: `testflight ${tagOf(version)}` },
  }),
};

const refs = (repo: string, below: string): string[] =>
  lines(git(repo, ['for-each-ref', '--format=%(refname)', below])).map((r) => r.slice(below.length + 1));
const commitOf = (repo: string, ref: string): string => git(repo, ['rev-parse', `${ref}^{commit}`]).trim();
/** What no proof is about. The release itself writes down which manifests it ships. */
const NOT_PROVED = ['docs', 'releases', SHIPPED];
const newest = (versions: readonly string[]): string | undefined => [...versions].sort(byVersion)[0];

const tagged = (repo: string): Map<string, string> =>
  new Map(
    refs(repo, 'refs/tags').flatMap((tag) => {
      const version = versionOf(tag);
      return version === undefined ? [] : [[version, commitOf(repo, `refs/tags/${tag}`)]];
    }),
  );

/** After read has fetched the tags, only the offer of the very same commit counts. */
export function previous(repo: string, remote: Remote, version: string): string | undefined {
  const tags = tagged(repo);
  return remote
    .releases()
    .filter((r) => !r.isDraft && !r.isWithdrawn && byVersion(r.version, version) > 0)
    .map((r) => r.version)
    .sort(byVersion)
    .find((v) => {
      const commit = tags.get(v);
      return commit !== undefined && remote.run(OFFER, wanted.proven(v, commit))?.state === 'green';
    });
}

/** Asks git and GitHub how far everything is. It changes nothing but what the clone knows of GitHub. */
export function read(repo: string, remote: Remote): Facts | { withdrawal: string } {
  // The tags of versions are those of GitHub alone: one that somebody has deleted there is gone here too.
  const same = ['+refs/heads/*:refs/remotes/origin/*', '+refs/tags/mac-v*:refs/tags/mac-v*'];
  git(repo, ['fetch', '--quiet', '--prune', '--no-tags', 'origin', ...same]);
  const main = commitOf(repo, MAIN);
  const releases = remote.releases();
  const offered = remote.offered();
  // The rename and the switch of latest are separate writes. Only a retry can finish the second one.
  if (offered !== undefined && releases.some((r) => r.version === offered && r.isWithdrawn))
    return { withdrawal: offered };
  const tags = tagged(repo);
  return inTree(repo, main, (root) => {
    const kept = releasesIn(root);
    const begun = (['release', 'repair'] as const).flatMap((kind) =>
      refs(repo, `refs/remotes/origin/${kind}`)
        .filter((version) => /^\d+\.\d+\.\d+$/.test(version))
        .map((version) => ({ kind, version })),
    );
    const underWay = beginning({
      ...{ repo, remote, main, releases, tags, kept, begun },
      ...(offered === undefined ? {} : { offered }),
    });
    const unproven = unprovenOf({ remote, releases, tags }, offered);
    return {
      ...{ main, checks: runsOf(remote, wanted.pushed('main', main)) },
      used: [
        ...new Set([
          ...tags.keys(),
          ...kept,
          ...begun.map((b) => b.version),
          ...releases.map((r) => r.version),
        ]),
      ],
      ...(offered === undefined ? {} : { offered }),
      ...(unproven === undefined ? {} : { unproven }),
      ...(underWay === undefined ? {} : { underWay }),
      against: against({ repo, root, remote, main, tags, releases }),
      phoneFirst: isPhoneFirst(root, offered),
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

/**
 * What is public and was never read back. The run that offers a version makes it public first, so a red one may have done
 * that already. One that a Mac is not offered counts only while its run goes on, since a version that was withdrawn stays.
 */
function unprovenOf(
  { remote, releases, tags }: Pick<Place, 'remote' | 'releases' | 'tags'>,
  offered: string | undefined,
): Facts['unproven'] {
  const shown = newest(releases.filter((r) => !r.isDraft).map((r) => r.version));
  for (const version of new Set([offered, shown])) {
    if (version === undefined) continue;
    const tag = tags.get(version) ?? '';
    if (remote.run(OFFER, wanted.proven(version, tag)) !== undefined) continue;
    const offer = remote.run(OFFER, wanted.build(version, tag));
    const goesOn = offer?.state === 'running' || offer?.state === 'waits';
    if (version === offered || offered === undefined || goesOn)
      return { version, ...(offer === undefined ? {} : { offer }) };
  }
  return undefined;
}

interface Place {
  repo: string;
  remote: Remote;
  main: string;
  releases: readonly Seen[];
  tags: ReadonlyMap<string, string>;
  kept: readonly string[];
  begun: readonly Pick<UnderWay, 'kind' | 'version'>[];
  offered?: string;
}

const endedOf = (releases: readonly Seen[]): Set<string> =>
  new Set(releases.flatMap((r) => (r.isEnded === true ? [r.version] : [])));

/**
 * What goes on now of all that has begun and that nobody was offered. A repair of what is offered comes first, also when a
 * newer version was withdrawn or can never be built. Else it is the newest, and one that is older was let go. So was one whose
 * draft says so, and what is older than that does not come back.
 */
function beginning(p: Place): UnderWay | undefined {
  const { offered } = p;
  const published = p.releases.filter((r) => !r.isDraft).map((r) => r.version);
  const all = [...p.begun.map((b) => b.version), ...p.tags.keys(), ...p.kept];
  const repair =
    offered === undefined
      ? undefined
      : newest(all.filter((v) => repairs(v, offered) && !published.includes(v)));
  const ended = endedOf(p.releases);
  const its = repair === undefined || ended.has(repair) ? undefined : look(p, repair);
  if (its !== undefined && !isStuck(its)) return its;
  const [version, last] = [newest(all), newest(published)];
  if (version === undefined || version === repair || ended.has(version)) return its;
  return last !== undefined && byVersion(version, last) >= 0 ? its : look(p, version);
}

function look(p: Place, version: string): UnderWay {
  const { repo, remote, main } = p;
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
      ...[pull?.merged ?? main, '--', '.', ...NOT_PROVED.map((path) => `:(exclude)${path}`)],
    ]);
  const proved = remote.run(WORKFLOWS.prove, wanted.proof(branch, head));
  const checks = {
    ...runsOf(remote, runs),
    ...(proved === undefined ? {} : { prove: proved }),
  };
  const its = { version, kind, head, isKept, isOld, checks, ...(pull === undefined ? {} : { pull }) };
  const tag = p.tags.get(version);
  if (tag === undefined) return its;
  // A release was proved as what `main` got, and a repair as its own commit.
  const isTagRight =
    has(repo, ['cat-file', '-e', `${tag}:${madeFrom}`]) &&
    (kind === 'release'
      ? pull?.merged === tag
      : remote.run(WORKFLOWS.prove, wanted.proof(branch, tag))?.state === 'green' &&
        NEEDED.every((name) => remote.run(WORKFLOWS[name], wanted.pushed(branch, tag))?.state === 'green'));
  const parts: Record<'build' | 'offer' | 'phone', Run | undefined> = {
    build: remote.run(BUILD, wanted.build(version, tag)),
    offer: remote.run(OFFER, wanted.build(version, tag)),
    phone: remote.run(PHONE, wanted.phone(version)),
  };
  return {
    ...{ ...its, tag, isTagRight },
    hasDraft: p.releases.some((r) => r.version === version && r.isDraft && r.isEnded !== true),
    ...(parts.build === undefined ? {} : { build: parts.build }),
    ...(parts.offer === undefined ? {} : { offer: parts.offer }),
    ...(parts.phone === undefined ? {} : { phone: parts.phone }),
  };
}

/** Every reason why no release can begin. Those that a check of `ci` knows are said by `ci`. */
function against(p: {
  repo: string;
  root: string;
  remote: Remote;
  main: string;
  tags: ReadonlyMap<string, string>;
  releases: readonly Seen[];
}): string[] {
  const { repo, root, remote, main, tags, releases } = p;
  const reasons: string[] = [];
  const notes = waiting(root);
  const isTold = wasTold(root);
  if (!notes.some(({ note }) => note !== null && note.for !== 'none' && !isTold(note)))
    reasons.push('Nobody has said what is new. Add a note under releases/next.');
  for (const { file, note } of checkNotes(root)) reasons.push(`${file}: ${note ?? 'it is no note'}`);
  // What went into a version was told with it, also when no Mac is offered that one any more.
  const since = newest(
    [...tags].flatMap(([v, tag]) => (has(repo, ['merge-base', '--is-ancestor', tag, main]) ? [v] : [])),
  );
  if (since !== undefined) {
    const about = new Set(notes.flatMap(({ note }) => note?.branch ?? []));
    for (const name of silent(repo, { from: main, since: tags.get(since) ?? '', owner: remote.owner }, about))
      reasons.push(`${name} changed an app or a bot and has no note. "for: none" with a reason is enough.`);
  }
  reasons.push(...overdue(root, dayOf(new Date())));
  for (const { rule, file } of checkHistory(root)) reasons.push(`${file}: ${rule}`);
  // Nobody was or will be offered one that was let go of.
  const ended = endedOf(releases);
  for (const version of tags.keys())
    if (
      !ended.has(version) &&
      !existsSync(join(root, 'releases', version, MADE_FROM)) &&
      releases.some((r) => r.version === version)
    )
      reasons.push(`releases/${version} is not on main, so nothing would be tried on that release.`);
  for (const { version, isDraft } of releases)
    if (isDraft && !ended.has(version))
      reasons.push(`${version} is still a draft. Offer it, or delete the draft.`);
  const files = [BUILD, OFFER, PHONE].map((name) =>
    readFileSync(join(root, '.github/workflows', name), 'utf8'),
  );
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

/** The oldest protocol that a build speaks stands in the code, and that of what is offered is kept. */
function isPhoneFirst(root: string, offered: string | undefined): boolean {
  const file = join(root, 'releases', offered ?? '', 'proto.json');
  if (offered === undefined || !existsSync(file)) return false;
  const was = JSON.parse(readFileSync(file, 'utf8')) as KeptProtocol;
  return protocolIn(root).min > was.protocol.min;
}
