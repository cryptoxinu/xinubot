import type { GrantBody } from '@xinu/proto';
import type { OpenedStore } from '../../src/store/index.ts';
import { openOf } from '../../src/store/index.ts';

const idOf = (kind: string, n: number): string => `${kind}_${String(n).padStart(26, '0')}`;
export const ACCOUNT = {
  ...{ suite: idOf('acc', 11), mail: idOf('acc', 12), calendar: idOf('acc', 13), slack: idOf('acc', 14) },
  ...{ telegram: idOf('acc', 15), later: idOf('acc', 16), going: idOf('acc', 17) },
};
export const accountRow = (id: string, kind: string, config: object, more: Partial<Row> = {}): Row => ({
  ...{ id, space: 'personal', kind, label: `The ${kind}`, state: 'ok', paused: 0, binding: 1, generation: 4 },
  ...{ rev: 1, config: JSON.stringify(config), created_at: 0, ...more },
});
type Row = Record<string, string | number | null>;

export function insert(store: OpenedStore, table: string, rows: Row[]): void {
  store.tx((t) => {
    for (const row of rows) {
      const names = Object.keys(row);
      openOf(t)
        .db.prepare(`INSERT INTO ${table} (${names.join()}) VALUES (${names.map(() => '?').join()})`)
        .run(Object.values(row));
    }
  });
}

/** Something under way of every kind that a restore must not go on with, as the lanes that own it would leave it. */
export function seedWork(store: OpenedStore, thread: string): void {
  const now = Date.now();
  // As a sign-in leaves them: without its service and its slot a row is not known for the part of a suite.
  const part = (service: string): object => ({
    connection: { service, inForce: 1, since: 0, deadlines: [], suite: ACCOUNT.suite },
  });
  insert(store, 'accounts', [
    accountRow(ACCOUNT.suite, 'suite', {}),
    accountRow(ACCOUNT.mail, 'mail', part('mail'), { paused: 1 }),
    accountRow(ACCOUNT.calendar, 'calendar', part('calendar')),
    accountRow(ACCOUNT.slack, 'slack', {}, { paused: 1 }),
    accountRow(ACCOUNT.telegram, 'telegram', {}, { state: 'needs_sign_in' }),
    accountRow(ACCOUNT.going, 'mcp', {}, { state: 'removing' }),
  ]);
  insert(store, 'cursors', [
    { account_id: ACCOUNT.mail, stream: 'inbox', position: '77', created_at: 0 },
    // What an automation has kept for its next look is its own.
    { account_id: 'aut:primary/morning', stream: 'state', position: '{"last":7}', created_at: 0 },
  ]);
  insert(store, 'breakers', [{ provider: 'fake', state: 'open', until: now, reason: 'full', created_at: 0 }]);
  const automation = {
    ...{ bot: 'primary', file_sha: 'x', version: 2, approved_version: 2, approved_digest: 'd', enabled: 1 },
    ...{ space: 'personal', per_run_micro: 0, per_day_micro: 0 },
    ...{ priority: 'normal', provenance: 'user', unread_count: 0, failure_count: 0, budget_hits: 0 },
  };
  insert(store, 'automations', [
    { ...automation, slug: 'morning', holds: '[]', next_due_at: now - 1000, created_at: 0 },
    { ...automation, slug: 'held', holds: '[{"cause":"owner","since":1}]', next_due_at: null, created_at: 0 },
  ]);
  insert(
    store,
    'occurrences',
    ['due', 'running', 'done'].map((state, i) => ({
      ...{ id: idOf('occ', i + 1), bot: 'primary', automation: 'morning', trigger_key: state },
      ...{ due_at: now, state, created_at: 0 },
    })),
  );
  const grant = {
    ...{ tool: 'post', operation: 'send', subject: '{}', bot: 'primary', space: 'personal' },
    ...{ covers_tainted: 0, covers_disclosure: 0, state: 'in_force', uses: 0, issued_at: now },
    ...{ not_after: now + 1e9, device_id: 'x', key_id: 'x', signature: 'x', binding: 1 },
    created_at: now,
  };
  const said = (scope: GrantBody['scope']): string => {
    const body: GrantBody = {
      ...{ v: 1, kind: 'grant', grantId: idOf('grt', scope === 'standing' ? 1 : 2), tool: 'post' },
      ...{
        operation: 'send',
        subject: { kind: 'account', account: ACCOUNT.slack },
        binding: 1,
        bot: 'primary',
      },
      ...{ space: 'personal', coversTainted: false, coversDisclosure: false, scope, issuedAt: now },
      ...{ notAfter: now + 1e9, epoch: 1, deviceId: 'x', nonce: scope },
    };
    return JSON.stringify(body);
  };
  insert(store, 'grants', [
    { id: idOf('grt', 1), scope: 'standing', ...grant, body: said('standing') },
    { id: idOf('grt', 2), scope: 'task', run_id: 'run_x', ...grant, body: said('task') },
  ]);
  const [run] = store.readTx((r) => r.prepare('SELECT id FROM runs ORDER BY id LIMIT 1').all());
  insert(
    store,
    'drafts',
    ['open', 'prepared', 'handed_off', 'sent'].map((state, i) => ({
      ...{ id: idOf('drf', i + 1), card_id: 'c', thread_id: thread, run_id: String(run?.['id']), state },
      ...{ intent_id: 'i', bot: 'primary', space: 'personal', channel: 'mail', account_id: ACCOUNT.mail },
      ...{ target: '{}', text_blob: 'x', with_signature: 0, language: 'en', claims: '[]', voice: 'v' },
      ...{ voice_version: 1, voice_reason: 'r', exemplar_ids: '[]', model: 'm', model_revision: 'm' },
      ...{ lint_version: 1, lint: '[]', edited_at: 0, rev: 1, created_at: 0 },
    })),
  );
  // One approved inside its undo time and one that had gone out when the copy was made.
  const [proposed] = store.readTx((r) =>
    r.prepare("SELECT * FROM actions WHERE state = 'proposed' LIMIT 1").all(),
  );
  if (proposed === undefined) throw new Error('no action waits');
  insert(store, 'actions', [
    { ...(proposed as Row), id: idOf('act', 1), state: 'approved', undo_until: now + 1e9 },
    { ...(proposed as Row), id: idOf('act', 2), state: 'dispatched', idempotency_key: 'k' },
  ]);
}
