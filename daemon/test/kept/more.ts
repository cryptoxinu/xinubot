import assert from 'node:assert/strict';
import type { JsonObject } from '@xinu/proto';
import { PROTOCOL } from '@xinu/proto/wire';
import type { World } from './part.ts';
import { tripOf } from './parts/tasks.ts';
import { type Said, allEvents } from './said.ts';

const NEEDS_OTHER = 'needs a service or a device that is not there';
const NOT_DONE = 'no part does this yet';
/** The routes that do something and that nobody calls here, each with its reason. A new one needs a call or a reason. */
export const UNDONE: Readonly<Record<string, string>> = {
  'POST /pair/complete': 'the phone is paired before the first part begins',
  'POST /pair/successor': NEEDS_OTHER,
  'POST /devices/enrol': NEEDS_OTHER,
  'POST /devices/{id}/stop': 'only for a device that was removed, and here there is one',
  'POST /accounts/{id}/oauth/start': NEEDS_OTHER,
  'POST /accounts/{id}/oauth/finish': NEEDS_OTHER,
  'PUT /link/choice': NEEDS_OTHER,
  'PUT /link/relay': NEEDS_OTHER,
  'POST /link/more': NEEDS_OTHER,
  'POST /cards/{id}/notify': NOT_DONE,
  'POST /drafts/{id}/prepare': NOT_DONE,
  'POST /tasks/{id}/cancel': NOT_DONE,
  'POST /proposals/{id}/resolve': NOT_DONE,
  'POST /rules/{bot}/undo': NOT_DONE,
  'POST /rules/{bot}/apply': NOT_DONE,
  'POST /memory/purge': NOT_DONE,
  'POST /wiki/{space}/pages': NOT_DONE,
  'POST /wiki/{space}/sources': NOT_DONE,
  'PUT /wiki/{space}/pages/{id}/lines/{line}': NOT_DONE,
  'POST /vault/items/{id}/use': NOT_DONE,
  'POST /vault/save': NOT_DONE,
  'POST /house/act': NOT_DONE,
  'POST /house/find': NOT_DONE,
  'DELETE /house/devices/{id}': NOT_DONE,
  'POST /house/remove': NOT_DONE,
};
/** The events that do not come about here, each with its reason. */
export const UNMADE: Readonly<Record<string, string>> = {
  'automation.changed': NOT_DONE,
  'record.changed': NOT_DONE,
  'draft.changed': NOT_DONE,
  'budget.warning': NOT_DONE,
  'budget.reached': NOT_DONE,
  'system.paused': NOT_DONE,
  'system.resumed': NOT_DONE,
  'lease.changed': NEEDS_OTHER,
  'device.enrolled': NEEDS_OTHER,
  'update.state': NEEDS_OTHER,
  'link.changed': NEEDS_OTHER,
  withheld: NOT_DONE,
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
    blob: () =>
      phone.call('POST', '/blobs', new TextEncoder().encode('a list'), {
        headers: { 'content-type': 'text/plain' },
      }),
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
    secret: () =>
      phone.change('POST', `/vault/items/${only('SELECT item_id AS id FROM vault_takes')}/forget`),
    archive: () => phone.change('POST', '/bots/fundraising/archive', { archived: true }),
    remove: () => phone.change('DELETE', '/bots/life-admin', { keepKnowledge: true }),
    run: () => phone.change('POST', `/runs/${only('SELECT id FROM runs ORDER BY created_at DESC')}/cancel`),
  };
  const faults: Error[] = [];
  for (const [name, does] of Object.entries(steps))
    await does().catch((e: unknown) => faults.push(new Error(`${name} does not work`, { cause: e })));
  if (faults.length > 0) throw new AggregateError(faults);
}

/** Everything that the daemon has said while the installation was made, and while the owner does a little more. */
export async function saidWhileMade(w: World): Promise<Said[]> {
  await doesMore(w);
  return [...w.heard, ...(await allEvents(w))];
}

export const routesOf = (said: readonly Said[]): string[] => [
  ...new Set(said.flatMap((s) => ('route' in s ? [s.route] : []))),
];
export const typesOf = (said: readonly Said[]): string[] => [
  ...new Set(said.flatMap((s) => ('event' in s ? [s.event['type'] as string] : []))),
];
