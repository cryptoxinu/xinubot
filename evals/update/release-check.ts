/**
 * The release checks (lane L33, rule 19) that need nothing but the files of a release and what GitHub knows of its commit.
 * `release-evidence.ts` asks them, together with all others.
 */
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { ReleaseEntry } from '../../proto/gen/ts/index.ts';
import { systemClock } from '../../daemon/src/clock.ts';
import { IMAGE, PART_BYTES, type Releases, releasesOver } from '../../daemon/src/update/fetch.ts';
import { type ProvenanceCheck, checkProvenance, claimOf } from '../../daemon/src/update/provenance.ts';
import { type Http, tooLarge } from '../../daemon/src/web/http.ts';

/** The checks that `main` requires (lane L00). */
export const GATES = ['ci', 'mac'] as const;
const TAG = 'mac-v';
const CLIENT = 'Xinu-Bot.dmg';

/** What GitHub says of one run of a check. */
export interface CheckRun {
  status: string;
  conclusion: string | null;
  started_at: string | null;
  app: { slug: string } | null;
}
/** What the files alone can answer. */
export interface AskedOfBuild {
  folder: string;
  repository: string;
  tag: string;
  commit: string;
  proves?: ProvenanceCheck;
}
export interface Line {
  what: string;
  /** Why it fails. Nothing: it passes. */
  wrong?: string;
}

/** The files of a folder at the addresses where they will lie once the release is offered, and nothing else. */
function shelfOf({ folder, repository, tag }: AskedOfBuild): Pick<Http, 'ask'> {
  const at = `https://api.github.com/repos/${repository}-updates/contents`;
  return {
    async ask(a) {
      const name = basename(a.url.pathname);
      const expected = name === 'release.json' ? name : `${tag}/${name}`;
      const isThere =
        a.url.href === `${at}/${expected}?ref=main` &&
        a.headers?.['authorization'] === 'Bearer fixture_reader_only';
      const chunk = /^Xinu-Host\.dmg\.(\d+)$/.exec(name);
      const file = join(folder, chunk === null ? name : IMAGE);
      const start = Number(chunk?.[1] ?? 0) * PART_BYTES;
      const status = isThere && existsSync(file) ? 200 : 404;
      const parts: Buffer[] = [];
      if ((a.wants?.(status, {}) ?? true) && status === 200) {
        let size = 0;
        for await (const part of createReadStream(file, {
          start,
          end: start + PART_BYTES - 1,
        }) as AsyncIterable<Buffer>) {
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
export function gateWrong(runs: readonly CheckRun[]): string | undefined {
  const ours = runs.filter((r) => r.app?.slug === 'github-actions');
  const began = (r: CheckRun): number => (r.started_at === null ? Infinity : Date.parse(r.started_at));
  const [newest] = ours.sort((a, b) => began(b) - began(a));
  if (newest === undefined) return 'it never ran on this commit';
  if (newest.status !== 'completed') return 'it has not ended yet';
  return newest.conclusion === 'success' ? undefined : `it ended with ${String(newest.conclusion)}`;
}

/** Goes the way of an installed Xinu Host, with its own code: the list, the proof, and then the image. */
async function takenWrong(o: AskedOfBuild, releases: Releases, r: ReleaseEntry): Promise<undefined> {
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
async function clientWrong(o: AskedOfBuild, host: ReleaseEntry): Promise<string | undefined> {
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

async function lineOf(what: string, look: () => Promise<string | undefined>): Promise<Line> {
  const wrong = await look().catch((e: unknown) => (e instanceof Error ? e.message : String(e)));
  return { what, ...(wrong === undefined ? {} : { wrong }) };
}

/** Without an entry that can be read, nothing can be said of the images. */
export const UNKNOWN = 'nobody knows which build it is';

/** The three lines that need no network: the list, Xinu Host and the chat app, in this order. */
export async function checkBuild(o: AskedOfBuild): Promise<[Line, Line, Line]> {
  const releases = releasesOver(shelfOf(o), systemClock, () => Promise.resolve('fixture_reader_only'));
  let entry: ReleaseEntry | undefined;
  const list = await lineOf('release.json is of this tag and commit', async () => {
    const r = await releases.newest(o.repository, new AbortController().signal, true);
    if (r === null) return 'there is no offer';
    if (`${TAG}${r.version}` !== o.tag) return `it names version ${r.version}`;
    if (r.commit !== o.commit) return 'it names another commit';
    entry = r;
    return undefined;
  });
  const host = await lineOf('an installed Xinu Host takes the build', async () =>
    entry === undefined ? UNKNOWN : takenWrong(o, releases, entry),
  );
  const client = await lineOf('the chat app for the Mac is of the same build', async () =>
    entry === undefined ? UNKNOWN : clientWrong(o, entry),
  );
  return [list, host, client];
}
