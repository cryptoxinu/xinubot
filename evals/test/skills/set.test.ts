import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { INDEX_TOKENS } from '../../../daemon/src/skills/index-text.ts';
import { parsed } from '../../../tools/src/workflows.ts';
import { ready } from '../../live/skills/meaning.ts';
import {
  askSet,
  keptSetLoad,
  loadOfSet,
  planOfSet,
  setPassed,
  setTable,
  wordless,
} from '../../live/skills/set.ts';
import { load, scriptedLab, talk } from './scripted-model.ts';

const SET = {
  everyday: ['good morning'],
  skills: [
    {
      ...{ name: 'green-friends', line: 'Looks after the balcony.', when: 'the balcony needs care' },
      ...{ notFor: ['buying flowers'], means: ['my ficus is brown', 'it droops'], near: ['a green car'] },
    },
  ],
  shipped: { 'skill-authoring': ['do it like this from now on'], 'learn-loop': ['judge the past weeks'] },
};

/** No word of the set stands in what a run wrote. */
const silent = (said: string): void =>
  assert.doesNotMatch(said, /ficus|droops|balcony|flowers|green|morning|weeks/);

const ROOT = join(import.meta.dirname, '../../..');
/** The command itself, with this text as its set. It has no key, and it never gets as far as a request. */
function ran(t: TestContext, text: string): { status: number | null; said: string } {
  const folder = mkdtempSync(join(tmpdir(), 'xinu-kept-set-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'set.json');
  writeFileSync(file, text);
  const args = [join(ROOT, 'evals/live/skills/set.live.ts'), '--set', file, '--room', String(INDEX_TOKENS)];
  const { status, stdout, stderr } = spawnSync(process.execPath, args, { encoding: 'utf8' });
  return { status, said: stdout + stderr };
}

test('skills.live_set_silent: a set that is missing, broken or of another form ends the run, and no word of it is written', (t) => {
  const whole = JSON.stringify(SET);
  const wrong: [string, RegExp][] = [
    ['', /the set is empty; .*XINU_SKILLS_SET/],
    ['my ficus is brown', /the set is not JSON/],
    [whole.replace('"my ficus is brown",', 'my ficus is brown'), /the set is not JSON/],
    [whole.slice(0, -9), /the set is not JSON/],
    [JSON.stringify({ ...SET, everyday: { 'my ficus is brown': 1 } }), /does not have the form/],
    [JSON.stringify({ ...SET, skills: [{ name: 'green-friends' }] }), /does not have the form/],
    [JSON.stringify({ ...SET, shipped: { 'skill-authoring': 'it droops' } }), /does not have the form/],
    ['null', /does not have the form/],
  ];
  for (const [text, why] of wrong) {
    const { status, said } = ran(t, text);
    assert.notEqual(status, 0);
    assert.match(said, why);
    silent(said);
  }
  const { status, said } = ran(t, whole);
  assert.equal(status, 0);
  assert.match(said, /^5 requests; [^]*Nothing was sent\./);
  silent(said);
});

test('skills.live_set_silent: an error on the way says what kind it is and not what it was about', async (t) => {
  const broken = Promise.reject(new TypeError('cannot read "my ficus is brown"'));
  await assert.rejects(wordless('the hints', broken), (e: Error) => {
    assert.equal(e.message, 'the hints: TypeError');
    assert.equal(e.cause, undefined);
    return true;
  });
  // The model of meaning refuses each sentence, with the sentence in its message.
  const said: unknown[] = [];
  t.mock.method(console, 'error', (...all: unknown[]) => void said.push(...all));
  t.mock.method(console, 'log', () => undefined);
  const about = { title: 'x', description: 'x', when: ['the balcony'], notFor: [], body: '' };
  const part = { name: 'x', skills: [{ name: 'x', about }], said: [] };
  const embed = (texts: string[]): Promise<Int8Array[]> =>
    Promise.reject(new Error(`no answer for ${texts.join()} and my ficus is brown`));
  await ready({ embed, wake: () => undefined, model: 1 }, [part]);
  assert.deepEqual(said, ['memory.meanings', 'Error']);
});

test('skills.live_set_job: the set reaches one step alone, nothing is kept of the run, and the list has its own size', async () => {
  const { on, jobs } = parsed(readFileSync(join(ROOT, '.github/workflows/live.yml'), 'utf8')) as {
    on: { workflow_dispatch: { inputs: Record<string, { default: string; options: string[] }> } };
    jobs: Record<string, { environment: string; steps: { uses?: string; run?: string }[] }>;
  };
  assert.deepEqual(Object.keys(on), ['workflow_dispatch'], 'by hand only');
  const { room, cap_dollars: cap } = on.workflow_dispatch.inputs;
  assert.equal(room?.default, String(INDEX_TOKENS));
  assert.equal(Math.max(...(cap?.options ?? []).map(Number)), 5);
  const { environment, steps } = jobs['skills-set'] ?? assert.fail();
  assert.equal(environment, 'live');
  assert.ok(steps.every((s) => !(s.uses ?? '').includes('artifact')));
  const withSet = steps.filter((s) => JSON.stringify(s).includes('XINU_SKILLS_SET'));
  assert.deepEqual(withSet, [steps.at(-1)]);
  const { requests } = await keptSetLoad();
  assert.equal(requests, 293);
});

test('skills.live_set: a kept set is asked part by part with the index that ships, and what it takes is known before', async (t) => {
  const plan = await planOfSet(SET);
  assert.deepEqual(
    plan.parts.map((p) => p.said.length),
    [1, 2, 1, 1],
  );
  assert.equal(plan.left, 1, 'a skill that is off cannot be found');
  const { requests, cachedRead, cacheWrite, index } = await loadOfSet(plan);
  assert.deepEqual([requests, cachedRead], [5, 4 * cacheWrite]);
  assert.ok(index > 0 && index <= 1_500);

  const right = [talk, load('green-friends'), load('green-friends'), talk, load('skill-authoring')];
  const good = await scriptedLab(t, { turns: right });
  const told: string[] = [];
  const report = await askSet(good.lab, good.main, plan, new Map([['it droops', []]]), (l) => told.push(l));
  assert.equal(setPassed(report), true, setTable([report]));
  assert.ok(good.calls().every((c) => c.body.includes('green-friends: Looks after the balcony.')));
  assert.equal(told.length, 4, 'each part as soon as it is done');
  assert.match(told[1] ?? '', /, means one: asked 2, right 2 of 2, quiet 0 of 0$/);
  silent([setTable([report]), ...told].join('\n'));

  const eager = await scriptedLab(t, { turns: right.map(() => load('green-friends')) });
  assert.equal(setPassed(await askSet(eager.lab, eager.main, plan)), false);
});
