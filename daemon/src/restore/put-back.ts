import type { GrantBody, JsonObject, RestoreAnswer, RestoreSeenRequest, RestoreView } from '@xinu/proto';
import { allRows, isRoot, isUnfinished, stateOf } from '../connections/rows.ts';
import { descriptorNamed, descriptorNow } from '../connections/registry.ts';
import { lineOf, nameOf } from '../connections/words.ts';
import { registerResumeGuard } from '../engine/registry.ts';
import type { Reader } from '../engine/rows.ts';
import { isPaused } from '../gateway/meta.ts';
import { Visibility } from '../gateway/private.ts';
import type { Host } from '../host.ts';
import { itemsInForce } from '../policy/signed-items.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { Tx } from '../store/index.ts';
import { RESTORE_UNREAD, lastRestore, noteSeen, readWith, restoreToRead } from './restored.ts';

/**
 * The restore that is still to be read, or else the newest, as the page `put-back` shows it (rule 41). Nothing of it is
 * stored: the lists are the tables.
 */
function viewOf(r: Reader, deviceId: string): RestoreView | null {
  const seen = new Visibility(r, deviceId);
  const unread = restoreToRead(r);
  const last = unread ?? lastRestore(r);
  if (last === undefined) return null;
  const all = readWith(r, last);
  const { setAt, auditN } = all[0] ?? last;
  const unconfirmed = r.prepare("SELECT count(*) AS n FROM actions WHERE state = 'unconfirmed'").get();
  return {
    ...{ id: last.epoch, kind: last.kind, setAt, restoredAt: last.at, auditN },
    ...{ seen: unread === undefined, paused: isPaused(r), unconfirmed: Number(unconfirmed?.['n']) },
    lost: new Set(all.flatMap((one) => [...one.lost, ...one.lostBefore])).size,
    signIn: allRows(r)
      .filter((a) => isRoot(a) && a.state === 'needs_sign_in' && !isUnfinished(a))
      .map((a) => ({
        ...{ id: a.id, kind: a.kind, name: nameOf(a) },
        line: lineOf(a, descriptorNow(a) ?? descriptorNamed(stateOf(a).service)),
      })),
    grants: r
      .prepare(
        "SELECT body FROM grants WHERE state = 'suspended' AND scope = 'standing' ORDER BY created_at, id",
      )
      .all()
      .map((g) => JSON.parse(String(g['body'])) as GrantBody),
    automations: r
      .prepare(
        `SELECT bot, slug, thread_id, origin_thread, enabled = 0 OR json_array_length(holds) > 1 AS stopped FROM automations
         WHERE EXISTS (SELECT 1 FROM json_each(holds) WHERE json_extract(value, '$.cause') = 'restore')
         ORDER BY bot, slug`,
      )
      .all()
      .filter((a) =>
        [a['thread_id'], a['origin_thread']].every((x) => typeof x !== 'string' || seen.thread(x)),
      )
      .map((a) => ({ bot: String(a['bot']), slug: String(a['slug']), alsoStopped: a['stopped'] === 1 })),
    settings: itemsInForce(r)
      .filter((i) => i.trust === 'lapsed')
      .map((i) => ({ id: i.id, kind: i.kind, key: i.key, value: i.value })),
  };
}

/**
 * Nothing goes on before the owner has read what the last restore changed (R-564): on a device of theirs, or in Xinu
 * Host, so that nobody needs a phone for it. The engine asks the guard in the transaction of every resume.
 */
export function mountPutBack(h: Host): void {
  const seen = (t: Tx, epoch: number, by: string): void => {
    if (noteSeen(t, epoch, by, h.clock.now()))
      h.port('audit').append(t, { kind: 'restore.seen', body: { epoch, by } });
  };
  registerResumeGuard('restore', (r) => (restoreToRead(r) === undefined ? null : RESTORE_UNREAD));

  mount<RouteInput, RestoreAnswer>('GET /restore', {
    handle(t, _, c) {
      const restore = viewOf(t, c.deviceId);
      return { status: 200, response: restore === null ? {} : { restore } };
    },
  });
  mount<RouteInput<RestoreSeenRequest>, JsonObject>('POST /restore/seen', {
    handle(t, { body }, c) {
      seen(t, body.restore, c.deviceId);
      return { status: 200, response: { seen: true } };
    },
  });
  h.extend('hostAnswers', (x) =>
    x.handle('daemon.restore_seen', ({ epoch }) => {
      h.store.tx((t) => seen(t, epoch, 'host'));
      return { ok: true };
    }),
  );
}
