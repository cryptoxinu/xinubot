import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import type { HousePairAnswer, HouseView, JsonObject } from '@xinu/proto';
import { type SimulatedHouse, simulatedHouse } from '../../../../fakes/house/index.ts';
import { houseModule } from '../../../src/house/module.ts';
import type { NearSide } from '../../../src/house/ports.ts';
import { PLACE } from '../../../src/house/simulated-host.ts';
import { dataDir } from '../../../src/store/datadir.ts';
import { until } from '../../support/model-lab.ts';
import type { Seen, Turn } from '../../support/scripted-provider/script.ts';
import { type WholeDaemon, wholeDaemon } from '../../support/whole-daemon.ts';

export const view = async (d: WholeDaemon): Promise<HouseView> =>
  (await d.phone.call('GET', '/house')) as unknown as HouseView;
/** The same without a request, for waiting. */
export const now = (d: WholeDaemon): HouseView => d.store.readTx((r) => d.host.port('house').view(r));
/** As the app does it: while the thing is still being added, the same request asks again how it stands. */
export async function pair(
  d: WholeDaemon,
  code: string,
  clientOpId = randomUUID(),
): Promise<HousePairAnswer> {
  const body = { clientOpId, proof: { code } };
  const ask = async (): Promise<HousePairAnswer> =>
    (await d.phone.call('POST', '/house/pair', body)) as unknown as HousePairAnswer;
  let said = await ask();
  while (said.state === 'pairing') {
    await setTimeout(200);
    said = await ask();
  }
  return said;
}
export const act = async <T>(d: WholeDaemon, body: JsonObject): Promise<T> =>
  (await d.phone.change('POST', '/house/act', body)) as unknown as T;

/** The daemon as it ships, and a simulated house beside it as `house simulate` starts one. */
export async function withHouse(
  t: TestContext,
  turns: Turn[] | ((seen: Seen) => Turn) = [],
  near?: NearSide,
  o: Parameters<typeof wholeDaemon>[2] = {},
): Promise<{ d: WholeDaemon; home: SimulatedHouse; leaves: () => void; comes: () => void }> {
  const home = await simulatedHouse();
  let end = (): Promise<void> => Promise.resolve();
  // Before the data folder goes, into which the program writes last what it knows.
  t.after(async () => {
    try {
      await end();
    } finally {
      await home.close();
    }
  });
  const d = await wholeDaemon(t, turns, {
    ...o,
    swap:
      o.swap ??
      ((m, root) =>
        near !== undefined && m.name === 'house' ? houseModule({ dir: dataDir(root), near }) : m),
  });
  end = () => d.host.port('house').end();
  // A look at Rooms does not wait for the module's turn.
  await view(d);
  const place = join(d.root, 'house', PLACE);
  const comes = (): void => writeFileSync(place, JSON.stringify({ hub: home.hub.port }));
  let wrote = -Infinity;
  await until('the server is at home', () => {
    // A watch of a folder begins a little after it was asked for, and misses what was written until then.
    if (performance.now() - wrote > 500) {
      wrote = performance.now();
      comes();
    }
    return now(d).place === 'here';
  });
  return { d, home, comes, leaves: () => writeFileSync(place, '{}') };
}
