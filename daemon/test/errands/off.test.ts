import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FORM_MANIFEST, PRESENT } from '../../src/access/rows.ts';
import { FORMS as SWITCH } from '../../src/errands/open.ts';
import {
  asksFor,
  fillsForm,
  formCard,
  formState,
  goesThrough,
  signsForm,
  turnsFor,
} from '../support/form-owner.ts';
import { HostMemory } from '../support/host-memory.ts';
import { until } from '../support/model-lab.ts';
import { FORMS, playedForms } from '../support/played-forms.ts';
import { purges } from '../support/strangers.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';
import { says } from '../vault/catch-lab.ts';

const [ONE, TWO] = [`${FORMS}/one`, `${FORMS}/two`];
/** More than one daemon of a test asks for. */
const NONCES = 1000;
const listed = async (d: WholeDaemon): Promise<string[]> => {
  const { errands } = (await d.phone.call('GET', '/errands')) as unknown as {
    errands: { address: string; state: string }[];
  };
  return errands.map((e) => `${e.address} ${e.state}`).sort();
};
const toolOf = (d: WholeDaemon) =>
  d.host
    .port('toolRegistry')
    .all()
    .find((x) => x.name === 'errand');
const plays = async (d: WholeDaemon) => {
  assert.equal(await d.host.need('errands'), 'ready');
  const forms = playedForms();
  Object.assign(d.host.port('browser'), forms.browser);
  return forms;
};

test('errand.off: while the switch is off no bot is offered a form, and Permissions says nothing of one', async (t) => {
  const now: { d?: WholeDaemon } = {};
  const [opens] = goesThrough(ONE);
  const turns = [
    {
      get events() {
        const seen = now.d?.script.seen.at(-1) ?? assert.fail('nobody has asked');
        return opens?.(seen).events ?? [];
      },
    },
    says('That is not possible yet.'),
  ];
  const d = await wholeDaemon(t, turns, { forms: false });
  now.d = d;
  const forms = await plays(d);
  await d.ask(await d.thread(), asksFor(ONE));
  assert.equal(toolOf(d), undefined);
  for (const { tools, head } of d.script.seen) {
    assert.ok(!tools.includes('errand'));
    assert.doesNotMatch(head.map((h) => h.body).join('\n'), /\berrand\b/);
  }
  assert.deepEqual(d.rows('SELECT id FROM errands'), []);
  assert.deepEqual(d.rows("SELECT id FROM cards WHERE kind = 'errand'"), []);
  assert.deepEqual([forms.sent, await listed(d)], [[], []]);
  // The sheet is that of the build, which follows the switch itself and not what this test gives the daemon.
  const { on, off } = d.host.port('accessManifest').sheet();
  assert.equal(/web form/i.test([...on, ...off].join('\n')), SWITCH.open);
});

test('errand.switch: the switch turns on the tool and its rows, and nothing else does', async (t) => {
  const d = await wholeDaemon(t, [], { forms: true });
  assert.equal(await d.host.need('errands'), 'ready');
  const operations = Object.keys(toolOf(d)?.operations ?? {}).map((x) => `errand.${x}`);
  const rows = [
    ...FORM_MANIFEST.on.map((r) => (r.kind === 'operation' ? `${r.tool}.${r.operation}` : r.rowId)),
    ...FORM_MANIFEST.never.map((n) => n.what),
  ];
  assert.deepEqual(operations.sort(), rows.sort(), 'each operation has its row');
  const said = JSON.stringify(PRESENT);
  assert.deepEqual(
    rows.map(
      (what) => said.includes(`"${what}"`) || said.includes(`"${what.replace('errand.', 'errands.')}"`),
    ),
    rows.map(() => SWITCH.open),
  );
});

test('errand.off_kept: forms of before are listed, closed and purged with it off, and none of them goes on', async (t) => {
  const now: { d?: WholeDaemon } = {};
  const late = (): WholeDaemon => now.d ?? assert.fail('it has not started');
  const turns = [...turnsFor(late, ONE), ...turnsFor(late, TWO).slice(0, 2)];
  const old = await wholeDaemon(t, turns, { forms: true });
  now.d = old;
  await plays(old);
  const [first, second] = [await old.thread(), await old.thread()];
  await old.ask(first, asksFor(ONE));
  const sent = await fillsForm(old, first);
  await signsForm(old, first);
  await until('it is sent', () => formState(old, sent) === 'accepted');
  await until(
    'its run is over',
    () => old.rows("SELECT id FROM runs WHERE state IN ('queued', 'running')").length === 0,
  );
  await old.ask(second, asksFor(TWO));
  const waits = await fillsForm(old, second);
  await old.stop();

  const { memory, secrets, vault } = old.mac;
  const d = await wholeDaemon(t, [], {
    forms: false,
    again: {
      ...{ root: old.root, secrets: Object.fromEntries(secrets) },
      mac: { memory: HostMemory.from(memory.kept()), vault },
    },
  });
  const { id, epoch, daemonPub, hostTag, sign, approve } = old.phone;
  Object.assign(d.phone, { id, epoch, daemonPub, hostTag, sign, approve });
  for (let i = 0; i < NONCES; i += 1) d.phone.nonce();
  const forms = await plays(d);
  assert.deepEqual(await listed(d), [`${ONE} accepted`, `${TWO} waiting_owner`]);

  // Neither a change nor a signature sets it going.
  const { id: card, body } = formCard(d, second);
  const answers = (answer: Record<string, unknown>) =>
    d.phone.change('POST', `/cards/${card}/answer`, { answer: answer as never });
  const edit = { kind: 'edit', rev: body.record?.rev ?? 1, values: [], submit: true };
  await assert.rejects(answers(edit), /conflict/);
  await signsForm(d, second);
  assert.equal(formState(d, waits), 'waiting_owner');
  await answers({ kind: 'close' });
  assert.equal(formState(d, waits), 'closed');
  assert.deepEqual([forms.sent, d.script.seen], [[], []]);

  await purges(d.phone, sent, waits);
  await d.host.port('purger').idle();
  const rows = ['errands', 'errand_lines', 'errand_releases', 'cards', 'grants'].flatMap((table) =>
    d.rows(`SELECT * FROM ${table}`),
  );
  assert.doesNotMatch(JSON.stringify(rows), /Robin Lark|I like birds|AB-20417/);
});
