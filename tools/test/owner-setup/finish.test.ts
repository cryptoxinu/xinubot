import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { parse } from 'yaml';
import { ROOT } from '../../src/lib.ts';
import { OFFER, ROOMS, ROUNDS, finish } from '../../src/owner-setup/finish.ts';
import { GitHub, endedName } from '../../src/owner-setup/github.ts';
import { lab } from './lab.ts';

const [TAG, COMMIT] = ['mac-v1.2.0', 'c0'.repeat(20)];
const list = (host = 'aa'): string =>
  JSON.stringify({
    host: { commit: COMMIT, sha256: host.repeat(32), bundleId: 'org.example.host' },
    clientMac: { sha256: 'bb'.repeat(32), bundleId: 'org.example.client' },
  });

/** A repository that is locked, with a draft, and a person who has tried nothing yet. */
async function draft(t: TestContext) {
  const x = await lab(t);
  new GitHub(x.github.gh, x.outside.repository).lock();
  const sent: { args: readonly string[]; body: Record<string, unknown> }[] = [];
  let lies = list();
  let called = 'Xinu Host 1.2.0';
  const outside = {
    ...x.outside,
    gh: (args: readonly string[], input = ''): string => {
      if (args[0] === 'release' && args[1] === 'list')
        return JSON.stringify([
          { tagName: 'mac-v1.1.0', name: endedName('1.1.0') },
          { tagName: TAG, name: called },
        ]);
      if (args[0] === 'release') {
        assert.deepEqual(args.slice(0, 3), ['release', 'download', TAG]);
        return lies;
      }
      if (args.some((a) => a.endsWith('/dispatches'))) {
        sent.push({ args, body: JSON.parse(input) as Record<string, unknown> });
        return '';
      }
      assert.equal(args.length, 2, `it only reads: ${args.join(' ')}`);
      return x.github.gh(args, input);
    },
  };
  const file = join(outside.downloads, 'st69.json');
  return {
    ...x,
    outside,
    sent,
    file,
    lays: (text: string) => void (lies = text),
    calls: (name: string) => void (called = name),
  };
}
interface Trials {
  tag: string;
  made: string;
  refused: string[];
  runs: Record<string, unknown>[];
}
const read = (file: string): Trials => JSON.parse(readFileSync(file, 'utf8')) as Trials;
const fill = (file: string): void => {
  const trials = read(file);
  const runs = trials.runs.map((r) => ({ ...r, tries: [...ROUNDS.tries], posted: 0, seen: 0, signed: 0 }));
  writeFileSync(
    file,
    JSON.stringify({ ...trials, refused: ['org.example.host', 'org.example.client'], runs }),
  );
};

test('owner-setup.finish: it lays a sheet for the twelve rounds, and hands nothing in before all are written down', async (t) => {
  const x = await draft(t);
  finish(x.outside, TAG);
  assert.deepEqual([x.sent, x.opened], [[], [x.file]]);
  const { runs, refused, tag } = read(x.file);
  assert.deepEqual([runs.length, refused, tag], [12, [], TAG]);
  // Nothing on the sheet says that something was tried.
  for (const r of runs)
    assert.deepEqual([r['tries'], r['posted'], r['seen'], r['signed']], [[], null, null, null]);
  assert.throws(
    () => finish(x.outside, TAG),
    /nothing was sent\.\nNot written down yet: host, host, published; /,
  );

  fill(x.file);
  const almost = read(x.file);
  almost.runs[4] = { ...almost.runs[4], seen: null };
  writeFileSync(x.file, JSON.stringify(almost));
  assert.throws(() => finish(x.outside, TAG), /\nNot written down yet: host, node, updated$/);
  assert.deepEqual(x.sent, []);
});

