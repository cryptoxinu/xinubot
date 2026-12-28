import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { insertRow } from '../../src/connections/rows.ts';
import type { Credentials } from '../../src/connections/types.ts';
import { GitHubClient } from '../../src/connectors/github/client.ts';
import { githubConfirm } from '../../src/connectors/github/confirm.ts';
import { GITHUB_NOTICES } from '../../src/connectors/github/descriptor.ts';
import { githubSource } from '../../src/connectors/github/source.ts';
import { registerTriggerSource } from '../../src/scheduler/triggers/port.ts';
import type { Ask, Got } from '../../src/web/http.ts';
import { automation } from '../support/automations.ts';
import { MINUTE } from '../support/scheduler-lab.ts';
import { speaks, triggersLab } from '../support/triggers-lab.ts';

const account = 'acc_01JZZZZZZZZZZZZZZZZZZZZZZ4';
const repos = { 'sample/project': { id: 11, defaultBranch: 'main' } };
const more = { ...repos, 'example/other': { id: 12, defaultBranch: 'main' } };
const credentials: Credentials = {
  entry: (name) => (name === 'token' ? ['github', 'pat', 'made_up'].join('_') : undefined),
  token: () => assert.fail('no OAuth'),
  claims: () => null,
};

const watching = (over: typeof repos, name = 'Reviews') =>
  automation({
    ...{ name, prompt: 'Say what to look at.' },
    trigger: {
      kind: 'event_source',
      source: {
        ...{ type: 'registered', name: 'github' },
        params: {
          ...{ account, repos: Object.keys(over), what: 'review_asked' },
          selection: { ownerId: 7, repos: over, maxRunsPerDay: 5 },
        },
      },
      ...{ state: 'new_items', extract: { type: 'text' }, cooldown: 0 },
    },
  });

/** The real source in the real scheduler, over a GitHub that says of each pull request whether the owner is asked. */
async function setup(t: TestContext) {
  const pulls = new Map<number, boolean>();
  const row = (id: number) => ({
    ...{ id, number: id + 10, state: 'open', author_association: 'MEMBER' },
    ...{ base: { repo: { id: 11 } }, head: { repo: { id: 11 } } },
    requested_reviewers: [{ id: pulls.get(id) === true ? 7 : 9 }],
  });
  const http = {
    ask({ url: { pathname } }: Ask): Promise<Got> {
      const one = /\/pulls\/(\d+)$/.exec(pathname)?.[1];
      const all = pathname.startsWith('/repos/sample/project/') ? [...pulls.keys()] : [];
      const body = JSON.stringify(one === undefined ? all.map(row) : row(Number(one) - 10));
      return Promise.resolve({ status: 200, headers: {}, body: Buffer.from(body) });
    },
  };
  const lab = await triggersLab(
    t,
    {},
    {
      wire(h) {
        const { clock } = h;
        const withClient = (all: readonly (readonly [string, (typeof more)['example/other']])[]) => {
          const repos = Object.fromEntries(all);
          return { repos, client: new GitHubClient({ http, clock, repos }) };
        };
        const source = githubSource({
          ...{ clock, store: () => h.store, confirm: githubConfirm },
          account: (params, _w, _signal, use) =>
            use({
              ...{ credentials, owner: { id: 7 } },
              ...withClient(params.repos.map((name) => [name, more[name as keyof typeof more]] as const)),
            }),
        });
        registerTriggerSource('registered:github', source);
      },
    },
  );
  const { b } = lab;
  b.worker.usual = speaks(lab, 'Look at the first file.');
  b.tx((tx) =>
    insertRow(tx, b.clock, {
      ...{ id: account, space: 'personal', kind: GITHUB_NOTICES, label: 'Notices', state: 'ok' },
      config: { ownerId: 7 },
      connection: { service: GITHUB_NOTICES, inForce: 1, since: b.clock.now(), deadlines: [] },
    }),
  );
  /** What GitHub says of a pull request from now on, and a look at it. */
  const says = async (id: number, isAsked: boolean): Promise<void> => {
    pulls.set(id, isAsked);
    await lab.pass(1000);
    await lab.tell('registered:github');
  };
  /** The next run waits for this, and then has something to show. */
  const holdNext = (): (() => void) => {
    const gate = Promise.withResolvers<undefined>();
    lab.b.worker.next.push(async (ctx) => {
      await gate.promise;
      return speaks(lab, 'Look at the first file.')(ctx);
    });
    return () => gate.resolve(undefined);
  };
  /** Each firing as pull request, request, state and reason. */
  const firings = () =>
    lab.all().map(({ key, state, reason }) => {
      const [id, , request] = key.split(':review:')[1]?.split(':') ?? [];
      return [Number(id), Number(request), state, reason];
    });
  await lab.make(watching(repos));
  return {
    lab,
    says,
    quietly: (id: number, isAsked: boolean) => void pulls.set(id, isAsked),
    holdNext,
    firings,
  };
}

test('github.review: a new version keeps the second request that runs and the one that waits', async (t) => {
  const { lab, says, holdNext, firings } = await setup(t);
  await says(5, false);
  await says(6, false);
  await says(5, true);
  await lab.pass(MINUTE);
  await says(5, false);
  const release = holdNext();
  await says(5, true);
  await lab.pass(MINUTE);
  await says(6, true);
  assert.deepEqual(firings(), [
    [5, 1, 'done', undefined],
    [5, 2, 'running', undefined],
    [6, 1, 'due', undefined],
  ]);
  await lab.make(watching(more));
  await lab.pass(MINUTE);
  release();
  await lab.pass(3 * MINUTE, MINUTE);
  assert.deepEqual(firings(), [
    [5, 1, 'done', undefined],
    [5, 2, 'done', undefined],
    [6, 1, 'done', undefined],
  ]);
  assert.equal(lab.told('text').length, 3);
  assert.deepEqual(lab.notices('automation_failed'), []);
});

test('github.review: a withdrawal seen before the new version ends what waits, and asking again starts anew', async (t) => {
  const { lab, says, holdNext, firings } = await setup(t);
  await says(5, false);
  await says(6, false);
  const release = holdNext();
  await says(5, true);
  await lab.pass(MINUTE);
  await says(6, true);
  await says(6, false);
  await lab.make(watching(more));
  release();
  await lab.pass(3 * MINUTE, MINUTE);
  assert.deepEqual(firings(), [
    [5, 1, 'done', undefined],
    [6, 1, 'gated_out', 'changed'],
  ]);
  await says(6, true);
  await lab.pass(MINUTE);
  assert.deepEqual(firings().at(-1), [6, 2, 'done', undefined]);
});

test('github.review: a request that is taken back before its run and made again starts work, with no look between', async (t) => {
  const { lab, says, quietly, holdNext, firings } = await setup(t);
  await says(5, false);
  await says(6, false);
  const release = holdNext();
  await says(6, true);
  await lab.pass(MINUTE);
  await says(5, true);
  quietly(5, false);
  release();
  await lab.pass(MINUTE);
  assert.deepEqual(firings(), [
    [6, 1, 'done', undefined],
    [5, 1, 'gated_out', 'changed'],
  ]);
  await says(5, true);
  await lab.pass(MINUTE);
  assert.deepEqual(firings().at(-1), [5, 2, 'done', undefined]);
});
