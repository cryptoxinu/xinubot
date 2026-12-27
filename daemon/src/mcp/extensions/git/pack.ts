import { createHash } from 'node:crypto';
import { type GitObject, oidOf } from '../../../bots/git/objects.ts';
import { inflated } from '../../../bots/git/pack-file.ts';
import { PACK_TYPES, entryHead, patched } from '../../../bots/git/packs.ts';
import { othersFirst } from '../../../clock.ts';
import { XinuError } from '../../../errors.ts';

export const PACK_LIMITS = {
  /** As it comes over the line. */
  bytes: 50_000_000,
  objects: 50_000,
  objectBytes: 10_000_000,
  /** All that is unpacked on the way, differences too. */
  allBytes: 150_000_000,
};
const [HEAD, SUM] = [12, 20];
/** No head of an entry is longer. */
const ENTRY_HEAD = 16;
/** The entry holds the difference to an object that it names. */
const REF_DELTA = 7;
const TURN = 100;

const broken = (): XinuError => new XinuError('tool_failed', 'what the repository has sent is damaged');
const tooMuch = (what: string): XinuError =>
  new XinuError('invalid_argument', `the repository ${what}`, { field: 'url' });

export interface Limits {
  objects: number;
  objectBytes: number;
  allBytes: number;
}

/**
 * The objects in a pack of a stranger, each under the name that we have made of its content: what the server calls them is
 * not asked. A size that is said is only a limit for what comes out.
 */
export async function objectsIn(
  pack: Buffer,
  signal: AbortSignal,
  limits: Limits = PACK_LIMITS,
): Promise<ReadonlyMap<string, GitObject>> {
  const end = pack.length - SUM;
  const isPack =
    end >= HEAD &&
    pack.toString('latin1', 0, 4) === 'PACK' &&
    pack.readUInt32BE(4) === 2 &&
    createHash('sha1').update(pack.subarray(0, end)).digest().equals(pack.subarray(end));
  if (!isPack) throw broken();
  const count = pack.readUInt32BE(8);
  if (count > limits.objects) throw tooMuch(`holds more than ${limits.objects} files and folders`);
  let sum = 0;
  let n = 0;
  const taken = async (bytes: number): Promise<void> => {
    if ((sum += bytes) > limits.allBytes) throw tooMuch('is too large once it is unpacked');
    if (signal.aborted) throw new XinuError('tool_failed', 'it was stopped');
    if (++n % TURN === 0) await othersFirst();
  };

  const objects = new Map<string, GitObject>();
  const waiting = new Map<string, Buffer[]>();
  const fresh: string[] = [];
  const add = (o: GitObject): void => {
    const oid = oidOf(o.type, o.body);
    if (objects.has(oid)) return;
    objects.set(oid, o);
    fresh.push(oid);
  };
  let at = HEAD;
  for (let left = count; left > 0; left--) {
    const head = entryHead(pack.subarray(at, Math.min(at + ENTRY_HEAD, end)));
    const type = PACK_TYPES[head.type];
    if (!Number.isSafeInteger(head.size) || (type === undefined && head.type !== REF_DELTA)) throw broken();
    if (head.size > limits.objectBytes) throw tooMuch('holds a file that is larger than 10 MB');
    // Before it is unpacked: the size is what comes out at most.
    await taken(head.size);
    at += head.end;
    const base = pack.toString('hex', at, at + SUM);
    if (type === undefined) at += SUM;
    if (at >= end) throw broken();
    const { body, used } = await inflated(pack.subarray(at, end), head.size);
    at += used;
    if (type !== undefined) add({ type, body });
    else waiting.set(base, [...(waiting.get(base) ?? []), body]);
  }
  if (at !== end) throw broken();

  // Each that is whole can make others whole. None is built twice, so a circle of them stays where it is.
  for (let oid = fresh.pop(); oid !== undefined; oid = fresh.pop()) {
    const base = objects.get(oid);
    const deltas = waiting.get(oid);
    if (base === undefined || deltas === undefined) continue;
    waiting.delete(oid);
    for (const delta of deltas) {
      const body = patched(base.body, delta, limits.objectBytes);
      await taken(body.length);
      add({ type: base.type, body });
    }
  }
  if (waiting.size > 0) throw broken();
  return objects;
}
