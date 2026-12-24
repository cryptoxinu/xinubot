import type { Json, PolicyClosed, PolicyRule, RefusedForGood } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { Row, Tx } from '../store/index.ts';
import { heardFrom } from './host-view.ts';
import { isTold } from './closed.ts';
import type { KeptSignature } from './signed-items.ts';

/** One thing that Xinu Host has to hear of. */
export interface Untold {
  /** The row that says it, by its table. */
  id: string;
  /** `seen`: with the owner's signature. `closed`: without one, as it only takes away. */
  say: { seen: PolicyRule } | { closed: PolicyClosed };
}

/**
 * What the rows say and Xinu Host has not taken, in the order in which it happened: a rule that was signed, one that was
 * taken away, a folder that was closed, a refusal for good and the end of one.
 */
export const untold = (r: Reader): Untold[] => [...rules(r), ...folders(r), ...denials(r)];

const text = (row: Row, name: string): string => String(row[name]);
/** A row that nobody can read was never signed so. It holds up nothing else. */
function reading<T>(read: () => T | null): T[] {
  try {
    const value = read();
    return value === null ? [] : [value];
  } catch {
    return [];
  }
}

function rules(r: Reader): Untold[] {
  const rows = r
    .prepare(
      `SELECT id, kind, key, value, signature FROM policy_items WHERE signature IS NOT NULL OR state = 'pending'
       ORDER BY created_at, rowid`,
    )
    .all();
  return rows.flatMap((x): Untold[] => {
    const [id, kind, key] = [
      text(x, 'id'),
      text(x, 'kind') as Exclude<PolicyRule['kind'], 'denial'>,
      text(x, 'key'),
    ];
    if (x['signature'] === null) return [{ id, say: { closed: { kind, key } } }];
    return reading(() => {
      if (isTold(r, kind, key, x['signature'])) return null;
      const signed = signedIn(text(x, 'signature'));
      const value = JSON.parse(text(x, 'value')) as Json;
      return signed === null ? null : { id, say: { seen: { kind, key, value, ...signed } } };
    });
  });
}

function signedIn(kept: string): Pick<PolicyRule, 'signed' | 'diff' | 'action'> | null {
  const { body, keyId, signature, diff, action } = (JSON.parse(kept) ?? {}) as Partial<KeptSignature>;
  if (typeof body !== 'string' || typeof keyId !== 'string' || typeof signature !== 'string') return null;
  return {
    signed: { body, keyId, signature },
    ...(typeof diff === 'string' ? { diff } : {}),
    ...(action === undefined ? {} : { action }),
  };
}

const NOT_TOLD = 'NOT IN (SELECT key FROM host_closed WHERE taken = 1 AND kind =';
const folders = (r: Reader): Untold[] =>
  r
    .prepare(`SELECT id FROM folders WHERE revoked_at IS NOT NULL AND id ${NOT_TOLD} 'folder') ORDER BY id`)
    .all()
    .map((x) => ({ id: text(x, 'id'), say: { closed: { kind: 'folder', key: text(x, 'id') } } }));

const NEVER = 'never';
function denials(r: Reader): Untold[] {
  const rows = r
    .prepare(
      `SELECT id, tool, operation, subject, bot, reason, id ${NOT_TOLD} 'denial') AS is_new FROM denials
       WHERE is_new OR reason <> '${NEVER}' ORDER BY created_at, rowid`,
    )
    .all();
  return rows.flatMap((x): Untold[] => {
    const id = text(x, 'id');
    const { bot } = x;
    const value: RefusedForGood = {
      ...{ tool: text(x, 'tool'), operation: text(x, 'operation'), subject: text(x, 'subject') },
      ...(bot === null ? {} : { bot: String(bot) }),
    };
    const lifted = reading(() => signedIn(text(x, 'reason')));
    return [
      ...(x['is_new'] === 1 ? [{ id, say: { closed: { kind: 'denial' as const, key: id, value } } }] : []),
      ...lifted.map((signed) => ({
        id: `${LIFT}${id}`,
        say: { seen: { kind: 'denial' as const, key: id, value: null, ...signed } },
      })),
    ];
  });
}
/** What stands before the id of a refusal that the owner has taken back. */
const LIFT = 'lift:';

/** In the transaction in which the owner signs it: a "Never" goes, but not before Xinu Host has let it go too. */
export function liftDenial(t: Tx, id: string, signed: KeptSignature): void {
  if (heardFrom(t) === 'nobody') t.prepare('DELETE FROM denials WHERE id = ?').run([id]);
  else {
    t.prepare('UPDATE denials SET reason = ? WHERE id = ?').run([JSON.stringify(signed), id]);
    t.prepare("DELETE FROM host_closed WHERE kind = 'denial' AND key = ?").run([id]);
  }
}

/** Takes the word away that has been heard. What was refused stays, for Xinu Host may learn of that key later. */
export function settle(t: Tx, { id, say }: Untold, verdict: 'current' | 'old' | 'refused'): void {
  if (verdict === 'refused') return;
  if ('seen' in say && say.seen.kind === 'denial')
    t.prepare('DELETE FROM denials WHERE id = ?').run([say.seen.key]);
  else t.prepare("DELETE FROM policy_items WHERE id = ? AND state = 'pending'").run([id]);
}
