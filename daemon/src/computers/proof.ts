import { timingSafeEqual } from 'node:crypto';
import { resumeProof } from '@xinu/proto/signing';

/** Whether a device that lost its line has the secret of its take, for the value that this line was given (rule 31). */
export function proves(
  computer: string,
  o: { resumeHash: string; proof: string; fresh: string; takeId: string; gen: number },
): boolean {
  const { fresh, takeId, gen } = o;
  const key = Buffer.from(o.resumeHash, 'hex');
  // Hardly a digest: then there is nothing that only this device could know.
  if (key.length !== 32) return false;
  const due = Buffer.from(resumeProof(key, { computer, fresh, takeId, gen }), 'base64url');
  const given = Buffer.from(o.proof, 'base64url');
  return given.length === due.length && timingSafeEqual(given, due);
}
