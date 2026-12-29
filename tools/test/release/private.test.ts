import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { systemClock } from '../../../daemon/src/clock.ts';
import { IMAGE, PART_BYTES, PROOF, releasesOver } from '../../../daemon/src/update/fetch.ts';
import type { Gh } from '../../src/owner-setup/github.ts';
import { GitHubRemote } from '../../src/release/remote.ts';
import { scratchDir } from '../helpers.ts';

const repo = 'example/app';
const at = 'repos/' + repo + '-updates';
const commit = 'a'.repeat(40);
const hash = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');

function hub() {
  const data = new Map<string, Buffer>();
  const options = {
    private: true,
    version: '1.0.0',
    other: false,
    interrupt: false,
    wrong: false,
    extra: false,
  };
  let files: Record<string, string> = {};
  let tree: Record<string, string> = {};
  let head = commit;
  let index = '{"lists":{},"withdrawn":[]}';
  const writes: string[] = [];
  const contents = (name: string): Buffer => data.get(files[name] ?? '') ?? Buffer.alloc(0);
  const gh: Gh = (args, input) => {
    const { version } = options;
    const json = JSON.stringify;
    const path = args.find((a) => a.startsWith('repos/')) ?? '';
    if (path === `repos/${repo}/releases?per_page=100`) {
      const r = { draft: true, name: `Xinu Host ${version}`, tag_name: 'mac-v' + version };
      return json(options.extra ? [r, r] : [r]);
    }
    if (args[0] === 'run' || args[0] === 'release') {
      assert.equal(args[1], 'download');
      const folder = args.at(-1) ?? '';
      mkdirSync(folder);
      const image = Buffer.from('image' + version);
      const host = {
        bundleId: 'org.example.host',
        version,
        build: 1,
        commit,
        size: image.length,
        sha256: hash(image),
        minMacos: '26.0',
      };
      const draft: Record<string, string | Buffer> = {
        [IMAGE]: image,
        [PROOF]: 'proof',
        'release.json': json({ host }),
        'Xinu-Bot.dmg': 'client',
        'Xinu-Bot.dmg.sigstore.json': 'proof',
        'Xinu-Install.dmg': 'kit',
        'dependencies.json': '{}',
      };
      const sum = Object.keys(draft)
        .sort()
        .map((name) => hash(draft[name] ?? '') + '  ' + name + '\n')
        .join('');
      if (args[0] === 'run') writeFileSync(join(folder, 'approved'), hash(sum) + '\n');
      else {
        if (options.other) draft['Xinu-Install.dmg'] = 'changed';
        for (const [name, bytes] of Object.entries(draft)) writeFileSync(join(folder, name), bytes);
      }
      return '';
    }
    assert.ok(path.startsWith(at), path);
    const part = path.slice(at.length);
    if (input === undefined) {
      if (part === '')
        return json({
          private: options.private,
          visibility: 'private',
          fork: false,
          full_name: repo + '-updates',
        });
      if (part === '/commits/main') return json({ sha: head, commit: { tree: { sha: head } } });
      if (part === '/contents/index.json?ref=' + head) return index;
      if (part === '/contents/release.json?ref=main')
        return options.wrong ? '{}' : contents('release.json').toString();
      throw new Error(part);
    }
    const body = JSON.parse(input) as {
      tree: { path: string; sha: string }[];
      content: string;
      sha: string;
      force: boolean;
      parents: string[];
    };
    writes.push(part);
    const sha = hash(input).slice(0, 40);
    if (part === '/git/blobs') data.set(sha, Buffer.from(body.content, 'base64'));
    else if (part === '/git/trees')
      tree = { ...files, ...Object.fromEntries(body.tree.map((f) => [f.path, f.sha])) };
    else if (part === '/git/commits') assert.deepEqual(body.parents, [head]);
    else if (part === '/git/refs/heads/main') {
      assert.equal(body.force, false);
      if (options.interrupt) throw new Error('interrupted');
      head = body.sha;
      files = tree;
      index = contents('index.json').toString();
    } else throw new Error(part);
    return json({ sha });
  };
  return { options, writes, contents, remote: () => new GitHubRemote(gh, repo) };
}

test('a fresh reader sees complete private offers, no partial upload and a durable withdrawal', async (t) => {
  const h = hub();
  assert.equal(h.remote().offered(), undefined);
  h.remote().deliver('1.0.0', commit, 1);
  h.options.version = '1.2.0';
  h.options.interrupt = true;
  assert.throws(() => h.remote().deliver('1.2.0', commit, 2), /interrupted/);
  assert.equal(h.remote().offered(), '1.0.0');
  h.options.interrupt = false;
  h.remote().deliver('1.2.0', commit, 2);
  assert.equal(h.remote().offered(), '1.2.0');
  const reader = releasesOver(
    {
      async ask(a) {
        assert.equal(a.url.origin, 'https://api.github.com');
        assert.equal(a.headers?.['authorization'], 'Bearer fixture');
        assert.equal(a.url.search, '?ref=main');
        const body = h.contents(a.url.pathname.slice(('/' + at + '/contents/').length));
        assert.ok(body.length > 0);
        await a.into?.(body);
        return { status: 200, headers: {}, body };
      },
    },
    systemClock,
    () => Promise.resolve('fixture'),
  );
  const signal = new AbortController().signal;
  const r = await reader.newest(repo, signal, false);
  assert.equal(r.version, '1.2.0');
  assert.equal(await reader.proof(repo, r, signal), 'proof');
  const to = join(scratchDir(t), IMAGE);
  await reader.image(repo, r, to, signal);
  assert.equal(readFileSync(to, 'utf8'), 'image1.2.0');
  h.remote().withdraw('1.2.0', '1.0.0');
  assert.equal((await reader.newest(repo, signal, true)).version, '1.0.0');
  assert.ok(
    h
      .remote()
      .releases()
      .find((x) => x.version === '1.2.0')?.isWithdrawn,
  );
  assert.throws(() => h.remote().deliver('1.2.0', commit, 2));
});

test('a public destination, changed kit, duplicate draft or wrong commit writes nothing', () => {
  for (const change of [{ private: false }, { other: true }, { extra: true }, {}]) {
    const h = hub();
    Object.assign(h.options, change);
    assert.throws(() =>
      h.remote().deliver('1.0.0', Object.keys(change).length === 0 ? 'b'.repeat(40) : commit, 1),
    );
    assert.deepEqual(h.writes, []);
  }
  const h = hub();
  h.options.wrong = true;
  assert.throws(() => h.remote().deliver('1.0.0', commit, 1));
  h.options.version = '0.9.0';
  assert.throws(() => h.remote().deliver('0.9.0', commit, 2), /replace/);
});

test('a redirect never gets a reader and a missing reader sends nothing', async () => {
  let calls = 0;
  const ask = () => {
    calls++;
    return Promise.resolve({
      status: 302,
      headers: { location: 'https://example.org/' },
      body: Buffer.alloc(0),
    });
  };
  for (const reader of [() => Promise.reject(new Error('missing')), () => Promise.resolve('fixture')]) {
    await assert.rejects(
      releasesOver({ ask }, systemClock, reader).newest(repo, new AbortController().signal, false),
    );
  }
  assert.equal(calls, 1);
  assert.ok(PART_BYTES < 100_000_000);
});
