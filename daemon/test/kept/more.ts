import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { JsonObject, NewBotAnswer } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import {
  validateComputerChanged,
  validateComputerInfo,
  validateFindStateAnswer,
  validateModelLeavesAnswer,
  validateNoticeCard,
  validateReadyDone,
  validateSecondOpinionAsked,
} from '@xinu/proto/validators';
import { PROTOCOL } from '@xinu/proto/wire';
import { Finds } from '../../src/finders/book.ts';
import { BILL } from '../finders/support/lab.ts';
import { switchOff, withSteps } from '../health-days/support/lab.ts';
import { QUESTION } from '../second-opinion/lab.ts';
import { automationApp } from '../support/automation-app.ts';
import { automation } from '../support/automations.ts';
import { mandateApp } from '../support/mandate-app.ts';
import { until } from '../support/model-lab.ts';
import { planDaemon, planSignIn } from '../support/plan-daemon.ts';
import { SCREEN } from '../support/scripted-source.ts';
import { cards } from '../support/two-models.ts';
import type { World } from './part.ts';
import { eyes } from './parts/pictures.ts';
import { tripOf } from './parts/tasks.ts';
import { CABIN, putsBack } from './parts/vault.ts';
import { RENAMES } from './parts/views.ts';
import { NO_LOCK, NO_MESSAGES, type Said, allEvents, listens } from './said.ts';
import { TOLD } from './talk.ts';

const NEEDS_OTHER = 'needs a service or a device that is not there';
const NEEDS_PAGE = 'needs a page with a field for a password, in a browser';
const HOSTED = 'only where the computer is that of another person';
const NOT_DONE = 'no part does this yet';
/** The routes that do something and that nobody calls here, each with its reason. A new one needs a call or a reason. */
export const UNDONE: Readonly<Record<string, string>> = {
  'POST /pair/complete': 'the phone is paired before the first part begins',
  'POST /pair/successor': NEEDS_OTHER,
  'POST /devices/enrol': NEEDS_OTHER,
  'POST /recovery/proof': HOSTED,
  'POST /installation/notice': HOSTED,
  'POST /installation/ready': HOSTED,
  'POST /installation/retire': HOSTED,
  'POST /backup/relay/carried': HOSTED,
  'POST /restore/staging': HOSTED,
  'PUT /restore/staging/{name}': HOSTED,
  'POST /restore/staging/place': HOSTED,
  'POST /restore/staging/close': HOSTED,
  'POST /devices/{id}/stop': 'only for a device that was removed, and here there is one',
  'POST /models/sign-ins/{id}': NEEDS_OTHER,
  'POST /bots/{slug}/shipped/{version}/undo': 'only after an update that has brought something to a bot',
  'POST /try': 'a second daemon on a copy, which goes with every update and so is never in what is kept',
  'POST /accounts/{id}/stage': NEEDS_PAGE,
  'POST /secrets/stage/{stageId}/{field}': NEEDS_PAGE,
  'POST /accounts/{id}/fill': NEEDS_PAGE,
  ...{ 'POST /lock/unlock': NO_LOCK, 'POST /lock/pin': NO_LOCK, 'POST /lock/requests/{id}': NO_LOCK },
  ...{ 'POST /text-orders/{id}/sign': NO_MESSAGES, 'POST /text-orders/{id}/revoke': NO_MESSAGES },
  'POST /accounts/{id}/x-looked': 'only for an account at X, and here there is none',
  'PUT /link/choice': NEEDS_OTHER,
  'PUT /link/relay': NEEDS_OTHER,
  'POST /link/more': NEEDS_OTHER,
  'PUT /owner-place': NEEDS_OTHER,
  'DELETE /owner-place': NEEDS_OTHER,
  'POST /cards/{id}/notify': NOT_DONE,
  'POST /host/readiness/{id}/leave': 'only for a row that is wrong, and here none was read',
  'POST /host/restart/prepare': 'it stops everything until the Mac was restarted',
  'POST /views/{id}/simpler': 'only for a view that holds more than its card shows, and here there is none',
  'POST /tasks/{id}/cancel': NOT_DONE,
  'POST /rules/{bot}/undo': NOT_DONE,
  'POST /rules/{bot}/apply': NOT_DONE,
  'POST /entities/{id}/voice': NOT_DONE,
  'POST /vault/items/{id}/use': NOT_DONE,
  'POST /vault/items/{id}/edge': 'only for a password whose end is in doubt, and here each is sure',
  'POST /vault/save': NOT_DONE,
  'POST /vault/ask': 'only a device that approves, once the vault has a key of the owner',
  'POST /house/act': NOT_DONE,
  'POST /house/act/signed': NOT_DONE,
  'POST /house/find': NOT_DONE,
  'POST /house/look': NOT_DONE,
  'DELETE /house/devices/{id}': NOT_DONE,
  'POST /house/remove': NOT_DONE,
};
/** The events that do not come about here, each with its reason. */
export const UNMADE: Readonly<Record<string, string>> = {
  'budget.warning': NOT_DONE,
  'budget.reached': NOT_DONE,
  'system.paused': NOT_DONE,
  'system.resumed': NOT_DONE,
  'lease.changed': NEEDS_OTHER,
  'device.enrolled': NEEDS_OTHER,
  'update.state': NEEDS_OTHER,
  'link.changed': NEEDS_OTHER,
  'installation.changed': HOSTED,
  'host.restarting': 'only before a restart of the Mac',
  'host.low_power': 'only on an empty battery',
  'host.returned': 'only after a restart of the Mac',
  'vault.openers': 'only once a device of the owner has set up the vault, which is switched off',
};

