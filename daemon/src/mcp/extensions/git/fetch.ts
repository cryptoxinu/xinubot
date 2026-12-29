import { XinuError } from '../../../errors.ts';
import type { Clock } from '../../../ports.ts';
import type { Http } from '../../../web/http.ts';
import { type GitAt, type GitWish, isVersion } from './address.ts';
import { type LinkWish, newestOf, readingsOf } from './link.ts';
import { OneBuffer } from './one-buffer.ts';
import { PACK_LIMITS, objectsIn } from './pack.ts';
import { type TreeFiles, filesOfCommit } from './tree.ts';
import { FLUSH, NEXT_PART, lineOf, mainIn, packIn, refsIn, requireSpeaks, strange } from './wire.ts';

/** The files of a plug-in out of a repository, and the commit to which they belong for good. */
export interface Fetched extends TreeFiles {
  at: GitAt;
}

const [MOST_OF_REFS, LINES] = [1_000_000, 1_000_000];
/** Of all tags of a repository, of which a large one has many thousands. */
const MOST_OF_TAGS = 5_000_000;
/** For all of it: the greeting, the look-up, the pack and what is unpacked. A server that says nothing has less. */
export const [WHOLE_MS, SILENT_MS] = [120_000, 30_000];
const MOVED = 'moved';
/** What the server gave out for the commit is there whole and is of no use. Asked once more, it gives out the same. */
export const DAMAGED = 'damaged';
const HEADERS = {
  ...{ 'user-agent': 'XinuBot/1.0 (git)', 'git-protocol': 'version=2' },
  // A pack is packed already. An answer that is packed once more is not read: a little of it could stand for a lot.
  'accept-encoding': 'identity',
};
const isPlain = (encoding: string | undefined): boolean =>
  ['', 'identity'].includes((encoding ?? '').trim().toLowerCase());

/**
 * Fetches one commit without the program git: over the guarded dialer, as every other fetch, so nothing on the owner's own
 * network is reached. No sign-in, no cookie, no redirect, no set-up of this Mac or of the repository, no filter, no hook
 * and no other repository has a part in it. What comes is data, and stays in memory until it is judged.
 */
export class GitFetcher {
  readonly #http: Http;
  readonly #clock: Pick<Clock, 'setTimer'>;

  constructor(http: Http, clock: Pick<Clock, 'setTimer'>) {
    this.#http = http;
    this.#clock = clock;
  }

