import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const PROGRAM = fileURLToPath(new URL('../../settings.mjs', import.meta.url));
const edges = (nodes: object[]): object => ({ edges: nodes.map((node) => ({ node })) });

/** What `railway status --json` says, as far as the program reads it. */
const project = (name: string, services: object[], environments: object[]): object => ({
  name,
  services: edges(services),
  environments: edges(environments),
});
const relay = { id: 'service-1', name: 'relay' };
const place = (deploy: object): object => ({
  serviceInstances: edges([
    { latestDeployment: { status: 'SUCCESS', meta: { serviceManifest: { deploy } } } },
  ]),
});
const run = (status: object, ...args: string[]): { status: number | null; stdout: string } =>
  spawnSync(process.execPath, [PROGRAM, ...args], { input: JSON.stringify(status), encoding: 'utf8' });

test('relay.settings: the limits are for the one service, and the check tells whether they hold', () => {
  const made = run(project('xinu-relay', [relay], [place({})]));
  assert.equal(made.status, 0);
  const { services } = JSON.parse(made.stdout) as { services: Record<string, { deploy: object }> };
  const deploy = services['service-1']?.deploy ?? {};
  assert.equal((deploy as { numReplicas?: number }).numReplicas, 1);
  assert.equal(run(project('xinu-relay', [relay], [place(deploy)]), '--check').status, 0);
  assert.equal(run(project('xinu-relay', [relay], [place({ numReplicas: 2 })]), '--check').status, 1);
});

test('relay.settings: any other project, service or a second environment is left alone', () => {
  for (const [what, status] of Object.entries({
    'another project': project('another', [relay], [place({})]),
    'a second service': project('xinu-relay', [relay, { id: 'service-2', name: 'web' }], [place({})]),
    'a second environment': project('xinu-relay', [relay], [place({}), place({})]),
    'no environment': project('xinu-relay', [relay], []),
  }))
    for (const args of [[], ['--check']]) {
      const { status: code, stdout } = run(status, ...args);
      assert.deepEqual([code, stdout], [1, ''], what);
    }
});