/** What an owner does and no part needs. It takes things away, so it is done once the installation is packed. */
async function doesMore(w: World): Promise<void> {
  const { d } = w;
  const { phone } = d;
  const greeting = { nonce: phone.nonce(), protocol: { ...PROTOCOL } };
  const { status, body } = await phone.raw('POST', '/hello', greeting, { unsigned: true });
  assert.equal(status, 200);
  w.heard.push({ route: 'POST /hello', body });
  const only = (sql: string): string => {
    const [row] = d.rows(sql);
    assert.ok(row !== undefined, sql);
    return String(row['id']);
  };
  const trip = await tripOf(w);
  const soul = 'bots/travel/SOUL.md';
  const steps: Record<string, () => Promise<unknown>> = {
    ledger: () => phone.call('POST', '/sync/ledger', { entries: [] }),
    today: () => phone.call('POST', '/today/device', {}),
    async noticing() {
      // No mailbox is connected here. Offer one bill after packing, then answer it as the phone does.
      const finds = new Finds(d.host);
      const now = d.host.clock.now();
      const day = 24 * 60 * 60_000;
      const bill = { ...BILL, showsAt: now, clock: now + 10 * day, endsAt: now + 24 * day };
      assert.equal(
        d.store.tx((t) => finds.offer(t, bill)),
        'made',
      );
      const id = only("SELECT id FROM finds WHERE kind = 'bill'");
      const answer: unknown = await phone.change('POST', `/finds/${id}/state`, { state: 'dismissed' });
      assert.ok(validateFindStateAnswer(answer));
      assert.deepEqual([answer.find.id, answer.find.state], [id, 'dismissed']);
      assert.deepEqual(await phone.change('POST', '/finds/noticing', { on: false }), { on: false });
    },
    async computer() {
      const path = `/computers/${SCREEN}`;
      const asleep = await phone.change('POST', `${path}/stop`);
      assert.ok(validateComputerInfo(asleep), JSON.stringify(asleep));
      assert.deepEqual([asleep.id, asleep.state], [SCREEN, 'asleep']);
      const awake = await phone.change('POST', `${path}/start`);
      assert.ok(validateComputerInfo(awake), JSON.stringify(awake));
      assert.deepEqual([awake.id, awake.state], [SCREEN, 'awake']);
    },
    async imports() {
      // A stop that arrives after the last file still answers for that import.
      const importId = only("SELECT id FROM imports WHERE kind = 'folder' AND state = 'ready'");
      assert.deepEqual(await phone.change('POST', `/imports/${importId}/stop`), { importId });
    },
    blob: () =>
      phone.call('POST', '/blobs', new TextEncoder().encode('a list'), {
        headers: { 'content-type': 'text/plain' },
      }),
    async parts() {
      const [part, whole] = ['one ', 'one one '].map((text) => new TextEncoder().encode(text));
      assert.ok(part !== undefined && whole !== undefined);
      await phone.call('POST', '/blobs/parts', part);
      const parts = [sha256Hex(part), sha256Hex(part)];
      const file = { sha256: sha256Hex(whole), size: whole.length, mediaType: 'text/plain' };
      await phone.call('POST', '/blobs/join', { ...file, parts });
    },
    async files() {
      const { commit = '' } = await phone.call('GET', `/home/file?path=${encodeURIComponent(soul)}`);
      const edit = { path: soul, text: 'By night train.\n', baseCommit: commit };
      const { changeId = '' } = await phone.change('POST', '/home/file', edit);
      await phone.change('POST', '/home/revert', { commit: changeId });
    },
    async audience() {
      const fact = { space: 'personal', bot: 'travel', text: 'The tent is in the attic.', to: 'bot' };
      const { id } = await phone.change('POST', '/memory/facts', fact);
      await phone.change('POST', '/memory/audience', { refs: [id as string], to: 'all' });
    },
    async task() {
      const { lines } = (await phone.call('GET', trip)) as { lines: { id: string; part: string }[] };
      const step = lines.find((l) => l.part === 'step')?.id ?? '';
      const { version: before } = await phone.call('GET', trip);
      await phone.change('DELETE', `${trip}/lines/${encodeURIComponent(step)}`);
      await phone.change('POST', `${trip}/bring-back`, { version: before as string });
      const { version: gone } = await phone.change('DELETE', trip);
      await phone.change('POST', `${trip}/undo`, { version: gone as string });
    },
    async bot() {
      const { bytes, blob } = eyes.picture();
      await phone.call('POST', '/blobs', new Uint8Array(bytes), { headers: { 'content-type': 'image/png' } });
      const { sha256 } = await phone.change('POST', '/bot-pictures', { blob });
      assert.ok(typeof sha256 === 'string');
      const preview = await phone.raw('GET', `/blobs/${sha256}`);
      assert.equal(preview.headers['content-type'], 'image/jpeg');
      assert.equal(sha256Hex(preview.bytes), sha256);
      const wish = {
        ...{ name: 'Pantry', job: 'Plan dinners for the week.', spaces: ['personal'] },
        look: { shape: 'bloom', colour: 'honey', picture: sha256 },
      };
      const { proposal } = (await phone.change('POST', '/bots', wish)) as unknown as NewBotAnswer;
      assert.ok(proposal.diff.includes(sha256));
      const signed = { proposalId: proposal.id, diffDigest: sha256Hex(proposal.diff), confirmReplace: false };
      const authority = phone.own({ kind: 'proposal', ...signed }) as unknown as JsonObject;
      await phone.change('POST', `/proposals/${proposal.id}/resolve`, { decision: 'accept', authority });
      const { link } = (await phone.call('GET', `/bots/${proposal.target.slice('bots/'.length)}/share`)) as {
        link?: string;
      };
      assert.ok(typeof link === 'string');
      await phone.change('POST', '/shared-bots/preview', { text: link });
      const copy = { text: link, name: 'Larder', spaces: ['personal'] };
      const added = (await phone.change('POST', '/shared-bots', copy)) as unknown as NewBotAnswer;
      await phone.change('POST', `/proposals/${added.proposal.id}/resolve`, { decision: 'reject' });
    },
    async talk() {
      const thread = await w.thread();
      await phone.change('PUT', `/threads/${thread}/model`, { choice: null });
      await phone.change('PUT', `/threads/${thread}/place`, { pinned: true });
      await w.ask(thread, TOLD);
      const isKept = "SELECT 1 FROM events WHERE type = 'memory.kept'";
      await until('the memory', () => d.rows(isKept).length > 0);
    },
    // One company is set up here, so the line says why nobody else is asked, and no request is on its way.
    async opinion() {
      const thread = await w.thread();
      await w.ask(thread, QUESTION);
      const [answer] = d.rows("SELECT id FROM messages WHERE thread_id = ? AND role = 'bot'", thread);
      const asked = await phone.change('POST', `/messages/${String(answer?.['id'])}/second-opinion`);
      assert.ok(validateSecondOpinionAsked(asked), JSON.stringify(asked));
      const line = cards(d, 'notice', thread).find((c) => c.id === asked.cardId)?.body;
      assert.ok(validateNoticeCard(line), JSON.stringify(line));
      assert.deepEqual([line.code, line.actions], ['second_opinion_over', ['ack']]);
      assert.match(line.text, /^Only models of .+ can be used here, so there is nobody else to ask\.$/);
    },
    async view() {
      await phone.change('POST', `/cards/${only('SELECT card_id AS id FROM views')}/seen`);
      await w.ask(only('SELECT thread_id AS id FROM views'), RENAMES);
      const view = `/views/${only('SELECT id FROM views')}`;
      await phone.change('POST', `${view}/bring-back`, { rev: 1 });
      await phone.change('DELETE', view);
      await phone.change('POST', `${view}/restore`);
    },
    // The vault has it already, so it stays there for the place that said it first.
    async again() {
      const thread = await w.thread();
      await w.ask(thread, CABIN);
      await putsBack(w, thread);
    },
    async sheets() {
      const app = mandateApp(d, phone);
      const { mandates } = await app.all();
      const errand = mandates.find((m) => !m.everyday) ?? assert.fail('there is no sheet for one errand');
      await app.stop(await app.shrink(errand, { modelDayMicro: 500_000 }));
    },
    async reminder() {
      const app = automationApp(phone);
      const { slug } = await app.remind({ text: 'Water the fern', at: '30m' });
      await app.reminder(slug, { state: 'remove' });
      await phone.change('POST', '/reminders/dayparts', { part: 'morning', time: '07:30' });
    },
    async ready() {
      const about = 'the ferry timetable';
      const trial = { bot: 'primary', space: 'personal', act: 'try', at: '07:30', about };
      const preview: unknown = await phone.change('POST', '/automations/ready/morning-brief', trial);
      assert.ok(validateReadyDone(preview));
      assert.ok(preview.message?.includes(about));
    },
    async hook() {
      await d.host.need('triggers');
      const app = automationApp(phone);
      const trigger = { kind: 'webhook' as const, hook: 'parcel' };
      const { ref } = await app.put(
        automation({ slug: 'parcel', prompt: 'Tell me of the parcel.', trigger }),
      );
      await app.enable(ref);
      await phone.change('POST', '/automations/primary/parcel/hooks/parcel/key');
    },
    async numbers() {
      await withSteps(d);
      await switchOff(d);
    },
    async models() {
      const profile = only("SELECT id FROM accounts WHERE kind = 'provider'");
      await phone.change('POST', '/models/allow', { profile, spaces: ['personal'], every: true });
      await phone.change('POST', '/models/doors/openai-key');
    },
    secret: () =>
      phone.change('POST', `/vault/items/${only('SELECT item_id AS id FROM vault_takes')}/forget`),
    // Typed into the vault by the owner, who then keeps it from every bot. That is narrower, so nobody signs it.
    async typed() {
      const fields = [{ name: 'text', value: 'Quillmast#7431' }];
      const { chip } = await phone.change('POST', '/secrets/vault', {
        item: { kind: 'note', title: 'Boathouse', space: 'personal', fields },
      });
      await phone.change('POST', `/vault/items/${(chip as { item: string }).item}/choice`, {
        choice: 'never',
      });
    },
    archive: () => phone.change('POST', '/bots/fundraising/archive', { archived: true }),
    remove: () => phone.change('DELETE', '/bots/life-admin', { keepKnowledge: true }),
    run: () => phone.change('POST', `/runs/${only('SELECT id FROM runs ORDER BY created_at DESC')}/cancel`),
  };
  const faults: Error[] = [];
  for (const [name, does] of Object.entries(steps))
    await does().catch((e: unknown) => faults.push(new Error(`${name} does not work`, { cause: e })));
  if (faults.length > 0) throw new AggregateError(faults);
}