  /** `signal`: ends it at any moment, also while it is unpacked. */
  fetch(wish: GitWish, signal: AbortSignal): Promise<Fetched> {
    return this.#inTime(signal, (s) => this.#fetch(wish, s));
  }
  /**
   * What a link names, as the repository has it now. More than one: a version with a slash in its name is there beside one
   * without, and only whoever pasted the link knows which of them they mean.
   */
  meanings(o: LinkWish & { is: 'path' }, signal: AbortSignal): Promise<GitWish[]> {
    return this.#inTime(signal, async (s) => {
      const readings = readingsOf(o.path);
      const names = readings.flatMap((r) => [`refs/tags/${r.version}`, `refs/heads/${r.version}`]);
      const refs = refsIn(await this.#refs(await this.#open(o.url, s), names, s));
      const there = readings.filter(
        (r) => refs.has(`refs/tags/${r.version}`) || refs.has(`refs/heads/${r.version}`),
      );
      if (there.length === 0) throw noVersion();
      return there.map(({ version, subdir }) => ({
        ...{ url: o.url, version: o.version ?? version },
        ...(subdir === '' ? {} : { subdir }),
      }));
    });
  }
  /** What to take where a link names no version: the newest finished one, and then what the repository shows first. */
  newest(url: string, signal: AbortSignal): Promise<GitWish[]> {
    return this.#inTime(signal, async (s) => {
      const names = ['HEAD', 'refs/tags/'];
      const body = await this.#refs(await this.#open(url, s), names, s, MOST_OF_TAGS);
      const refs = refsIn(body);
      const tags = [...refs.keys()].flatMap((n) => (n.startsWith('refs/tags/') ? [n.slice(10)] : []));
      const tag = newestOf(tags);
      const main = mainIn(body);
      const head = refs.get('HEAD');
      const all: GitWish[] = [
        ...(tag === null ? [] : [{ url, version: tag }]),
        // A tag of the same name would go before the branch, so the commit is named then.
        ...(main !== null && isVersion(main) && !tags.includes(main)
          ? [{ url, version: main }]
          : head === undefined
            ? []
            : [{ url, commit: head }]),
      ];
      if (all.length > 0) return all;
      throw new XinuError('not_found', 'there is nothing in this repository yet', { field: 'url' });
    });
  }

  async #inTime<T>(signal: AbortSignal, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const late = new AbortController();
    const timer = this.#clock.setTimer(WHOLE_MS, () => late.abort());
    try {
      return await work(AbortSignal.any([signal, late.signal]));
    } catch (e) {
      if (!late.signal.aborted || signal.aborted) throw e;
      throw new XinuError('timeout', 'the repository took longer than two minutes');
    } finally {
      timer.cancel();
    }
  }

  /** The commit that a version of a repository means at this moment. Nothing of it is fetched. */
  async commitOf({ url, version = '' }: GitWish, signal: AbortSignal): Promise<string> {
    return this.#commitOf(await this.#open(url, signal), version, signal);
  }

  async #fetch(wish: GitWish, signal: AbortSignal): Promise<Fetched> {
    const { version, subdir } = wish;
    const url = await this.#open(wish.url, signal);
    const commit = wish.commit ?? (await this.#commitOf(url, version ?? '', signal));
    const asked = {
      maxBytes: PACK_LIMITS.bytes + LINES,
      body: [
        ...[lineOf('command=fetch\n'), NEXT_PART, lineOf('no-progress\n'), lineOf(`want ${commit}\n`)],
        ...[lineOf('deepen 1\n'), lineOf('done\n'), FLUSH],
      ].join(''),
    };
    const reply = await this.#ask(url, 'git-upload-pack', signal, asked);
    const at: GitAt = {
      ...{ url, commit },
      ...(version === undefined ? {} : { version }),
      ...(subdir === undefined ? {} : { subdir }),
    };
    try {
      // A complete reply can be damaged in its packet lines as well as in its compressed objects.
      return { ...(await filesIn(packIn(reply), at, signal)), at };
    } catch (e) {
      if (signal.aborted || !(e instanceof XinuError) || e.code !== 'tool_failed') throw e;
      throw new XinuError(e.code, e.message, { reason: DAMAGED });
    }
  }
  /** Greets the server, and gives the address under which it knows the repository. */
  async #open(url: string, signal: AbortSignal): Promise<string> {
    const greet = async (at: string): Promise<string> => {
      requireSpeaks(await this.#ask(at, 'info/refs?service=git-upload-pack', signal));
      return at;
    };
    try {
      return await greet(url);
    } catch (e) {
      const isMoved = e instanceof XinuError && e.details?.['reason'] === MOVED;
      if (!isMoved || url.endsWith('.git')) throw e;
      // Some servers know a repository only with this end. Where they lead to is not looked at.
      return await greet(`${url}.git`);
    }
  }

  /** What the version means at this moment. A tag goes before a branch of the same name. */
  async #commitOf(url: string, version: string, signal: AbortSignal): Promise<string> {
    const names = [`refs/tags/${version}`, `refs/heads/${version}`];
    const refs = refsIn(await this.#refs(url, names, signal));
    const commit = names.map((n) => refs.get(n)).find((c) => c !== undefined);
    if (commit !== undefined) return commit;
    throw noVersion();
  }
  /** Asks for the names that begin like one of these. */
  #refs(
    url: string,
    names: readonly string[],
    signal: AbortSignal,
    maxBytes = MOST_OF_REFS,
  ): Promise<Buffer> {
    return this.#ask(url, 'git-upload-pack', signal, {
      maxBytes,
      body: [
        ...[lineOf('command=ls-refs\n'), NEXT_PART, lineOf('peel\n'), lineOf('symrefs\n')],
        ...[...names.map((n) => lineOf(`ref-prefix ${n}\n`)), FLUSH],
      ].join(''),
    });
  }

  async #ask(
    url: string,
    path: string,
    signal: AbortSignal,
    { body, maxBytes = MOST_OF_REFS }: { body?: string; maxBytes?: number } = {},
  ): Promise<Buffer> {
    const kind = body === undefined ? 'advertisement' : 'result';
    const got = new OneBuffer();
    const { status, headers } = await this.#http.ask({
      ...{ url: new URL(`${url}/${path}`), signal, asker: { credentialId: 'plug-ins' } },
      ...{ totalMs: WHOLE_MS, idleMs: SILENT_MS, maxBytes },
      headers: {
        ...{ ...HEADERS, accept: `application/x-git-upload-pack-${kind}` },
        ...(body === undefined ? {} : { 'content-type': 'application/x-git-upload-pack-request' }),
      },
      ...(body === undefined ? {} : { method: 'POST' as const, body }),
      wants: (status, headers) => status === 200 && isPlain(headers['content-encoding']),
      read: (part) => {
        got.add(part);
        return true;
      },
    });
    if (status >= 300 && status < 400)
      throw new XinuError(
        'invalid_argument',
        'the repository has moved: this address leads on to another one',
        {
          ...{ field: 'url', reason: MOVED },
        },
      );
    if ([401, 403, 404, 410].includes(status))
      throw new XinuError('not_found', 'there is no repository at this address that everybody can read', {
        field: 'url',
      });
    if (status !== 200 || headers['content-type']?.split(';')[0] !== `application/x-git-upload-pack-${kind}`)
      throw strange();
    if (!isPlain(headers['content-encoding'])) throw strange();
    return got.bytes;
  }
}

const noVersion = (): XinuError =>
  new XinuError('not_found', 'the repository has no tag and no branch of this name', { field: 'version' });

async function filesIn(pack: Buffer, { commit, subdir }: GitAt, signal: AbortSignal): Promise<TreeFiles> {
  const objects = await objectsIn(pack, signal);
  // Found under the name that we made of what came: whatever else the server has sent is not this commit.
  if (objects.get(commit)?.type !== 'commit')
    throw new XinuError('not_found', 'the repository has no such commit', { field: 'commit' });
  return filesOfCommit(objects, commit, subdir);
}
