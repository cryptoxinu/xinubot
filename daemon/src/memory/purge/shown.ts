import { homeRef, pathRef } from './files.ts';
import type { Digest } from './rows.ts';
import type { VaultHint } from '@xinu/proto';
import { Visibility } from '../../gateway/private.ts';
import { PRIVATE, REMOVED, standIn } from '../../vault/chip.ts';
import type { Kind } from '../../vault/kinds.ts';
import type { Reader } from '../types.ts';
import { type Asks, pathRule, ruleFor } from './whose.ts';

/** Whether a device may be told what stands at a path below the data folder. */
export const pathShownTo = (r: Reader, o: Pick<Asks, 'deviceId'>): ((path: string) => boolean) =>
  pathRule(new Visibility(r, o.deviceId));

/** Whether a device may be told of an item of a purge: of nothing that `Visibility` keeps from it. */
export const shownTo = (r: Reader, o: Asks): ((ref: string) => boolean) => ruleFor(r, o);

/** A stand-in, also one that a preview has cut off. */
const STAND_IN = /\[vault: [^\][\n]*(?:\]|$)/g;
/**
 * The words of an item of a purge as this device reads them in the talk: a stand-in there names what is in the vault, and
 * one that is no item of this device says only that something is.
 */
export function wordsShownTo(r: Reader, o: Pick<Asks, 'deviceId'>): (words: string) => string {
  const seen = new Visibility(r, o.deviceId);
  const items = r
    .prepare("SELECT id, kind, title, hint FROM vault_items WHERE state <> 'removed'")
    .all()
    .map((i) => ({
      isShown: seen.vault(String(i['id'])),
      name: standIn(i['kind'] as Kind, String(i['title']), JSON.parse(String(i['hint'])) as VaultHint),
    }));
  if (items.every((i) => i.isShown)) return (words) => words;
  const known = new Set([REMOVED, ...items.flatMap((i) => (i.isShown ? [i.name] : []))]);
  return (words) => words.replace(STAND_IN, (name) => (known.has(name) ? name : PRIVATE));
}

/** The refs of the files of `home/`, as they are and as they were, that are kept from a device. */
export async function keptInHome(
  versions: () => AsyncIterable<{ path: string }>,
  o: { read: <T>(fn: (r: Reader) => T) => T; deviceId: string; digest: Digest },
): Promise<ReadonlySet<string>> {
  if (o.read((r) => new Visibility(r, o.deviceId).all)) return new Set();
  const paths = new Set<string>();
  for await (const { path } of versions()) paths.add(path);
  return o.read((r) => {
    const seen = new Visibility(r, o.deviceId);
    const kept = [...paths].filter((path) => !seen.file(path, { before: true }));
    return new Set(kept.flatMap((path) => [homeRef(o.digest, path), pathRef(o.digest, path)]));
  });
}

/**
 * The open cards that ask about a device, or tell what became of one, with the events that carry them. No purge takes
 * them out: with the card would go the question, and with it what holds a stranger's device up (R-530).
 */
export function askedAbout(r: Reader): ReadonlySet<string> {
  const cards = r
    .prepare("SELECT id FROM cards WHERE state = 'open' AND json_type(body, '$.device') IS NOT NULL")
    .all()
    .map((c) => String(c['id']));
  if (cards.length === 0) return new Set();
  const events = r
    .prepare(
      `SELECT seq FROM events WHERE json_extract(payload, '$.card.id') IN (SELECT value FROM json_each(?))`,
    )
    .all([JSON.stringify(cards)])
    .map((e) => `evt:${String(e['seq'])}`);
  return new Set([...cards, ...events]);
}
