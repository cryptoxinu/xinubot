import type { ActionContent, JsonObject, SendTarget } from '@xinu/proto';
import { actionDigest, sha256Hex } from '@xinu/proto/signing';
import { XinuError } from '../errors.ts';
import { requiresProof } from '../policy/closed-app.ts';
import type { Tx } from '../store/index.ts';
import type { Engine } from './engine.ts';
import { specOf } from './registry.ts';
import { epochOf, meta, readAction, readRun } from './rows.ts';
import { destinationOf, keysFor } from './send-keys.ts';
import type { Action, DesktopCommit, Frozen, NewAction, SiteTarget } from './types.ts';

/**
 * How long what the owner was asked for stays theirs to answer: as a question does, until they answer it (R-707). It is
 * judged anew when they do. A signed row needs an end, so this is one that nobody meets.
 */
export const LONGEST_MS = 365 * 24 * 60 * 60_000;

/** The content whose digest is signed, rebuilt from the stored row. */
export function actionContent(a: Action): ActionContent {
  return contentOf(a, a);
}
function contentOf(
  a: Pick<Action, 'tool' | 'operation' | 'machine' | 'binding' | 'target'>,
  o: { bot: string; space: string; payloadBlob: string },
): ActionContent {
  return {
    ...{ v: 1, tool: a.tool, operation: a.operation, bot: o.bot, space: o.space, machine: a.machine },
    ...{ binding: a.binding, target: a.target, payloadSha256: o.payloadBlob },
  };
}

const accountOf = (target: JsonObject): string | undefined =>
  typeof target['account'] === 'string' ? target['account'] : undefined;

/** Works out the digest and the send keys, once. Nothing is written, so what loses leaves no copy (R-140). */
export async function freeze(e: Engine, given: NewAction): Promise<Frozen> {
  // A copy, so that what was judged cannot change under the digest.
  const action: NewAction = { ...structuredClone(given), payload: Uint8Array.from(given.payload) };
  const spec = specOf(action.tool, action.operation);
  const commit = action.facts.risks.includes('desktop_commit')
    ? (action.target as unknown as DesktopCommit)
    : null;
  const destination =
    spec.send === true
      ? (action.target as unknown as SendTarget | SiteTarget)
      : commit !== null && commit.recipients.length > 0
        ? await destinationOf(e.store, commit)
        : null;
  if (destination !== null && (action.intentId ?? '') === '')
    throw new XinuError('invalid_argument', 'a send says what it is for');
  if (action.expiresAt <= e.clock.now())
    throw new XinuError('approval_expired', 'the time for this has passed');
  const run = e.store.readTx((r) => readRun(r, action.runId));
  const text = commit === null ? new TextDecoder().decode(action.payload) : (commit.text ?? '');
  return {
    action,
    digest: actionDigest(contentOf(action, { ...run, payloadBlob: sha256Hex(action.payload) })),
    ...(destination === null ? {} : keysFor(e.store, destination, text)),
  };
}

/**
 * Stores a frozen action as `proposed`. Authority that is newer than what was read is never joined to it (R-128). What the
 * judgement read of the place it writes to, of who gets it and of the owner's order goes into the facts, beside the digest and
 * not in it.
 */
export function insert(e: Engine, t: Tx, f: Frozen): Action {
  const a = f.action;
  const { store, audience, order, own, ...decision } = a.decision;
  const run = readRun(t, a.runId);
  // A sheet signed directly has no order from the reader. Keep the link for duplicate checks alone.
  const asked =
    own === undefined && requiresProof(t)
      ? t
          .prepare(
            "SELECT id FROM messages WHERE role = 'owner' AND run_id IN (?, ?) ORDER BY n DESC LIMIT 1",
          )
          .get([run.id, run.rootId])
      : undefined;
  const facts = {
    ...a.facts,
    ...(store === undefined ? {} : { store }),
    ...(audience === undefined ? {} : { audience }),
    ...(order === undefined ? {} : { order }),
    ...(own === undefined ? {} : { own }),
    ...(asked === undefined ? {} : { doneFor: String(asked['id']) }),
  };
  const account = accountOf(a.target);
  const binding =
    account === undefined
      ? 0
      : t.prepare('SELECT binding FROM accounts WHERE id = ?').get([account])?.['binding'];
  if (binding !== a.binding || epochOf(t) !== a.epoch)
    throw new XinuError('superseded', 'the account or the data changed while this was prepared');
  const there = t
    .prepare(
      `SELECT id FROM actions WHERE run_id = ? AND step_id = ? AND digest = ?
         AND state NOT IN ('refused', 'expired', 'superseded', 'failed')`,
    )
    .get([a.runId, a.stepId, f.digest]);
  if (there !== undefined) return readAction(t, String(there['id']));
  const { sha256 } = e.blobs.putIn(t, a.payload, {
    ...{ mediaType: 'application/octet-stream', origin: 'agent', labels: a.labels },
  });
  e.blobs.addRef(t, sha256);
  const id = a.id ?? e.newId('act');
  const now = e.clock.now();
  // Target and payload are kept exactly: they are what the owner signs and what goes out.
  t.prepare(
    `INSERT INTO actions (id, run_id, step_id, intent_id, bot, space, tool, operation, account, binding, target,
       target_key, machine, payload_blob, text_digest, digest, labels, facts, policy_version, decision, epoch, state,
       expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'proposed', ?, ?)`,
  ).run([
    ...[id, a.runId, a.stepId, a.intentId ?? null, run.bot, run.space, a.tool, a.operation, account ?? null],
    ...[a.binding, JSON.stringify(a.target), f.targetKey ?? null, a.machine, sha256, f.textDigest ?? null],
    ...[f.digest, JSON.stringify(a.labels), JSON.stringify(facts), Number(meta(t, 'policy_version') ?? 0)],
    ...[JSON.stringify(decision), a.epoch, Math.min(a.expiresAt, now + LONGEST_MS), now],
  ]);
  const action = readAction(t, id);
  e.states.proposed(t, action);
  return action;
}

/** The stored bytes of an action, when they and the row still are what the digest says. */
export async function payloadOf(e: Engine, a: Action): Promise<Uint8Array> {
  if (actionDigest(actionContent(a)) !== a.digest)
    throw new XinuError('approval_mismatch', 'the action is not the one that was approved');
  const parts: Uint8Array[] = [];
  for await (const part of e.blobs.open(a.payloadBlob)) parts.push(part);
  return Buffer.concat(parts);
}
