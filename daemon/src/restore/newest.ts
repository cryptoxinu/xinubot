import { readHolder } from '../backup/claim.ts';
import { reasonOf, trouble } from '../backup/destination.ts';
import type { Claim } from '../backup/manifest.ts';
import type { SealedPlace } from '../backup/place.ts';
import { type Copy, readCopy, writeCopy } from '../ledger/copy.ts';

/** The ledger of a place, line by line as it stands there. */
interface Side {
  claim: Claim | null;
  /** Null: there is none. */
  ledger: { keys: Copy['keys']; head: number; lines: string[] } | null;
  /** It may lack lines that only the devices of the owner know. */
  lacks: boolean;
}

/**
 * A copy that comes back may be older than what the same person's bot has left at the place of the backups since (rule 23,
 * R-725). So the ledger that goes along is the one that knows more, and the claim the one with the highest epoch.
 * `here`: the copy in the folder of its session, the only one that is written. Where the two do not agree the longer one
 * goes, and the devices are asked for the rest.
 */
export async function takeNewestLedger(here: SealedPlace, there: SealedPlace, now: number): Promise<void> {
  if (!(await there.to.stat()).present) throw trouble('destination_missing');
  if ((await there.checkFormat({ write: false })) === 'new') return;
  const theirs = await sideOf(there);
  if (theirs.claim === null && theirs.ledger === null) return;
  const ours = await sideOf(here);
  const [long, short] = byLength(ours, theirs);
  const agree = (short.ledger?.lines ?? []).every((line, i) => line === long.ledger?.lines[i]);
  const claims = [ours.claim, theirs.claim].flatMap((c) => c ?? []);
  const newest = claims.toSorted((a, b) => b.epoch - a.epoch)[0];
  if (newest !== undefined) {
    const known = [long.ledger?.head ?? 0, ...claims.map((c) => c.ledger ?? 0)];
    const claim: Claim = {
      ...{ installId: newest.installId, epoch: newest.epoch, at: Math.min(newest.at, now) },
      ledger: Math.max(...known),
      ...(!agree || ours.lacks || theirs.lacks ? { lacks: true } : {}),
    };
    // Before the ledger: a kill between the two leaves one that says that something may be missing.
    await here.putText('claim.age', JSON.stringify(claim));
  }
  if (long.ledger === null) return;
  const keys = [...new Set([...(ours.ledger?.keys ?? []), ...(theirs.ledger?.keys ?? [])])];
  await here.putText('ledger.age', writeCopy(keys, long.ledger.lines.map((l) => `${l}\n`).join('')));
}

const byLength = (a: Side, b: Side): [Side, Side] =>
  (b.ledger?.head ?? 0) > (a.ledger?.head ?? 0) ? [b, a] : [a, b];

async function sideOf(place: SealedPlace): Promise<Side> {
  const { claim, stated } = await readHolder(place);
  const lacks = claim?.lacks === true || (claim !== null && !stated);
  try {
    const text = await place.getText('ledger.age');
    if (text === null) return { claim, ledger: null, lacks: lacks || claim?.ledger !== undefined };
    const { keys, lines } = readCopy(text);
    const [, ...file] = text.split('\n');
    return {
      ...{ claim, lacks },
      ledger: { keys, head: lines.at(-1)?.n ?? 0, lines: file.filter((l) => l !== '') },
    };
  } catch (e) {
    if (!['set_damaged', 'set_forged'].includes(reasonOf(e) ?? '')) throw e;
    return { claim, ledger: null, lacks: true };
  }
}
