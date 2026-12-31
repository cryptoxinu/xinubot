import { release } from 'node:os';
import { XinuError } from '../errors.ts';
import type { Helper } from '../helper/client.ts';
import { type Chosen, NOT_YET, ROUTES, type RouteRow, UNLOCK, choose, stateOf } from './routes.ts';
import type { JobFault, JobKind, JobRow } from './types.ts';

/** Kinds whose returned file the readers of the Mac look at. Every other one is looked at without them, or by nobody. */
const NEEDS_MAC: ReadonlySet<JobKind> = new Set<JobKind>(['pdf.pages', 'pdf.ocr', 'pdf.redact']);

/**
 * How a job goes on that the owner has answered. `later`: once the Mac is unlocked. `unchecked`: why nothing here can look
 * at the file that came back, which is the owner's all the same.
 */
export type Onward = { row: RouteRow; unchecked?: string } | { fault: JobFault } | 'later';

/** Which row of the table does a job, by the version of macOS and the state of the Mac at this moment (rule 1). */
export class Ways {
  readonly #helper: () => Helper;
  readonly #version: string;
  constructor(helper: () => Helper, version = release()) {
    [this.#helper, this.#version] = [helper, version];
  }

  async chosenFor(kind: JobKind): Promise<Chosen> {
    const state = stateOf(await this.#helper().call('system.session_state', {}));
    return choose(kind, { version: this.#version, state });
  }

  /**
   * `isLate`: it has waited for a day. A file that the owner gave back never stays away for a row of ours. Everything else
   * waits for the Mac as long as that is locked, and fails only when nobody there gives an answer.
   */
  async onward(job: Pick<JobRow, 'kind' | 'handoff'>, isLate: boolean): Promise<Onward> {
    const { kind } = job;
    const isBack = job.handoff !== undefined;
    const own = ROUTES.find((r) => r.kind === kind);
    if (own === undefined) throw new XinuError('tool_failed', 'the table has no such job');
    if (isBack && !NEEDS_MAC.has(kind)) return { row: own };
    const why = await this.#whyNot(kind, { isLate, isBack });
    if (typeof why !== 'string') return why;
    if (why === LATER) return 'later';
    return isBack ? { row: own, unchecked: why } : { fault: { code: 'route_unavailable', message: why } };
  }
  async #whyNot(
    kind: JobKind,
    { isLate, isBack }: { isLate: boolean; isBack: boolean },
  ): Promise<{ row: RouteRow } | string> {
    try {
      const chosen = await this.chosenFor(kind);
      if ('row' in chosen) return chosen;
      if (chosen.notYet !== UNLOCK)
        return NOT_YET[chosen.notYet]?.what ?? 'Xinu Bot does not do this job now';
      return isLate && isBack ? 'the Mac was locked for a whole day' : LATER;
    } catch (e) {
      if (e instanceof XinuError && e.code === 'route_unavailable') return e.message;
      if (!isLate) throw e;
      return 'the program on the Mac that looks at files gave no answer for a whole day';
    }
  }
}
const LATER = 'later';
