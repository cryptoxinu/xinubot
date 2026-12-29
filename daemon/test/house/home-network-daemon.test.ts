import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { HouseActAnswer, HouseNetwork, JsonObject } from '@xinu/proto';
import { simulatedHouse } from '../../../fakes/house/index.ts';
import type { DaemonModule } from '../../src/host.ts';
import { approvalsOf } from '../../src/house/approvals.ts';
import { houseModule } from '../../src/house/module.ts';
import { PLACE, simulatedHost } from '../../src/house/simulated-host.ts';
import { dataDir } from '../../src/store/datadir.ts';
import { until } from '../support/model-lab.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import { act, now, pair, view } from './support/with-daemon.ts';

/**
 * The daemon as it ships, on a host of which nobody says by itself that it is at home, as Xinu Host is. Each simulated
 * house is a network of its own.
 */
async function newInstallation(t: TestContext) {
  const [home, cafe] = [await simulatedHouse(), await simulatedHouse()];
  let end = (): Promise<void> => Promise.resolve();
  t.after(async () => {
    try {
      await end();
    } finally {
      await Promise.all([home.close(), cafe.close()]);
    }
  });
  const ofHost = { starts: 0 };
  const onHost = (root: string, m: DaemonModule): DaemonModule => {
    let own = m;
    let close = (): void => undefined;
    return {
      ...m,
      wire(h) {
        const host = simulatedHost({
          ...{ dir: join(root, 'house'), clock: h.clock, log: () => h.log },
          approvals: () => h.store.readTx(approvalsOf),
        });
        close = host.close;
        const counted: typeof host = {
          ...host,
          start: (mark) => {
            ofHost.starts += 1;
            return host.start(mark);
          },
        };
        own = houseModule({ dir: dataDir(root), host: counted });
        own.wire(h);
      },
      work: (h, attempt) => own.work?.(h, attempt) ?? Promise.resolve(),
      async stop(ms) {
        close();
        await own.stop?.(ms);
      },
    };
  };
  const d = await wholeDaemon(t, [], { swap: (m, root) => (m.name === 'house' ? onHost(root, m) : m) });
  end = () => d.host.port('house').end();
  await view(d);
  const markOf = (at: typeof home): string => `simulated-${at.hub.port}`;
  /** Until the server is there. A watch of a folder begins a little after it was asked for. */
  const goes = async (at: typeof home): Promise<void> => {
    let wrote = -Infinity;
    await until('the server is on that network', () => {
      if (performance.now() - wrote > 500) {
        wrote = performance.now();
        writeFileSync(join(d.root, 'house', PLACE), JSON.stringify({ hub: at.hub.port }));
      }
      return d.host.port('house').keeper.mark === markOf(at);
    });
  };
  const says = (at: HouseNetwork | undefined, more: JsonObject = {}): Promise<unknown> =>
    d.phone.change('POST', '/house/network', {
      authority: d.phone.own({
        ...{ kind: 'house_network', mark: at?.mark ?? '', at: at?.since ?? 0, ...more },
      }) as unknown as JsonObject,
    });
  return { d, home, cafe, goes, says, markOf, ofHost };
}

test('daemon.house_network: a new installation is told where its home is, finds a lamp there and switches it, and on another network it asks and does nothing by itself', async (t) => {
  const { d, home, cafe, goes, says, markOf, ofHost } = await newInstallation(t);
  const lamp = await home.lamp('Desk lamp');
  const theirs = await cafe.lamp('Lamp of somebody else');
  await goes(home);

  // Nobody has said that this is their home: nothing is looked for, and nothing can be made to.
  const first = (await view(d)).network;
  assert.deepEqual([(await view(d)).place, first?.asks, first?.mark], ['unknown', 'first', markOf(home)]);
  await assert.rejects(d.phone.change('POST', '/house/find', {}), { code: 'house_not_home' });
  await assert.rejects(d.phone.change('POST', '/house/network', {}), { code: 'needs_approval' });
  await assert.rejects(
    d.phone.change('POST', '/house/network', {
      authority: d.phone.own({ kind: 'house_remove' }) as unknown as JsonObject,
    }),
    { code: 'approval_mismatch' },
  );
  await assert.rejects(says({ ...(first as HouseNetwork), mark: markOf(cafe) }), { code: 'conflict' });
  assert.deepEqual([ofHost.starts, now(d).candidates], [0, []]);

  await says(first);
  assert.deepEqual([(await view(d)).place, (await view(d)).network], ['here', undefined]);
  await d.phone.change('POST', '/house/find', {});
  await until('the lamp is heard', () => now(d).candidates.length > 0);
  assert.equal((await pair(d, lamp.code)).state, 'added');
  const [part] = (await view(d)).parts;
  const tap = (value: 'on' | 'off') =>
    act<HouseActAnswer>(d, { part: part?.id ?? '', ability: 'power', value, tTap: Date.now() });
  assert.equal((await tap('on')).outcomes[0]?.result, 'confirmed');
  assert.equal(lamp.is('onOff')['onOff'], true);

  // The Mac is taken along.
  await goes(cafe);
  const { starts } = ofHost;
  await until('it is said', () => now(d).place === 'away');
  const other = (await view(d)).network;
  assert.deepEqual([other?.asks, other?.mark], ['changed', markOf(cafe)]);
  assert.equal((await tap('off')).code, 'house_not_home');
  await assert.rejects(d.phone.change('POST', '/house/find', {}), { code: 'house_not_home' });
  await d.waited(1_500);
  assert.deepEqual([ofHost.starts, now(d).candidates, theirs.controllers], [starts, [], 0]);
  assert.equal(lamp.is('onOff')['onOff'], true);
  await d.phone.change('POST', '/house/network/no', { mark: other?.mark ?? '' });
  assert.equal((await view(d)).network?.asks, 'no');

  // At home again nobody is asked, and all of it goes on without a tap.
  await goes(home);
  await until('the lamp answers', () => now(d).parts[0]?.reach === 'ok');
  assert.equal((await view(d)).network, undefined);
  assert.equal((await tap('off')).outcomes[0]?.result, 'confirmed');
  assert.equal(lamp.is('onOff')['onOff'], false);
  const mark = (await view(d)).homeMark;
  assert.equal(mark, first?.mark);
  await d.phone.change('POST', '/house/network/no', { mark: mark ?? '', forget: true });
  assert.equal((await view(d)).network?.asks, 'no');
  // And of the other place nobody asks again.
  await goes(cafe);
  assert.equal((await view(d)).network?.asks, 'no');
});
