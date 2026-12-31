import type { Labels } from '@xinu/proto';
import { mayHear, audienceOfAutomation } from '../engine/automation-visibility.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { FeedTo, Feeds } from '../scheduler/feeds.ts';
import type { Clock } from '../ports.ts';
import type { BlobStore, Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import { audienceOf } from './audience.ts';
import type { Step } from './manifest.ts';
import type { GivenFile } from './result.ts';
import { type Stored, type SystemId, findSystem, findVersion } from './rows.ts';

/** Of one feed, the newest (rule 47). */
const KEPT = 30;
const account = ({ bot, slug }: SystemId): string => `sys:${bot}/${slug}`;
const stream = (feed: string): string => `fed:${feed}:`;

interface Item {
  cards: string[];
  at: number;
}
/** What was handed over, the oldest first. The results themselves lie in their cards, and are gone with them. */
function itemsOf(r: Reader, id: SystemId, feed: string): Item[] {
  return r
    .prepare(
      `SELECT position, created_at FROM cursors WHERE account_id = ? AND substr(stream, 1, ?) = ?
       ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    )
    .all([account(id), stream(feed).length, stream(feed), KEPT])
    .map((x) => ({ cards: JSON.parse(String(x['position'])) as string[], at: Number(x['created_at']) }))
    .reverse();
}
const cardsOf = (r: Reader, { cards }: Item) =>
  r
    .prepare(
      'SELECT id, kind, body, labels FROM cards WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id',
    )
    .all([JSON.stringify(cards)]);

export function feedLabels(r: Reader, id: SystemId, feed: string): Labels {
  return itemsOf(r, id, feed)
    .flatMap((x) => cardsOf(r, x))
    .reduce((all, c) => unionLabels(all, JSON.parse(String(c['labels'])) as Labels), {
      ...NONE,
      untrusted: true,
    });
}

/** The results of a routine as files. The newest come first when there is no room for all. */
export function readFeed(
  r: Reader,
  blobs: Pick<BlobStore, 'readNow'>,
  id: SystemId,
  feed: string,
  most: number,
): { files: Record<string, Buffer>; given: GivenFile[] } {
  let room = most;
  const all = itemsOf(r, id, feed)
    .flatMap((x) => cardsOf(r, x).map((c) => ({ c, at: x.at })))
    .reverse()
    .flatMap(({ c, at }) => {
      const made = fileOf(blobs, String(c['kind']), JSON.parse(String(c['body'])) as CardBody);
      if (made === null || made.bytes.length > room) return [];
      room -= made.bytes.length;
      return [{ ...made, at }];
    })
    .reverse();
  const files: Record<string, Buffer> = {};
  const given = all.map(({ name, bytes, ending, at }, i): GivenFile => {
    const path = `in/feeds/${feed}/${i + 1}${ending}`;
    files[path] = bytes;
    return { path, name, at };
  });
  return { files, given };
}
interface CardBody {
  markdown?: string;
  blob?: string;
  name?: string;
  title?: string;
}
function fileOf(
  blobs: Pick<BlobStore, 'readNow'>,
  kind: string,
  body: CardBody,
): { name: string; bytes: Buffer; ending: string } | null {
  if (kind === 'text') return { name: 'result.md', bytes: Buffer.from(body.markdown ?? ''), ending: '.md' };
  if (kind === 'file') {
    const bytes = body.blob === undefined ? null : blobs.readNow(body.blob);
    const name = body.name ?? 'file';
    const ending = /\.[a-z0-9]{1,8}$/i.exec(name)?.[0].toLowerCase() ?? '';
    return bytes === null ? null : { name, bytes: Buffer.from(bytes), ending };
  }
  return { name: `${kind}.json`, bytes: Buffer.from(JSON.stringify(body)), ending: '.json' };
}

/** The step that a feed starts, when the version in force has one. */
const startedBy = (steps: readonly Step[], feed: string): Step[] =>
  steps.filter(({ trigger: x }) => x.kind === 'job' && 'feed' in x && x.feed === feed);

export function feedsOf(o: {
  clock: Clock;
  start: (t: Tx, s: Stored, step: string, key: string, labels: Labels) => void;
}): Feeds {
  const target = (r: Reader, bot: string, { system, feed }: FeedTo) => {
    const s = findSystem(r, { bot, slug: system });
    const v = s === null || s.state === 'removed' ? null : findVersion(r, s, s.digest);
    return s === null || v?.draft.system.feeds?.includes(feed) !== true ? null : { s, v };
  };
  return {
    check(r, { bot, space }, to) {
      const at = target(r, bot, to);
      if (at?.s.space !== space)
        throw new XinuError(
          'not_found',
          `you have no system ${to.system} in this space that takes results under the name ${to.feed}`,
          { field: 'delivery.feed' },
        );
    },
    nameOf: (r, bot, to) => target(r, bot, to)?.v.draft.system.name ?? null,
    fed(t, from, to, { key, cards }) {
      const at = target(t, from.bot, to);
      if (at?.s.space !== from.space || cards.length === 0) return;
      // What a private talk hears goes into no system that others hear of.
      if (!mayHear(audienceOf(t, at.s), audienceOfAutomation(t, from))) return;
      t.prepare(
        'INSERT OR IGNORE INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)',
      ).run([account(at.s), `${stream(to.feed)}${key}`, JSON.stringify(cards), o.clock.now()]);
      t.prepare(
        `DELETE FROM cursors WHERE account_id = ?1 AND substr(stream, 1, ?2) = ?3 AND rowid NOT IN (
           SELECT rowid FROM cursors WHERE account_id = ?1 AND substr(stream, 1, ?2) = ?3
           ORDER BY created_at DESC, rowid DESC LIMIT ?4)`,
      ).run([account(at.s), stream(to.feed).length, stream(to.feed), KEPT]);
      if (at.s.state !== 'on') return;
      const labels = feedLabels(t, at.s, to.feed);
      for (const step of startedBy(at.v.draft.system.steps, to.feed))
        o.start(t, at.s, step.name, `feed:${key}`, labels);
    },
  };
}
