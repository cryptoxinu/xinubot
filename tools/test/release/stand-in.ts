import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { ROOT } from '../../src/lib.ts';
import type { Desk } from '../../src/release/act.ts';
import type { Pull, Run } from '../../src/release/facts.ts';
import type { Remote, Seen, Wanted } from '../../src/release/remote.ts';
import { inTree } from '../../src/release/tree.ts';
import { filesOfRelease } from '../../src/released/folder.ts';
import { type Repo, scratchRepo } from '../helpers.ts';

/** The files of ours that the act reads on `main`. */
const READ = [
  '.github/workflows/release-mac.yml',
  '.github/workflows/testflight.yml',
  '.github/workflows/release-offer.yml',
  'daemon/src/access/manifests',
  'daemon/src/features/list.ts',
  'daemon/src/store/migrations',
  'proto/schema',
  'proto/src/wire.ts',
  'recipes',
];
const SECRET = /\bsecrets\.([A-Z][A-Z0-9_]*)/g;

/** GitHub as somebody sees it who only knows its API: a repository, runs that a test ends, requests and releases. */
export class RemoteStandIn implements Remote {
  readonly owner = 'x';
  readonly runs = new Map<string, Run>();
  /** The last run of each key that was green. */
  readonly #passed = new Map<string, Run>();
  readonly pulls = new Map<string, Pull>();
  readonly shown: Seen[] = [];
  readonly rooms = new Map<string, string[]>();
  readonly did: string[] = [];
  latest: string | undefined;
  /** How often somebody has to look before a run that was started is seen. */
  isSlow = 0;
  readonly #there: Repo;
  #ids = 0;

  constructor(there: Repo) {
    this.#there = there;
  }