test('owner-setup.finish: both records go to the workflow that offers, on the tag, with how GitHub is locked', async (t) => {
  const x = await draft(t);
  finish(x.outside, TAG);
  fill(x.file);
  finish(x.outside, TAG);
  const [{ args, body } = { args: [], body: {} }, ...more] = x.sent;
  assert.equal(more.length, 0);
  assert.ok(args.includes(`repos/Someone/thebot/actions/workflows/${OFFER}/dispatches`));
  assert.equal(body['ref'], TAG);
  const inputs = body['inputs'] as Record<string, string>;
  const flow = parse(readFileSync(join(ROOT, '.github/workflows', OFFER), 'utf8')) as {
    on: { workflow_dispatch: { inputs: object } };
  };
  assert.deepEqual(Object.keys(inputs).sort(), Object.keys(flow.on.workflow_dispatch.inputs).sort());
  assert.deepEqual(JSON.parse(inputs['hand_trials'] ?? ''), read(x.file));
  const rooms = JSON.parse(inputs['rooms'] ?? '') as {
    commit: string;
    environments: Record<string, { protection_rules: { reviewers?: object[] }[]; branch_policies: object[] }>;
    rulesets: object[];
  };
  assert.deepEqual(
    [rooms.commit, Object.keys(rooms.environments), rooms.rulesets.length],
    [COMMIT, [...ROOMS], 2],
  );
  assert.deepEqual(rooms.environments['offer']?.protection_rules[0]?.reviewers, [{ reviewer: { id: 7 } }]);
  assert.deepEqual(rooms.environments['offer'].branch_policies, [{ name: 'mac-v*', type: 'tag' }]);
  assert.match(x.said.at(-1) ?? '', /actions\/workflows\/release-offer\.yml$/);
});

test('owner-setup.finish: a sheet with a round taken out, no refused app or old trials is told before anything is sent', async (t) => {
  const x = await draft(t);
  finish(x.outside, TAG);
  fill(x.file);
  const whole = read(x.file);
  const [first = {}, second = {}, ...rest] = whole.runs;
  const wrong: [Partial<Trials>, RegExp][] = [
    [{ runs: [first, ...rest] }, /\nTaken out: host, host, updated$/],
    [{ runs: [] }, /\nTaken out: host, host, published; .*client, node, returned$/],
    [{ runs: [...whole.runs, second] }, /\nThere twice: host, host, updated$/],
    [{ runs: [...whole.runs, { ...second, build: 'other' }] }, /\nNo round of the drill: host, host, other$/],
    [{ refused: [] }, /\nMissing in "refused": org\.example\.host; org\.example\.client$/],
    [{ refused: ['org.example.host'] }, /\nMissing in "refused": org\.example\.client$/],
    [
      { refused: [...whole.refused, 'org.example.other'] },
      /\nNot of this release, in "refused": org\.example\.other$/,
    ],
    [{ refused: [...whole.refused, 'org.example.host'] }, /\nThere twice in "refused": org\.example\.host$/],
    [
      { made: new Date(Date.now() - 8 * 24 * 60 * 60_000).toISOString() },
      /\nThe sheet is older than seven days/,
    ],
    [{ made: 'yesterday' }, /\nThe sheet is older than seven days/],
    // All at once, so that nobody comes back for the next one.
    [{ runs: [first, ...rest], refused: [] }, /\nTaken out: .*\nMissing in "refused": /],
  ];
  for (const [change, why] of wrong) {
    writeFileSync(x.file, JSON.stringify({ ...whole, ...change }));
    assert.throws(() => finish(x.outside, TAG), why);
    assert.deepEqual(x.sent, []);
  }
  writeFileSync(x.file, JSON.stringify(whole));
  finish(x.outside, TAG);
  assert.equal(x.sent.length, 1);
});

test('owner-setup.finish: a version that was let go of is not handed in', async (t) => {
  const x = await draft(t);
  finish(x.outside, TAG);
  fill(x.file);
  x.calls(endedName('1.2.0'));
  assert.throws(() => finish(x.outside, TAG), /You have let go of mac-v1\.2\.0/);
  assert.deepEqual(x.sent, []);
});

test('owner-setup.finish: trials of another build, or of no release, are not handed in', async (t) => {
  const x = await draft(t);
  assert.throws(() => finish(x.outside, 'main'), /is no release/);
  assert.equal(existsSync(x.file), false);
  finish(x.outside, TAG);
  fill(x.file);
  x.lays(list('cc'));
  assert.throws(() => finish(x.outside, TAG), /is about another build/);
  writeFileSync(x.file, '{');
  assert.throws(() => finish(x.outside, TAG), /cannot be read/);
  x.lays('{"host":{}}');
  assert.throws(() => finish(x.outside, TAG), /does not name both apps/);
  assert.deepEqual(x.sent, []);
});

test('owner-setup.finish: extra personal notes stay on the Mac', async (t) => {
  const x = await draft(t);
  finish(x.outside, TAG);
  fill(x.file);
  writeFileSync(x.file, JSON.stringify({ ...read(x.file), note: 'private' }));
  assert.throws(() => finish(x.outside, TAG), /original sheet/);
  assert.deepEqual(x.sent, []);
});
