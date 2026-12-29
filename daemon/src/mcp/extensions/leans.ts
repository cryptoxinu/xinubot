import type { ExtensionConnection } from '@xinu/proto';
import type { HomeRepo } from '../../bots/home-repo.ts';
import type { Reader } from '../../engine/rows.ts';
import { Visibility } from '../../gateway/private.ts';
import { outsideName } from '../../policy/outside-name.ts';
import { inForce } from '../../scheduler/holds.ts';
import { isShown } from '../../scheduler/routes.ts';
import { storedOf } from '../../scheduler/rows.ts';
import { originOf } from '../config.ts';
import { allServers } from '../rows.ts';
import type { TrustReport } from './types.ts';

// What stays behind when a plug-in is removed, so that the owner hears of it before.

/**
 * The routines that are on and have used a skill of this plug-in, by the names that they have now. What a helper of one
 * has used counts for it. Of one that is private to another device this one learns nothing.
 */
export function routinesWith(
  r: Reader,
  id: string,
  { deviceId, home }: { deviceId: string; home: HomeRepo | null },
): string[] {
  const seen = new Visibility(r, deviceId);
  return r
    .prepare(
      `SELECT * FROM automations a WHERE a.enabled = 1 AND EXISTS (
         SELECT 1 FROM skill_loads l JOIN runs o ON o.id = l.run_id JOIN runs b ON b.id = o.root_id
         WHERE l.skill >= ?1 || ':' AND l.skill < ?1 || ';' AND b.bot = a.bot AND b.automation = a.slug
           AND b.created_at >= a.created_at)
       ORDER BY a.bot, a.slug`,
    )
    .all([`skill:${id}`])
    .map(storedOf)
    .filter((s) => isShown(seen, s))
    .map((s) => (home === null ? null : inForce({ home: () => home }, r, s))?.name ?? s.slug);
}

/** The connections of the owner to a server that this plug-in names. They have a sign-in of their own. */
export function connectionsWith(r: Reader, report: TrustReport | null): ExtensionConnection[] {
  const origins = (report?.items ?? []).flatMap((i) => (i.kind === 'remote_server' ? [i.origin] : []));
  if (origins.length === 0) return [];
  return allServers(r).flatMap(({ definition, account, label }) =>
    definition.kind === 'remote' && account.state !== 'removing' && origins.includes(originOf(definition))
      ? [{ id: account.id, name: outsideName(label) }]
      : [],
  );
}
