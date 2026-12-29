import { randomBytes } from 'node:crypto';
import type { WholeDaemon } from './whole-daemon.ts';

/** An item as the lists of the vault show it, without a value that anybody could open. */
export function putItem(
  d: Pick<WholeDaemon, 'store'>,
  o: { kind: string; title: string; site?: string },
): string {
  const id = `itm_${randomBytes(13).toString('hex')}`;
  const places = o.site === undefined ? [] : [{ kind: 'site', origin: o.site }];
  d.store.tx((t) =>
    t
      .prepare(
        `INSERT INTO vault_items (id, space, kind, title, places, bots, hint, plain, version, choice, state, origin,
           created_at, updated_at)
         VALUES (?, 'personal', ?, ?, ?, '"space"', '{}', '{}', 1, 'ask', 'in_force', 'owner', 0, 0)`,
      )
      .run([id, o.kind, o.title, JSON.stringify(places)]),
  );
  return id;
}
