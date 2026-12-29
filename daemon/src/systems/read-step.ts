import type { Json, Labels } from '@xinu/proto';
import { ownerZone } from '../engine/zone.ts';
import { stateOf } from '../scheduler/occurrences.ts';
import type { FetchPage } from '../tools/web/fetch-tool.ts';
import { onDisk } from './disk.ts';
import { StepFailed } from './failed.ts';
import { healthOf } from './health.ts';
import { cleaner, labelsOf, ledgerFor, readPages, runStep } from './job.ts';
import { automationSlug, digestOf } from './manifest.ts';
import type { SystemParts } from './parts.ts';
import type { KeptRow } from './result.ts';
import { type SystemId, findSystem, findVersion } from './rows.ts';
import type { StepRunner } from './runner.ts';

/** Whose step, and for which work. */
export interface StepToRead extends SystemId {
  step: string;
  space: string;
}
/** The rows of a step that was called by hand, or in words of ours why nobody looked. */
export type StepRead =
  { is: 'read'; rows: KeptRow[]; labels: Labels; asOf?: string } | { is: 'not_checked'; why: string };
export type ReadStep = (at: StepToRead, signal: AbortSignal) => Promise<StepRead>;

interface Needs {
  p: SystemParts;
  newId: () => string;
  runner: () => StepRunner;
  fetchPage: () => FetchPage | null;
  /** Its files are not the ones that were checked. */
  changed: (at: SystemId) => void;
}

/**
 * Runs one step of a system for a task (rule 47 of L89): the version in force, with its own pages and its own checks, and
 * nothing else. Nothing of it is kept: no state, no order on paper, no card. So a task can ask as often as it wants, and
 * the clock of the system goes on as if nobody had.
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
      if (s === null || v === null) return { why: 'The system is not there any more.' };
      const { name } = v.draft.system;
      if (s.state !== 'on')
        return { why: `“${name}” does not run now. ${healthOf(p, r, s).words ?? ''}`.trim() };
      if (step === undefined) return { why: `“${name}” has no step “${at.step}” any more.` };
      const saved = v.draft.system.steps.map((x): [string, Json] => [
        x.name,
        stateOf(r, { bot: s.bot, slug: automationSlug(s.slug, x.name) }) as Json,
      ]);
      return {
        s,
        v,
        step,
        ledger: ledgerFor(r, s, v.draft.system.book),
        steps: Object.fromEntries(saved),
        zone: ownerZone(r),
      };
    });
    if ('why' in found) return { is: 'not_checked', why: found.why };
    const { s, v, step, ledger, steps, zone } = found;
    const draft = onDisk(p.root, s);
    if (draft === null || digestOf(draft) !== s.digest) {
      o.changed(s);
      throw new StepFailed('its files are not the ones that were checked', 'digest');
    }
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
    );
    return {
      ...{ is: 'read', rows: r.rows ?? [], labels: labelsOf(v) },
      ...(r.asOf === undefined ? {} : { asOf: r.asOf }),
    };
  };
