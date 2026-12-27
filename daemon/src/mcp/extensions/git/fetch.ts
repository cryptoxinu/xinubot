import { XinuError } from '../../../errors.ts';
import type { Got, Http } from '../../../web/http.ts';
import type { GitAt, GitWish } from './address.ts';
import { PACK_LIMITS, objectsIn } from './pack.ts';
import { type TreeFiles, filesOfCommit } from './tree.ts';
import { FLUSH, NEXT_PART, lineOf, packIn, refsIn, requireSpeaks, strange } from './wire.ts';

/** The files of a plug-in out of a repository, and the commit to which they belong for good. */
export interface Fetched extends TreeFiles {
  at: GitAt;
}

const [MOST_OF_REFS, LINES] = [1_000_000, 1_000_000];
const [SOON_MS, SILENT_MS, PACK_MS] = [30_000, 30_000, 120_000];
const MOVED = 'moved';
const HEADERS = { 'user-agent': 'XinuBot/1.0 (git)', 'git-protocol': 'version=2' };

/**
 * Fetches one commit without the program git: over the guarded dialer, as every other fetch, so nothing on the owner's own
 * network is reached. No sign-in, no cookie, no redirect, no set-up of this Mac or of the repository, no filter, no hook
 * and no other repository has a part in it. What comes is data, and stays in memory until it is judged.
 */
export class GitFetcher {
  readonly #http: Http;

  constructor(http: Http) {
    this.#http = http;
  }

  async fetch(wish: GitWish, signal: AbortSignal): Promise<Fetched> {
    const { version, subdir } = wish;
    const url = await this.#open(wish.url, signal);
    const commit = wish.commit ?? (await this.#commitOf(url, version ?? '', signal));
    const answer = await this.#ask(url, 'git-upload-pack', signal, {
      body: [
        ...[lineOf('command=fetch\n'), NEXT_PART, lineOf('no-progress\n'), lineOf(`want ${commit}\n`)],
        ...[lineOf('deepen 1\n'), lineOf('done\n'), FLUSH],
      ].join(''),
      ...{ totalMs: PACK_MS, maxBytes: PACK_LIMITS.bytes + LINES },
    });
    const objects = await objectsIn(packIn(answer.body), signal);
    // Found under the name that we made of what came: whatever else the server has sent is not this commit.
    if (objects.get(commit)?.type !== 'commit')
      throw new XinuError('not_found', 'the repository has no such commit', { field: 'commit' });
    const at: GitAt = {
      ...{ url, commit },
      ...(version === undefined ? {} : { version }),
      ...(subdir === undefined ? {} : { subdir }),
    };
    return { ...filesOfCommit(objects, commit, subdir), at };
  }

  /** Greets the server, and gives the address under which it knows the repository. */
  async #open(url: string, signal: AbortSignal): Promise<string> {
    const greet = async (at: string): Promise<string> => {
      requireSpeaks((await this.#ask(at, 'info/refs?service=git-upload-pack', signal)).body);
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
    const { body } = await this.#ask(url, 'git-upload-pack', signal, {
      body: [
        ...[lineOf('command=ls-refs\n'), NEXT_PART, lineOf('peel\n')],
        ...[...names.map((n) => lineOf(`ref-prefix ${n}\n`)), FLUSH],
      ].join(''),
    });
    const refs = refsIn(body);
    const commit = names.map((n) => refs.get(n)).find((c) => c !== undefined);
    if (commit !== undefined) return commit;
    throw new XinuError('not_found', 'the repository has no tag and no branch of this name', {
      field: 'version',
    });
  }

  async #ask(
    url: string,
    path: string,
    signal: AbortSignal,
    {
      body,
      totalMs = SOON_MS,
      maxBytes = MOST_OF_REFS,
    }: { body?: string; totalMs?: number; maxBytes?: number } = {},
  ): Promise<Got> {
    const kind = body === undefined ? 'advertisement' : 'result';
    const got = await this.#http.ask({
      ...{ url: new URL(`${url}/${path}`), signal, asker: { credentialId: 'plug-ins' } },
      ...{ totalMs, idleMs: SILENT_MS, maxBytes },
      headers: {
        ...{ ...HEADERS, accept: `application/x-git-upload-pack-${kind}` },
        ...(body === undefined ? {} : { 'content-type': 'application/x-git-upload-pack-request' }),
      },
      ...(body === undefined ? {} : { method: 'POST' as const, body }),
      wants: (status) => status === 200,
    });
    const { status, headers } = got;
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
    return got;
  }
}
