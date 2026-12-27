import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DaemonModule } from '../../src/host.ts';
import { PARTS } from '../../src/parts.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

/** Another lane has the module of the plug-ins under its hands (CHANGES 1345). Without its ports it is left out. */
const THEIRS: ReadonlySet<string> = new Set(['extensions']);

test('parts.ports: a part requires ports of core parts alone, wants those of the others, and has a name for the owner', async (t) => {
  const all: DaemonModule[] = [];
  const d = await wholeDaemon(t, [], {
    swap(m) {
      all.push(m);
      return m;
    },
  });
  assert.deepEqual(d.host.without(), [], 'a whole start leaves nobody out');
  const isCore = new Map(all.map((m) => [m.name, m.core]));
  const ownerOf = (port: DaemonModule['requires'][number]): string | null => d.host.moduleOf('port', port);
  const wrong = all.flatMap((m) =>
    THEIRS.has(m.name)
      ? []
      : [
          ...m.requires.flatMap((port) =>
            isCore.get(ownerOf(port) ?? '') === true
              ? []
              : [`${m.name} requires ${port}, but ${ownerOf(port) ?? 'nobody'} may be off: name it in wants`],
          ),
          ...(m.wants ?? []).flatMap((port) =>
            isCore.get(ownerOf(port) ?? '') === false
              ? []
              : [`${m.name} wants ${port} of ${ownerOf(port) ?? 'nobody'}: name it in requires`],
          ),
        ],
  );
  assert.deepEqual(wrong, []);
  assert.deepEqual(
    all.flatMap((m) => (m.core ? [] : [m.name])).sort(),
    Object.keys(PARTS).sort(),
    'the table of the parts names each that may be off, and no other',
  );
});
