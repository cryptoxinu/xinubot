import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  linkSync,
  mkdirSync,
  symlinkSync,
  unlinkSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { systemClock } from '../../../daemon/src/clock.ts';
import { IMAGE, PART_BYTES, PROOF, readerIn, releasesOver } from '../../../daemon/src/update/fetch.ts';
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
    changed: false,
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
      if (part === '/contents/release.json?ref=' + head)
        return args.includes('-H')
          ? contents('release.json').toString()
          : json({ sha: options.changed ? '' : files['release.json'] });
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
        if (body.length === 0) return { status: 404, headers: {}, body };
        await a.into?.(body);
        return { status: 200, headers: {}, body };
      },
    },
    systemClock,
    () => Promise.resolve('fixture'),
  );
  const signal = new AbortController().signal;
  const r = await reader.newest(repo, signal, false);
  assert.ok(r);
  assert.equal(r.version, '1.2.0');
  assert.equal(await reader.proof(repo, r, signal), 'proof');
  const to = join(scratchDir(t), IMAGE);
  await reader.image(repo, r, to, signal);
  assert.equal(readFileSync(to, 'utf8'), 'image1.2.0');
  h.options.changed = true;
  assert.throws(() => h.remote().offered(), /differs/);
  h.options.changed = false;
  h.remote().withdraw('1.2.0', '1.0.0');
  await assert.rejects(reader.proof(repo, r, signal));
  const earlier = await reader.newest(repo, signal, true);
  assert.ok(earlier);
  assert.equal(earlier.version, '1.0.0');
  h.remote().withdraw('1.0.0', undefined);
  assert.equal(h.remote().offered(), undefined);
  assert.equal(await reader.newest(repo, signal, true), null);
  await assert.rejects(reader.proof(repo, earlier, signal));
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
});

test('the installation reads only its own private, unlinked credential', async (t) => {
  const root = scratchDir(t);
  const run = join(root, 'run');
  mkdirSync(run);
  const path = join(run, 'update-reader');
  const other = join(run, 'other');
  await assert.rejects(readerIn(root));
  writeFileSync(other, 'fixture_reader_only\n', { mode: 0o600 });
  symlinkSync(other, path);
  await assert.rejects(readerIn(root));
  unlinkSync(path);
  linkSync(other, path);
  await assert.rejects(readerIn(root));
  unlinkSync(other);
  chmodSync(path, 0o644);
  await assert.rejects(readerIn(root));
  chmodSync(path, 0o600);
  assert.equal(await readerIn(root), 'fixture_reader_only');
});

test('a split image takes the last short part and checks the digest across both parts', async (t) => {
  const bytes = Buffer.alloc(PART_BYTES + 3, 7);
  const h = hub();
  h.remote().deliver('1.0.0', commit, 1);
  const paths: string[] = [];
  const reader = releasesOver(
    {
      async ask(a) {
        const body =
          a.into === undefined
            ? h.contents('release.json')
            : bytes.subarray(paths.length * PART_BYTES, (paths.length + 1) * PART_BYTES);
        if (a.into) {
          paths.push(a.url.pathname);
          assert.equal(a.maxBytes, body.length);
          await a.into(body);
        }
        return { status: 200, headers: {}, body };
      },
    },
    systemClock,
    () => Promise.resolve('fixture'),
  );
  const signal = new AbortController().signal;
  const r = await reader.newest(repo, signal, true);
  assert.ok(r);
  const to = join(scratchDir(t), IMAGE);
  await reader.image(repo, { ...r, size: bytes.length, sha256: hash(bytes) }, to, signal);
  assert.deepEqual(
    paths,
    [0, 1].map((i) => `/${at}/contents/mac-v1.0.0/${IMAGE}.${i}`),
  );
  assert.equal(hash(readFileSync(to)), hash(bytes));
});
