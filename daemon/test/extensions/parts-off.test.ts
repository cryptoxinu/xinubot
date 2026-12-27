import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { DaemonModule, Host } from '../../src/host.ts';
import { onOneDisk } from '../support/open-folder.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import {
  type Lab,
  TWO,
  copies,
  fromFolder,
  importFolder,
  installed,
  lab,
  readImport,
  refusal,
  rights,
  settingOf,
  shown,
  skill,
  skillsOn,
  turnOn,
  waiting,
} from './support.ts';

const ID = 'garden-helper';
const isOff = (no: JsonObject, needs: string): void =>
  assert.deepEqual([no['code'], no['details']], ['unsupported', { reason: 'part_off', needs }]);

test('parts.off: what must be there for plug-ins is only what Xinu Bot never starts without', async (t) => {
  const seen = new Map<string, DaemonModule>();
  const { d } = await lab(t, [], {
    swap(m, root) {
      seen.set(m.name, m);
      return onOneDisk(m, root);
    },
  });
  const needs = seen.get('extensions')?.requires ?? [];
  assert.ok(needs.length > 0);
  for (const port of needs) {
    const by = d.host.moduleOf('port', port) ?? '';
    assert.equal(seen.get(by)?.core, true, `${port} comes from ${by}, which can be off`);
  }
});

/** What a module sees of the host when it cannot give out this port. */
const withoutPort = (h: Host, port: string): Host =>
  new Proxy(h, {
    get(target, key) {
      if (key === 'provide')
        return (...[k, v]: Parameters<Host['provide']>): void => {
          if (k !== port) target.provide(k, v);
        };
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === 'function' ? (value.bind(target) as unknown) : value;
    },
  });
/** One plug-in with one skill turned on, and a changed version of it that waits for the owner. */
async function used(x: Lab): Promise<{ digest: string; key: string; skill: string }> {
  const report = await installed(x, 'two', TWO);
  await turnOn(x.d, report, 'sowing');
  await importFolder(x, 'two', { ...TWO, 'skills/more/SKILL.md': skill('more') });
  const other = report.items.find((i) => i.kind === 'skill' && i.name === 'watering');
  assert.ok(other?.kind === 'skill');
  return { digest: report.digest, key: other.key, skill: other.digest };
}

const withoutFolders = (m: DaemonModule, part: string): DaemonModule =>
  m.name === part && part === 'core-tools' ? { ...m, wire: (h) => m.wire(withoutPort(h, 'folders')) } : m;

for (const part of ['skills', 'core-tools', 'web', 'bots'])
  test(`parts.off: without ${part} the daemon starts, answers, and says what is not available now`, async (t) => {
    const x = await lab(t);
    const { digest, key, skill } = await used(x);
    const before = { copies: copies(x.d).sort(), rows: x.d.rows('SELECT id, digest, state FROM extensions') };
    await x.d.stop();

    const d = await wholeDaemon(t, [], {
      // Others take more than the folders from the file tools when they are wired, so there only that port is missing.
      ...{ root: x.d.root, without: part === 'core-tools' ? [] : [part] },
      // Others cannot be without some of these parts yet. This is about plug-ins, so only they keep what they ask for.
      swap: (m, root) => ({
        ...withoutFolders(onOneDisk(m, root), part),
        ...(part === 'skills' || m.name === 'extensions' ? {} : { requires: [] }),
      }),
    });
    assert.equal(await d.host.need('extensions'), 'ready', d.lines.slice(-8).join(''));
    // Nothing is taken for lost because the part that knows of it is away.
    assert.deepEqual(
      (await shown(d)).map((p) => [p.id, p.state, p.digest]),
      [[ID, 'installed', digest]],
    );
    assert.deepEqual(
      { copies: copies(d).sort(), rows: d.rows('SELECT id, digest, state FROM extensions') },
      before,
    );
    assert.equal(rights(d).length, 1);

    const post = (path: string, body: JsonObject): Promise<JsonObject> =>
      refusal(d.phone.change('POST', path, body));
    const turn = (value: JsonObject): JsonObject => ({ items: [{ kind: 'thing_setting', key, value }] });
    if (part === 'skills') {
      const no = await post('/policy/pending', turn(settingOf(skill)));
      assert.equal(no['code'], 'unsupported');
      assert.equal(rights(d).length, 1);
    }
    if (part === 'core-tools') {
      const input = { source: fromFolder(x, 'two') };
      isOff(await post('/imports', { kind: 'extension', input }), 'folders');
    }
    if (part === 'web') {
      const source = { kind: 'git', url: 'https://github.com/someone/garden', version: 'v1' };
      const { report } = await readImport(d, source);
      isOff({ ...report, code: report.error } as unknown as JsonObject, 'guardedDialer');
    }
    await d.stop();

    // Once the part is back, all of it is as it was, and Remove takes it all.
    const next = await wholeDaemon(t, [], { root: x.d.root, swap: onOneDisk });
    assert.equal(await next.host.need('extensions'), 'ready');
    assert.equal(await next.host.need('skills'), 'ready');
    assert.deepEqual(await skillsOn(next), [`${ID}:sowing`]);
    assert.equal((await waiting(next)).filter((p) => p.kind === 'extension').length, 1);
    await next.phone.change('DELETE', `/extensions/${ID}`, {});
    assert.deepEqual([await shown(next), copies(next), rights(next)], [[], [], []]);
  });

test('parts.off: Remove works while the part that asks the owner is off, and its question ends with the next start', async (t) => {
  const x = await lab(t);
  await used(x);
  await x.d.stop();
  const d = await wholeDaemon(t, [], {
    ...{ root: x.d.root, without: ['bots'] },
    swap: (m, root) => ({ ...onOneDisk(m, root), ...(m.name === 'extensions' ? {} : { requires: [] }) }),
  });
  assert.equal(await d.host.need('extensions'), 'ready', d.lines.slice(-8).join(''));
  await d.phone.change('DELETE', `/extensions/${ID}`, {});
  assert.deepEqual([await shown(d), copies(d), rights(d)], [[], [], []]);
  await d.stop();
  const next = await wholeDaemon(t, [], { root: x.d.root, swap: onOneDisk });
  assert.equal(await next.host.need('extensions'), 'ready');
  assert.deepEqual(
    (await waiting(next)).filter((p) => p.kind === 'extension'),
    [],
  );
});
