import type { Json, Labels } from '@xinu/proto';
import { audienceOfAutomation } from '../engine/automation-visibility.ts';
import type { Reader } from '../engine/rows.ts';
import { ownerZone } from '../engine/zone.ts';
import { stateOf } from '../scheduler/occurrences.ts';
import type { FetchPage } from '../tools/web/fetch-tool.ts';
import { isHeard, isVersionHeard } from './audience.ts';
import { onDisk } from './disk.ts';
import { StepFailed } from './failed.ts';
import { healthOf } from './health.ts';
import { cleaner, labelsOf, ledgerFor, readPages, runStep } from './job.ts';
import { automationSlug, digestOf } from './manifest.ts';
import type { SystemParts } from './parts.ts';
import type { KeptRow } from './result.ts';
import { type SystemId, type Version, findSystem, findVersion } from './rows.ts';
import type { StepRunner } from './runner.ts';

/** Whose step, and for which work. */
export interface StepToRead extends SystemId {
  step: string;
  space: string;
  /** The routine that asks. Whoever reads its cards is told of no system that is not for them. */
  automation: string;
  /** The rules of the task about these addresses, before any of them is opened: why not, or null. */
  mayOpen: (addresses: readonly string[]) => string | null;
}
/** Whether those who read the cards of the routine may still be told of it, for the transaction that tells them. */
export type MayTell = (r: Reader) => boolean;
/** The rows of a step that was called by hand, or in words of ours why nobody looked. */
export type StepRead =
  | { is: 'read'; rows: KeptRow[]; labels: Labels; asOf?: string; mayTell: MayTell }
  | { is: 'not_checked'; why: string; mayTell?: MayTell };
export type ReadStep = (at: StepToRead, signal: AbortSignal) => Promise<StepRead>;

interface Needs {
  p: SystemParts;
  newId: () => string;
  runner: () => StepRunner;
  fetchPage: () => FetchPage | null;
  /** Its files are not the ones that were checked. */
  changed: (at: SystemId) => void;
}

/** The same words for one that is gone and for one of a private talk that this routine is not of. */
const NOT_THERE: StepRead = { is: 'not_checked', why: 'The system is not there any more.' };
/** Whether the readers of this routine may hear of the system as it is now, and of the version that was read. */
const mayTellOf =
  (at: StepToRead, v: Pick<Version, 'threadId'>): MayTell =>
  (r) => {
    const there = audienceOfAutomation(r, { bot: at.bot, slug: at.automation });
    const now = findSystem(r, at);
    return now !== null && isHeard(r, there, now) && isVersionHeard(r, there, v);
  };

/**
 * Runs one step of a system for a task (rule 47 of L89): the version in force, with its own pages and its own checks, and
 * nothing else. Nothing of it is kept: no state, no order on paper, no card. So a task can ask as often as it wants, and
 * the clock of the system goes on as if nobody had. A private talk can make a shared system its own at any time, so whom it
 * is for is asked before it is read, once it has been, and by whoever tells what came of it.
 */
export const stepReader =
  (o: Needs): ReadStep =>
  async (at, signal) => {
    const { p } = o;
    const store = p.store();
    const found = store.readTx((r) => {
      const s = findSystem(r, at);
      const v = s === null || s.space !== at.space ? null : findVersion(r, s, s.digest);
      const step = v?.draft.system.steps.find((x) => x.name === at.step);
      if (s === null || v === null) return NOT_THERE;
      const mayTell = mayTellOf(at, v);
      if (!mayTell(r)) return NOT_THERE;
      const no = (why: string): StepRead => ({ is: 'not_checked', why, mayTell });
      const { name } = v.draft.system;
      if (s.state !== 'on') return no(`“${name}” does not run now. ${healthOf(p, r, s).words ?? ''}`.trim());
      if (step === undefined) return no(`“${name}” has no step “${at.step}” any more.`);
      const saved = v.draft.system.steps.map((x): [string, Json] => [
        x.name,
        stateOf(r, { bot: s.bot, slug: automationSlug(s.slug, x.name) }) as Json,
      ]);
      return {
        s,
        v,
        step,
        mayTell,
        ledger: ledgerFor(r, s, v.draft.system.book),
        steps: Object.fromEntries(saved),
        zone: ownerZone(r),
      };
    });
    if ('is' in found) return found;
    const { s, v, step, mayTell, ledger, steps, zone } = found;
    const draft = onDisk(p.root, s);
    if (draft === null || digestOf(draft) !== s.digest) {
      o.changed(s);
      throw new StepFailed('its files are not the ones that were checked', 'digest');
    }
    const why = at.mayOpen(draft.system.inputs);
    if (why !== null) return { is: 'not_checked', why, mayTell };
    const pages = await readPages(o.fetchPage(), s.space, draft.system.inputs, signal);
    const [id, now] = [o.newId(), p.clock.now()];
    const { [step.name]: state = null, ...others } = steps;
    const { r } = await runStep(
      o.runner(),
      {
        ...{ id, occurrenceId: id, bot: s.bot, draft, digest: s.digest, step, pages, ledger, zone, state },
        ...{ steps: others, dueAt: now, now, missed: 0 },
        clean: cleaner(p),
      },
      signal,
    ).catch((e: unknown) => {
      // The owner is told why a step failed, and the reason can hold what the step has read.
      if (signal.aborted || store.readTx(mayTell)) throw e;
      return { r: null };
    });
    if (r === null || !store.readTx(mayTell)) return NOT_THERE;
    return {
      ...{ is: 'read', rows: r.rows ?? [], labels: labelsOf(v), mayTell },
      ...(r.asOf === undefined ? {} : { asOf: r.asOf }),
    };
  };
