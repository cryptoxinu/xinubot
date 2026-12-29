import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { CALL_MANIFEST, PRESENT } from '../../src/access/rows.ts';
import { CALLS } from '../../src/calls/open.ts';
import { finds, says } from '../kept/talk.ts';
import { HostMemory } from '../support/host-memory.ts';
import { next } from '../support/parts-lab.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { ORDER, dialled, office, signs, wish } from './support/office.ts';

const SOURCE = join(import.meta.dirname, '../../src');
const toolOf = (d: WholeDaemon) =>
  d.host
    .port('toolRegistry')
    .all()
    .find((x) => x.name === 'call');

test('call.off: a build that ships has no line, so no bot is offered a call and Permissions says nothing of one', async (t) => {
  assert.equal(CALLS.open, false);
  const d = await wholeDaemon(t, [
    finds('call', 'propose', wish(Date.now())),
    says('That is not possible yet.'),
  ]);
  assert.equal(await d.host.need('calls'), 'ready');
  await d.ask(await d.thread(), ORDER);
  assert.equal(toolOf(d), undefined);
  for (const { tools } of d.script.seen) assert.ok(!tools.includes('call'));
  assert.deepEqual(d.rows('SELECT action_id FROM calls'), []);
  assert.deepEqual(d.rows("SELECT id FROM cards WHERE kind = 'call'"), []);
  const { on, off } = d.host.port('accessManifest').sheet();
  assert.doesNotMatch([...on, ...off].join('\n'), /call to a business/i);
});

test('call.switch: each operation of the tool has its row, which stands on the sheet only with an adapter', async (t) => {
  const { d } = await office(t);
  const operations = Object.keys(toolOf(d)?.operations ?? {}).map((x) => `call.${x}`);
  const rows = CALL_MANIFEST.on.map((r) => (r.kind === 'operation' ? `${r.tool}.${r.operation}` : r.rowId));
  assert.deepEqual(operations, rows);
  const said = JSON.stringify(PRESENT);
  assert.ok(rows.every((what) => said.includes(`"${what.replace('call.', 'calls.')}"`) === CALLS.open));
});

test('call.no_adapter: only the type of a line stands in the product, and nothing there makes one', () => {
  const files = readdirSync(SOURCE, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));
  assert.ok(files.length > 500);
  const makes = files.filter((f) =>
    /\b(?:implements|satisfies) (?:PhoneLine|PhoneVoice|Phone)\b|: (?:PhoneLine|PhoneVoice) = |sendCode\s*[:(]\s*(?:async|\()/.test(
      readFileSync(join(SOURCE, f), 'utf8'),
    ),
  );
  assert.deepEqual(makes, []);
  assert.doesNotMatch(readFileSync(join(SOURCE, 'main.ts'), 'utf8'), /\bphone\s*:/);
});

test('call.off_kept: without a line a sheet of before can be closed, and its signature dials nothing', async (t) => {
  const x = await office(t);
  const { sheet, id } = await x.sheet();
  const { d: old } = x;
  await old.stop();
  const { memory, secrets, vault } = old.mac;
  const d = await wholeDaemon(t, [], {
    again: {
      ...{ root: old.root, secrets: Object.fromEntries(secrets) },
      mac: { memory: HostMemory.from(memory.kept()), vault },
    },
  });
  const { id: device, epoch, daemonPub, hostTag, sign, approve } = old.phone;
  Object.assign(d.phone, { id: device, epoch, daemonPub, hostTag, sign, approve });
  for (let i = 0; i < 1000; i += 1) d.phone.nonce();
  assert.equal(await d.host.need('calls'), 'ready');
  const signed = d.phone.own({ kind: 'call', sheet: sheet as never });
  await assert.rejects(
    d.phone.change('POST', `/calls/${sheet.actionId}/sign`, { authority: signed as never }),
  );
  await d.phone.answer(id, { kind: 'close' });
  const [call] = d.rows('SELECT state, outcome FROM calls');
  assert.deepEqual({ ...call }, { state: 'closed', outcome: 'closed' });
  dialled(x, 0);
});

test('call.without_web: with that part off the bot hears in plain words why there is no sheet', async (t) => {
  const x = await office(t, { more: { missing: 'web' } });
  assert.match(await x.orders(), /the part “Reading the web” is off, and nothing is called without it/i);
  assert.deepEqual([x.cards(), x.line.lookUps], [[], []]);
});

test('call.without_prices: with the models off a sheet of before is not signed, the owner reads why, and nothing is dialled', async (t) => {
  const x = await office(t);
  const { sheet } = await x.sheet();
  const d = await next(t, x.d, { missing: 'models', web: x.web, phone: x.line.phone });
  assert.equal(await d.host.need('calls'), 'ready');
  const signed = d.phone.change('POST', `/calls/${sheet.actionId}/sign`, signs(d, sheet));
  await assert.rejects(signed, /The part “The models” is off, and nothing is called without it/);
  assert.equal(d.rows('SELECT state FROM calls')[0]?.['state'], 'offered');
  dialled(x, 0);
});
