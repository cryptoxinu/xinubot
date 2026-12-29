import { isPaused } from '../engine/rows.ts';
import type { OwnerStateRow, Tx } from '../store/index.ts';
import { named } from './card-lines.ts';
import type { Disowned } from './ports.ts';
import { ASIDE, type Changing, connectionOf } from './under-question.ts';

const count = (n: number, one: string, more: string): string => (n === 1 ? `one ${one}` : `${n} ${more}`);

/**
 * What stays of a device that was never the owner's and no code takes back, one line for each thing (R-530). What a part
 * of the daemon keeps itself, that part names: files, memory, models, connections and the house. `states`: what the
 * owner's apps share.
 */
export function whatItDid(t: Tx, d: Disowned, states: readonly OwnerStateRow[]): string[] {
  const all = JSON.stringify(d.devices);
  const how = (route: Changing): string[] => d.deeds.flatMap((x) => (x.route === route ? [x.what] : []));
  const many = (sql: string, ...of: string[]): number => Number(t.prepare(sql).get(of)?.['n'] ?? 0);
  const said = (n: number, line: () => string): string[] => (n === 0 ? [] : [line()]);

  const given = how('POST /secrets/{name}');
  const keys = given.filter((name) => !name.startsWith(ASIDE) && connectionOf(name) === null);
  const aside = given.filter((name) => name.startsWith(ASIDE)).map((name) => name.slice(ASIDE.length));
  // One that is private to it is seen by nobody any more.
  const talks = many(
    'SELECT count(*) AS n FROM threads WHERE private_to IS NULL AND id IN (SELECT value FROM json_each(?))',
    JSON.stringify(how('POST /threads')),
  );
  const [anew, writing] = [how('POST /threads/{id}/reset').length, how('PUT /threads/{id}/model').length];
  const moved = new Set(how('PUT /threads/{id}/place')).size;
  const stopped = many(
    `SELECT count(*) AS n FROM runs WHERE id IN (SELECT value FROM json_each(?1))
       AND id NOT IN (SELECT value FROM json_each(?2))`,
    ...[JSON.stringify(how('POST /runs/{id}/cancel')), JSON.stringify(d.runs)],
  );
  const cards = many(
    `SELECT count(*) AS n FROM cards WHERE id IN (SELECT value FROM json_each(?))
       AND json_extract(body, '$.device') IS NULL`,
    JSON.stringify(how('POST /cards/{id}/answer')),
  );
  const no = many(
    `SELECT count(DISTINCT action_id) AS n FROM approvals
     WHERE decision IN ('deny', 'never') AND device_id IN (SELECT value FROM json_each(?))`,
    all,
  );
  const ended = how('POST /grants/{id}/revoke').length;
  const texts = how('POST /text-orders/{id}/revoke').length;
  const lessened = many(
    `SELECT count(*) AS n FROM mandates WHERE id IN (SELECT value FROM json_each(?1))
       AND device_id NOT IN (SELECT value FROM json_each(?2))`,
    JSON.stringify([...how('POST /mandates/{id}/shrink'), ...how('POST /mandates/{id}/stop')]),
    all,
  );
  const declined = how('POST /policy/pending/{id}/decline').length;
  const proposals = how('POST /proposals/{id}/resolve').length;
  const screens = how('POST /views/{id}/act').length;
  const kept = many(
    `SELECT count(DISTINCT v.item_id) AS n FROM vault_takes v
       LEFT JOIN messages m ON m.id = v.source LEFT JOIN cards c ON c.id = v.source
     WHERE v.how IN ('new', 'version') AND (m.device_id IN (SELECT value FROM json_each(?1))
       OR c.resolved_by IN (SELECT value FROM json_each(?1)))`,
    all,
  );
  // What stands there now that it wrote last.
  const wrote = states.filter((s) => s.value !== null && d.devices.includes(s.deviceId)).map((s) => s.key);
  const read = wrote.filter((key) => key.startsWith('read:')).length;
  const order = wrote.includes('roster') ? 1 : 0;
  // Nobody has sent it, and it stands in the composer of the owner, who might send it as their own.
  const unsent = wrote.filter((key) => key.startsWith('unsent:'));
  for (const key of unsent) t.putState({ key, value: null, deviceId: d.by });

  return [
    ...said(keys.length, () => `It gave another key for ${named(keys)}. Put yours in again.`),
    ...said(
      aside.length,
      () =>
        `Thrown away: the ${aside.length === 1 ? 'key' : 'keys'} that it gave for ${named(aside)}. Nothing has used ${aside.length === 1 ? 'it' : 'them'}.`,
    ),
    ...said(
      kept,
      () =>
        `It also put ${count(kept, 'thing', 'things')} into your vault, or changed them. Look at them there.`,
    ),
    ...said(
      how('POST /pause').length > 0 && isPaused(t) ? 1 : 0,
      () => 'It paused everything. Go on when you want.',
    ),
    ...said(cards, () => `It answered ${count(cards, 'card', 'cards')} in your place. That stays as it is.`),
    ...said(no, () => `It said no to ${count(no, 'action', 'actions')}. Ask again for what you still want.`),
    ...said(
      stopped,
      () => `It stopped ${count(stopped, 'piece of work', 'pieces of work')} of yours. Ask again.`,
    ),
    ...said(
      proposals,
      () => `It decided ${count(proposals, 'proposal', 'proposals')} of your bots. That stays.`,
    ),
    ...said(
      ended,
      () =>
        `It ended ${count(ended, 'thing', 'things')} that you had allowed without asking. You are asked again.`,
    ),
    ...said(texts, () => `It stopped ${count(texts, 'text order', 'text orders')} on that device.`),
    ...said(
      lessened,
      () =>
        `It stopped ${count(lessened, 'mandate', 'mandates')} of yours, or took something out. Sign again what you want back.`,
    ),
    ...said(
      declined,
      () => `It dropped ${count(declined, 'change', 'changes')} of the rules that waited for you.`,
    ),
    ...said(
      writing,
      () => `It switched the model in ${count(writing, 'talk', 'talks')}. Look at the model there.`,
    ),
    ...said(
      anew,
      () => `It began ${count(anew, 'talk', 'talks')} anew. What was said is still there to read.`,
    ),
    ...said(
      moved,
      () =>
        `It put away, pinned or put to sleep ${count(moved, 'talk', 'talks')}. Look among those that are put away.`,
    ),
    ...said(talks, () => `It opened ${count(talks, 'talk', 'talks')}, which stay in your list.`),
    ...said(
      screens,
      () => `It used ${count(screens, 'screen', 'screens')} of your bots. What it entered stays there.`,
    ),
    ...said(order, () => 'It put your bots into another order.'),
    ...said(read, () => `It marked ${count(read, 'talk', 'talks')} as read.`),
    ...said(
      unsent.length,
      () => `Taken out: ${count(unsent.length, 'text', 'texts')} that it had typed and not sent.`,
    ),
  ];
}
