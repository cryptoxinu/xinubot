/**
 * The release checks (lane L33, rule 19) that need nothing but the files of a release and what GitHub knows of its commit.
 *
 *   node evals/update/release-check.ts <folder with the files of the release>
 *
 * It prints one line for each and ends with 1 when one of them fails. `release-mac.yml` runs it before the owner is asked
 * whether the release may be offered.
 */
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { ReleaseEntry } from '../../proto/gen/ts/index.ts';
import { systemClock } from '../../daemon/src/clock.ts';
import { IMAGE, type Releases, releasesOver } from '../../daemon/src/update/fetch.ts';
import { type ProvenanceCheck, checkProvenance, claimOf } from '../../daemon/src/update/provenance.ts';
import { type Http, tooLarge } from '../../daemon/src/web/http.ts';
import { isMain } from '../../tools/src/lib.ts';

/** The checks that `main` requires (lane L00). */
const GATES = ['ci', 'mac'] as const;
const TAG = 'mac-v';
const CLIENT = 'Xinu-Bot.dmg';

/** What GitHub says of one run of a check. */
export interface CheckRun {
  status: string;
  conclusion: string | null;
  started_at: string | null;
  app: { slug: string } | null;
}
export interface Asked {
  folder: string;
  repository: string;
  tag: string;
  commit: string;
  runsOf: (gate: string) => Promise<CheckRun[]>;
  proves?: ProvenanceCheck;
}
export interface Line {
  what: string;
  /** Why it fails. Nothing: it passes. */
  wrong?: string;
}

/** The files of a folder at the addresses where they will lie once the release is offered, and nothing else. */
function shelfOf({ folder, repository, tag }: Asked): Pick<Http, 'ask'> {
  const at = `https://github.com/${repository}/releases`;
  return {
    async ask(a) {
      const name = basename(a.url.pathname);
      const isThere = [`${at}/latest/download/${name}`, `${at}/download/${tag}/${name}`].includes(a.url.href);
      const file = join(folder, name);
      const status = isThere && existsSync(file) ? 200 : 404;
      const parts: Buffer[] = [];
      if ((a.wants?.(status, {}) ?? true) && status === 200) {
        let size = 0;
        for await (const part of createReadStream(file) as AsyncIterable<Buffer>) {
          size += part.length;
          if (size > a.maxBytes) throw tooLarge();
          if (a.into === undefined) parts.push(part);
          else await a.into(part);
        }
      }
      return { status, headers: {}, body: Buffer.concat(parts) };
    },
  };
}

/** The newest run counts: an older one may be of a time when the change was still a draft. */
async function gateWrong({ runsOf }: Asked, gate: string): Promise<string | undefined> {
  const ours = (await runsOf(gate)).filter((r) => r.app?.slug === 'github-actions');
  const began = (r: CheckRun): number => (r.started_at === null ? Infinity : Date.parse(r.started_at));
  const [newest] = ours.sort((a, b) => began(b) - began(a));
  if (newest === undefined) return 'it never ran on this commit';
  if (newest.status !== 'completed') return 'it has not ended yet';
  return newest.conclusion === 'success' ? undefined : `it ended with ${String(newest.conclusion)}`;
}

/** Goes the way of an installed Xinu Host, with its own code: the list, the proof, and then the image. */
async function takenWrong(o: Asked, releases: Releases, r: ReleaseEntry): Promise<undefined> {
  const { signal } = new AbortController();
  const { repository } = o;
  const claimed = claimOf({ repository, version: r.version, commit: r.commit, digest: r.sha256 });
  (o.proves ?? checkProvenance)(await releases.proof(repository, r, signal), claimed);
  const scratch = mkdtempSync(join(tmpdir(), 'xinu-release-check-'));
  try {
    await releases.image(repository, r, join(scratch, IMAGE), signal);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** The chat app is downloaded by hand. So it is held here against what release.json says of it, and against its proof. */
async function clientWrong(o: Asked, host: ReleaseEntry): Promise<string | undefined> {
  const list = JSON.parse(readFileSync(join(o.folder, 'release.json'), 'utf8')) as {
    clientMac?: ReleaseEntry;
  };
  const r = list.clientMac;
  if (r === undefined) return 'release.json does not name it';
  if (r.version !== host.version || r.build !== host.build || r.commit !== host.commit)
    return 'it is another build than Xinu Host';
  const image = join(o.folder, CLIENT);
  const hash = createHash('sha256');
  for await (const part of createReadStream(image) as AsyncIterable<Buffer>) hash.update(part);
  if (hash.digest('hex') !== r.sha256 || statSync(image).size !== r.size)
    return 'the image is not the one that release.json names';
  const claimed = claimOf({
    repository: o.repository,
    version: r.version,
    commit: r.commit,
    digest: r.sha256,
  });
  (o.proves ?? checkProvenance)(readFileSync(`${image}.sigstore.json`, 'utf8'), claimed);
  return undefined;
}

export async function checkRelease(o: Asked): Promise<Line[]> {
  const lines: Line[] = [];
  const line = async (what: string, look: () => Promise<string | undefined>): Promise<void> => {
    const wrong = await look().catch((e: unknown) => (e instanceof Error ? e.message : String(e)));
    lines.push({ what, ...(wrong === undefined ? {} : { wrong }) });
  };
  for (const gate of GATES) await line(`the check "${gate}" of the commit`, () => gateWrong(o, gate));
  const releases = releasesOver(shelfOf(o), systemClock);
  let entry: ReleaseEntry | undefined;
  await line('release.json is of this tag and commit', async () => {
    const r = await releases.newest(o.repository, new AbortController().signal, true);
    if (`${TAG}${r.version}` !== o.tag) return `it names version ${r.version}`;
    if (r.commit !== o.commit) return 'it names another commit';
    entry = r;
    return undefined;
  });
  await line('an installed Xinu Host takes the build', async () =>
    entry === undefined ? 'nobody knows which build it is' : takenWrong(o, releases, entry),
  );
  await line('the chat app for the Mac is of the same build', async () =>
    entry === undefined ? 'nobody knows which build it is' : clientWrong(o, entry),
  );
  return lines;
}

/** Asks GitHub for the runs of a check on a commit. */
const runsOver =
  (repository: string, commit: string, token: string) =>
  async (gate: string): Promise<CheckRun[]> => {
    const url = `https://api.github.com/repos/${repository}/commits/${commit}/check-runs?check_name=${gate}&per_page=100`;
    const got = await fetch(url, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(30_000),
    });
    if (!got.ok) throw new Error(`GitHub answers ${String(got.status)}`);
    return ((await got.json()) as { check_runs: CheckRun[] }).check_runs;
  };

if (isMain(import.meta.url)) {
  const [folder] = process.argv.slice(2);
  const {
    GITHUB_REPOSITORY: repository,
    GITHUB_REF_NAME: tag,
    GITHUB_SHA: commit,
    GH_TOKEN: token,
  } = process.env;
  if (!folder || !repository || !tag || !commit || !token)
    throw new Error('usage: release-check.ts <folder>, in a run of release-mac.yml');
  const lines = await checkRelease({
    folder,
    repository,
    tag,
    commit,
    runsOf: runsOver(repository, commit, token),
  });
  for (const { what, wrong } of lines)
    console.log(wrong === undefined ? `pass  ${what}` : `FAIL  ${what}: ${wrong}`);
  if (lines.some((l) => l.wrong !== undefined)) process.exitCode = 1;
}
