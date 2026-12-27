import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { ConnectionView } from '@xinu/proto';
import { SITE } from '../../src/connections/sites.ts';
import { faultPoints } from '../../src/engine/fault.ts';
import { openSites } from '../support/browser-lab.ts';
import { app } from '../support/connections-journey.ts';
import { until } from '../support/model-lab.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const CHILD = join(import.meta.dirname, '..', 'support', 'sites-child.ts');
const SHOP = 'https://shop.example.com';

/** Two people at one site and one at another, each signed in, with something in the folder that the browser keeps for each. */
async function lab(t: TestContext) {
  openSites(t);
  const d = await wholeDaemon(t, []);
  assert.equal(await d.host.need('browser'), 'ready', d.lines.slice(-8).join(''));
  const folder = (id: string, space = 'personal'): string => join(d.root, 'profiles', space, id);
  const made = async (label: string, person: string, address = SHOP, space = 'personal'): Promise<string> => {
    const { accounts } = await d.phone.change('POST', '/accounts', {
      ...{ service: SITE, space, definition: { address }, label },
    });
    const { id } = (accounts as unknown as ConnectionView[])[0] ?? assert.fail('nothing was made');
    const who = { service: address, principal: person, shown: person };
    d.store.tx((x) => assert.equal(d.host.port('siteConnections').signedIn(x, id, who, 1), 1));
    mkdirSync(join(folder(id, space), 'Default'), { recursive: true });
    writeFileSync(join(folder(id, space), 'Default', 'Cookies'), `the session of ${person}`);
    return id;
  };
  const [first, second] = [await made('Mine', 'alex'), await made('At work', 'sam')];
  const rowOf = (x: Pick<WholeDaemon, 'rows'>, id: string) =>
    x.rows('SELECT * FROM accounts WHERE id = ?', id).map((r) => ({ ...r }));
  const has = (id: string, space?: string): boolean =>
    existsSync(join(folder(id, space), 'Default', 'Cookies'));
  return { d, first, second, made, folder, has, rowOf };
}

test('gone.first: the first account of a site goes with its folder, and the other one hears nothing of it', async (t) => {
  const { d, first, second, folder, has, rowOf } = await lab(t);
  const before = rowOf(d, second);
  await d.phone.change('DELETE', `/accounts/${first}`);
  await until('it is gone', () => rowOf(d, first).length === 0);
  assert.deepEqual([existsSync(folder(first)), has(second)], [false, true]);
  assert.deepEqual(rowOf(d, second), before);
  assert.equal((await app(d.phone).view(second))?.words, 'working');
  await assert.rejects(d.host.port('signInBrowser').running.need(`personal/${first}`), { code: 'not_found' });
});

test('gone.killed: a removal that is killed at any step is finished by the next start', async (t) => {
  const points = ['removal_stopped', 'removal_forgotten', 'removal_bundle_gone'];
  assert.deepEqual(
    faultPoints().filter((p) => p.startsWith('removal_')),
    [...points].sort(),
  );
  for (const point of points)
    await t.test(point, async (t) => {
      const { d, first, second, folder, has, rowOf } = await lab(t);
      const before = rowOf(d, second);
      d.phone.drop();
      const killed = await d.asProcess({ XINU_FAULT: `${point}:1` }, CHILD);
      await d.phone.change('DELETE', `/accounts/${first}`).catch(() => undefined);
      assert.deepEqual(await killed.ended, { code: null, signal: 'SIGKILL' });
      const [left] = rowOf(d, first);
      assert.equal(left?.['state'], 'removing', 'nobody uses it any more');
      assert.equal(existsSync(folder(first)), point === 'removal_stopped');

      const next = await d.asProcess({}, CHILD);
      const phone = app(d.phone);
      const ids = async (): Promise<string[]> => (await phone.list()).accounts.map((a) => a.id);
      for (let i = 0; i < 400 && (await ids()).includes(first); i++)
        await new Promise((r) => setTimeout(r, 25));
      assert.deepEqual(await ids(), [second]);
      next.child.kill('SIGKILL');
      await next.ended;
      assert.deepEqual([rowOf(d, first), existsSync(folder(first)), has(second)], [[], false, true]);
      assert.deepEqual(rowOf(d, second), before);
    });
});

test('gone.space: a whole space forgets everybody in it, and no other space does', async (t) => {
  const { d, first, second, made, has, rowOf } = await lab(t);
  const club = await made('Club', 'robin', 'https://club.example.com', 'work');
  const before = rowOf(d, club);
  await d.host.port('signInBrowser').clearProfile('personal');
  assert.deepEqual([has(first), has(second), has(club, 'work')], [false, false, true]);
  const phone = app(d.phone);
  for (const id of [first, second]) {
    const { words, reason } = (await phone.view(id)) ?? {};
    assert.deepEqual([words, reason], ['needs_you', 'expired']);
  }
  assert.deepEqual(rowOf(d, club), before);
});

test('gone.restored: what the browser kept before a restore serves none of the accounts that came back', async (t) => {
  const { d, first, second, has } = await lab(t);
  // As a restore leaves it: the rows of an older time ask for a sign-in, and the installation has another name.
  d.store.tx((x) => {
    x.prepare("UPDATE accounts SET state = 'needs_sign_in' WHERE kind = 'site'").run([]);
    x.prepare("UPDATE meta SET value = 'another-installation' WHERE key = 'install_id'").run([]);
  });
  await d.stop();
  const next = await wholeDaemon(t, [], { root: d.root });
  assert.equal(await next.host.need('browser'), 'ready');
  await next.host.port('signInBrowser').begin();
  assert.deepEqual([has(first), has(second)], [false, false]);
});
