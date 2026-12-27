import { NONE } from '../tools/labels.ts';
import { Quoted } from '../errors.ts';

/**
 * A run of a step that gave nothing that may be kept, with the word that says why and what it wrote. What code prints, or
 * says as it fails, can hold any line of a page that it has read. So all of it is text from outside, and no log has it.
 */
export class StepFailed extends Quoted {
  readonly reason: string;
  readonly log: string;
  constructor(what: string, reason: string, log = '') {
    super({ code: 'tool_failed', message: what, details: { reason } }, { ...NONE, untrusted: true });
    this.reason = reason;
    this.log = log;
  }
}
/** A page of the system has another address now, at a site that nobody has given or signed. */
export class MovedAway extends StepFailed {
  readonly from: string;
  readonly to: string;
  constructor(from: string, to: string) {
    super(
      `${from} sends on to ${to}, which is another site. Nothing was read there: put that address into "inputs" in its place, and the owner signs it`,
      'moved_away',
      `${from} sends on to ${to}`,
    );
    this.from = from;
    this.to = to;
  }
}
