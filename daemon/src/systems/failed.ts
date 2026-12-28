import { XinuError } from '../errors.ts';

/** A run of a step that gave nothing that may be kept, with the word that says why and what it wrote. */
export class StepFailed extends XinuError {
  readonly reason: string;
  readonly log: string;
  constructor(what: string, reason: string, log = '') {
    super('tool_failed', what, { reason });
    this.reason = reason;
    this.log = log;
  }
}
