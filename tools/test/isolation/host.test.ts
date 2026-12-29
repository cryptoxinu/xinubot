import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { ROOT } from '../../src/lib.ts';

const [GUEST, BESIDE] = ['xinuhosted3', 'isolationa'];
const PARTS = ['places', 'lock', 'fill', 'unfill', 'load', 'registry', 'listen', 'cold', 'traces', 'end'];

/** A host with one hosted installation and one beside it, both in folders of this test. Only a dry run is ever made. */
function host(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'xinu-host-part-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [registry, volumes] = [join(root, 'host/registry'), join(root, 'homes')];
  mkdirSync(registry, { recursive: true });
  const record = (account: string): void =>
    writeFileSync(join(registry, '3.json'), JSON.stringify({ v: 1, generation: 3, account }));
  record(GUEST);
  const own = userInfo().username;
  for (const account of [GUEST, BESIDE, own]) mkdirSync(join(volumes, account, 'data'), { recursive: true });
  const marks = (): string[] =>
    readdirSync(volumes, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('isolation-test'));
  const run = (words: string[], typed = '') => {
    const { status, stdout, stderr } = spawnSync(
      'bash',
      [join(ROOT, 'security/isolation/host.sh'), ...words],
      {
        ...{ encoding: 'utf8', input: typed },
        env: { ...process.env, XINU_HOST_ROOT: join(root, 'host'), XINU_HOST_VOLUMES: volumes },
      },
    );
    return { status, said: stdout + stderr };
  };
  return { own, marks, record, run };
}
const on = (part: string, hosted = '3', beside = BESIDE): string[] => [
  ...[part, '--hosted', hosted, '--beside', beside],
];

test('isolation.host: it says of itself that it was not run, and names each case that waits for it', (t) => {
  const { said, status } = host(t).run(['steps']);
  assert.equal(status, 0);
  assert.match(said, /^NOT RUN\./);
  for (const id of ['160', '163', '164', '168', '169', '176', '178'])
    assert.ok(said.includes(`ST-${id}`), id);
});

test('isolation.host: it works only on two test installations that somebody has named, and never on the own one', (t) => {
  const h = host(t);
  const refused = (words: string[], why: RegExp, typed = ''): void => {
    const { said, status } = h.run(words, typed);
    assert.equal(status, 1, words.join(' '));
    assert.match(said, why);
    assert.deepEqual(h.marks(), []);
  };
  for (const part of PARTS) refused(on(part), /begin has not marked both/);
  refused(on('begin', '3', h.own), /your own account/, `${GUEST}\n${h.own}\n`);
  refused(on('begin', '3', 'root'), /your own account/);
  refused(on('begin', '3', GUEST), /the two are one/);
  refused(on('begin', '4'), /there is no installation 4/);
  refused(on('begin', '../3'), /say --hosted/);
  refused(on('begin', '3', 'nobodyhere'), /no volume of its own/);
  refused(on('begin'), /Nothing was changed/, `${GUEST}\nyes\n`);
  refused(on('begin'), /Nothing was changed/);
  refused(on('wipe'), /unknown part/);
  h.record('somebody');
  refused(on('begin'), /another account than add gives/);
});

test('isolation.host: once both are named each part is ready, and a dry run changes nothing', (t) => {
  const h = host(t);
  const typed = `${GUEST}\n${BESIDE}\n`;
  assert.match(h.run([...on('begin'), '--dry-run'], typed).said, /would mark both/);
  assert.deepEqual(h.marks(), []);
  assert.equal(h.run(on('begin'), typed).status, 0);
  assert.deepEqual(h.marks().toSorted(), [`${BESIDE}/data/isolation-test`, `${GUEST}/data/isolation-test`]);
  for (const part of PARTS)
    assert.match(h.run([...on(part), '--dry-run']).said, new RegExp(`^would run ${part} `));
  assert.equal(h.marks().length, 2);
});