/** A separate sign-in for the two answers that need a plan. The kept installation uses its key throughout. */
export async function saidWithPlan(t: TestContext): Promise<Said[]> {
  const d = await planDaemon(t, [], { force: false });
  try {
    assert.equal(await d.host.need('scheduler'), 'ready');
    const heard = listens(d.phone);
    const account = planSignIn(d);
    const work = { kind: 'all' };
    const authority = d.phone.own({ kind: 'plan_leave', account, work, turnsPerDay: 20 });
    const granted: unknown = await d.phone.change('PUT', '/models/leaves', {
      authority: authority as unknown as JsonObject,
    });
    assert.ok(validateModelLeavesAnswer(granted));
    assert.deepEqual(granted.plans[0]?.leaves, [{ work, turnsPerDay: 20, usedToday: 0 }]);
    const takenBack: unknown = await d.phone.change('POST', '/models/leaves/less', {
      account,
      work,
      turnsPerDay: 0,
    });
    assert.ok(validateModelLeavesAnswer(takenBack));
    assert.deepEqual(takenBack.plans[0]?.leaves, []);
    return heard;
  } finally {
    await d.stop();
  }
}

/** Everything that the daemon has said while the installation was made, and while the owner does a little more. */
export async function saidWhileMade(w: World): Promise<Said[]> {
  await doesMore(w);
  const events = await allEvents(w);
  const states = events.flatMap((s) => {
    if (!('event' in s) || s.event['type'] !== 'computer.changed') return [];
    const payload = s.event['payload'];
    assert.ok(validateComputerChanged(payload), JSON.stringify(payload));
    return payload.id === SCREEN ? [payload.state] : [];
  });
  assert.deepEqual(states, ['asleep', 'awake']);
  return [...w.heard, ...events];
}

export const routesOf = (said: readonly Said[]): string[] => [
  ...new Set(said.flatMap((s) => ('route' in s ? [s.route] : []))),
];
export const typesOf = (said: readonly Said[]): string[] => [
  ...new Set(said.flatMap((s) => ('event' in s ? [s.event['type'] as string] : []))),
];