  /** The key: the workflow, what started it, the branch or the tag, and the commit or the title. */
  ends(key: string, state: Run['state'], failed: string[] = []): void {
    this.#ids += 1;
    const run = { id: this.#ids, state, url: `https://example.com/${this.#ids}`, failed };
    this.runs.set(key, run);
    if (state === 'green') this.#passed.set(key, run);
  }
  /** As if it had never run. */
  forgets(key: string): void {
    this.runs.delete(key);
    this.#passed.delete(key);
  }
  run(workflow: string, { by, branch, commit, title, hasPassed }: Wanted): Run | undefined {
    if (this.isSlow > 0) {
      this.isSlow -= 1;
      return undefined;
    }
    const from = hasPassed === true ? this.#passed : this.runs;
    const runs = by.flatMap(
      (event) => from.get(`${workflow} ${event} ${branch} ${commit ?? title ?? ''}`) ?? [],
    );
    return runs.sort((a, b) => b.id - a.id)[0];
  }
  releases(): Seen[] {
    return [...this.shown];
  }
  offered(): string | undefined {
    return this.latest;
  }
  pull(branch: string): Pull | undefined {
    return this.pulls.get(branch);
  }
  secrets(environment: string): string[] | undefined {
    return this.rooms.get(environment);
  }
  branch(name: string, commit: string): void {
    this.did.push(`branch ${name}`);
    this.#there.git('update-ref', `refs/heads/${name}`, commit);
  }
  tag(name: string, commit: string): void {
    this.did.push(`tag ${name}`);
    this.#there.git('update-ref', `refs/tags/${name}`, commit);
  }
  ask({ branch }: { branch: string }): void {
    this.did.push(`ask ${branch}`);
    const head = this.#there.git('rev-parse', `refs/heads/${branch}`);
    this.pulls.set(branch, {
      number: this.pulls.size + 1,
      url: `https://example.com/pull`,
      ...{ state: 'open', head, isDraft: false },
    });
  }
  merge(number: number, head: string): void {
    const [branch = '', pull] = [...this.pulls].find(([, p]) => p.number === number) ?? [];
    if (pull?.head !== head) throw new Error('the branch has moved');
    this.did.push(`merge ${branch}`);
    this.#there.git(
      'merge',
      '--quiet',
      '--no-ff',
      '-m',
      `Merge pull request #${number} from x/${branch}`,
      head,
    );
    this.pulls.set(branch, { ...pull, state: 'merged', merged: this.#there.git('rev-parse', 'HEAD') });
  }
  start(workflow: string, ref: string, inputs: Record<string, string>): void {
    this.did.push(`start ${workflow} ${ref}${inputs['tag'] === undefined ? '' : ` ${inputs['tag']}`}`);
    const commit = this.#there.git('rev-parse', `${ref}^{commit}`);
    const its = workflow === 'testflight.yml' ? `testflight ${inputs['tag'] ?? ''}` : commit;
    this.ends(`${workflow} workflow_dispatch ${ref} ${its}`, 'waits');
  }
  take(_run: number, name: string, folder: string): void {
    const branches = `refs/heads/*/${name.slice('kept-'.length)}`;
    const commit = this.#there.git('for-each-ref', '--format=%(objectname)', branches);
    const files = inTree(this.#there.dir, commit, (root) =>
      filesOfRelease(root, commit, Buffer.from('an installation')),
    );
    for (const [file, bytes] of files) writeFileSync(join(folder, file), bytes);
  }
  deliver(version: string, commit: string, run: number): void {
    const draft = this.shown.find((r) => r.version === version && r.isDraft);
    if (!draft) throw new Error('missing draft');
    this.did.push(`deliver ${version} ${commit} ${run}`);
    draft.isDraft = false;
    this.latest = version;
  }
  withdraw(version: string, previous: string | undefined): void {
    const current = this.shown.find((r) => r.version === version && !r.isDraft);
    if (current === undefined) throw new Error('no such release');
    current.isWithdrawn = true;
    this.did.push(previous === undefined ? 'offer none' : `offer mac-v${previous}`);
    this.latest = previous;
  }
  /** The draft that release-mac.yml lays once everything is signed. */
  lays(version: string): void {
    this.shown.unshift({ version, isDraft: true });
  }
  end(tag: string): void {
    this.did.push(`end ${tag}`);
    const its = this.shown.filter((r) => `mac-v${r.version}` === tag);
    if (its.length === 0 || its.some((r) => !r.isDraft)) throw new Error(`${tag} is no draft`);
    for (const one of its) one.isEnded = true;
  }
}

export interface Lab {
  desk: Desk;
  remote: RemoteStandIn;
  /** The repository at GitHub, with `main` checked out. */
  there: Repo;
  /** A commit on `main` that is green. */
  lands: (files: Record<string, string>, message?: string) => string;
}

export function releaseLab(t: TestContext): Lab {
  const there = scratchRepo(t);
  for (const path of READ) {
    mkdirSync(join(there.dir, path, '..'), { recursive: true });
    cpSync(join(ROOT, path), join(there.dir, path), { recursive: true });
  }
  const remote = new RemoteStandIn(there);
  const lands = (files: Record<string, string>, message = 'a change'): string => {
    for (const [path, content] of Object.entries(files)) there.write(path, content);
    const commit = there.commit(message);
    for (const name of ['ci.yml', 'mac.yml']) remote.ends(`${name} push main ${commit}`, 'green');
    return commit;
  };
  lands({ 'daemon/src/one.ts': '1', 'relay/one.ts': '1' }, 'first');
  for (const name of ['release', 'testflight']) {
    const text = JSON.stringify(READ.slice(0, 2).map((p) => there.git('show', `HEAD:${p}`)));
    remote.rooms.set(name, [...new Set([...text.matchAll(SECRET)].map(([, s = '']) => s))]);
  }
  remote.rooms.set('offer', []);
  const here = scratchRepo(t);
  here.git('remote', 'add', 'origin', there.dir);
  return { desk: { repo: here.dir, remote, pause: () => Promise.resolve() }, remote, there, lands };
}
