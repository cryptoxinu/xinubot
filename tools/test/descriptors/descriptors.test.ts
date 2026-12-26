import '../../../daemon/test/support/not-the-owners.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ConnectionDescriptor } from '../../../daemon/src/connections/types.ts';
import { registerConnection } from '../../../daemon/src/connections/registry.ts';
import { descriptorFaults } from '../../src/descriptors.ts';
import { runTool } from '../helpers.ts';

test('descriptors.whole: every connection that this tree brings is whole', () => {
  const run = runTool('check-descriptors.ts');
  assert.equal(run.status, 0, run.output);
  assert.match(run.output, /clean/);
});

test('descriptors.holes: a connector with a hole, and a part without its suite, are named', async () => {
  const lame = {
    ...{ id: 'lame', name: 'Lame', group: 'other', accountKind: 'mcp', route: 'built_in', signIn: 'none' },
    can: { reads: ['Read'], asks: [] },
  } as unknown as ConnectionDescriptor;
  const more = (d: ConnectionDescriptor) => [
    { module: { name: 'more', core: false, requires: [], wire: () => registerConnection(d) } },
  ];
  assert.deepEqual(await descriptorFaults(more(lame)), [
    'lame has no proof',
    'lame has no health',
    'lame has no identity',
    'lame has no removeBy',
  ]);
  assert.match((await descriptorFaults(more({ ...lame, suite: 'nobody' }))).join(), /part of nobody/);
});

test('descriptors.directory: an entry of the list of services that a start would drop is named', async () => {
  assert.deepEqual(await descriptorFaults([], []), []);
  assert.deepEqual(await descriptorFaults([], [{ id: 'lame', kind: 'oauth', command: 'node' }]), [
    'the entry lame of the directory is dropped: it has the field command, which nobody reads',
  ]);
});
