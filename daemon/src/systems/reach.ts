import type { Json } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import type { Reader } from '../engine/rows.ts';
import { accessCovers } from '../policy/access.ts';
import { isLocalOnly } from '../policy/settings.ts';
import { keptOf } from './kept.ts';
import { type Draft, type Judge, PACKAGES, type Start, type Use, isStart } from './manifest.ts';
import type { Right, Stored, Version } from './rows.ts';

/** What a system may do beside reading whole addresses. All of it stands on the sheet that the owner signs. */
export interface Reach {
  uses: Use[];
  /** The digest of `packages.json`, which names every file by its own. */
  packages?: string;
  feeds: string[];
  reads: { trackers: string[]; folders: string[] };
  writes: string[];
  starts: Start[];
  judges: ({ step: string } & Judge)[];
}
const NOTHING: Reach = {
  ...{ uses: [], feeds: [], reads: { trackers: [], folders: [] }, writes: [], starts: [], judges: [] },
};

export function reachOf({ system, files }: Draft): Reach {
  const pinned = files[PACKAGES];
  return {
    ...{ uses: system.uses ?? [], feeds: system.feeds ?? [], writes: system.writes?.trackers ?? [] },
    ...(pinned === undefined ? {} : { packages: sha256Hex(pinned) }),
    reads: { trackers: system.reads?.trackers ?? [], folders: system.reads?.folders ?? [] },
    starts: system.steps.flatMap(({ trigger }) => (isStart(trigger) ? [trigger] : [])),
    judges: system.steps.flatMap(({ name, judge }) =>
      judge === undefined ? [] : [{ step: name, ...judge }],
    ),
  };
}

const textOf = (v: unknown): string => canonicalJson(v as Json);
const isIn = (some: readonly unknown[], all: readonly unknown[]): boolean => {
  const known = new Set(all.map(textOf));
  return some.every((x) => known.has(textOf(x)));
};
/** The same step with the same question, the same tools or fewer, and no more money. */
const isJudgeIn = (j: Reach['judges'][number], signed: Reach['judges']): boolean =>
  signed.some(
    (s) =>
      s.step === j.step &&
      s.prompt === j.prompt &&
      isIn(j.tools, s.tools) &&
      j.budget.perRunMicro <= s.budget.perRunMicro &&
      j.budget.perDayMicro <= s.budget.perDayMicro,
  );
/** Whether all of it stands on that sheet. A line of use is one line: with another origin or place for its key it is new. */
export const isWithin = (now: Reach, signed: Reach = NOTHING): boolean =>
  isIn(now.uses, signed.uses) &&
  (now.packages === undefined || now.packages === signed.packages) &&
  isIn(now.feeds, signed.feeds) &&
  isIn(now.reads.trackers, signed.reads.trackers) &&
  isIn(now.reads.folders, signed.reads.folders) &&
  isIn(now.writes, signed.writes) &&
  isIn(now.starts, signed.starts) &&
  now.judges.every((j) => isJudgeIn(j, signed.judges));
export const isBare = (reach: Reach): boolean => isWithin(reach);

/** What the owner puts their name to: the addresses and the rest. */
export type Signed = Extract<Right, { by: 'signed' }>;
export function signedFor(draft: Draft, keyId?: string): Signed {
  const reach = reachOf(draft);
  return {
    ...{ by: 'signed', inputs: draft.system.inputs },
    ...(isBare(reach) ? {} : { reach }),
    ...(keyId === undefined ? {} : { keyId }),
  };
}
export const isSignedFor = (right: Right | undefined, draft: Draft): right is Signed =>
  right?.by === 'signed' &&
  draft.system.inputs.every((x) => right.inputs.includes(x)) &&
  isWithin(reachOf(draft), right.reach);

/** Each thing of the owner's that a system reads or writes, by the operation of the tool that would do the same. */
export function accessOf(reach: Reach): [tool: string, operation: string][] {
  return [
    ...(reach.reads.trackers.length > 0 ? ([['tracker', 'query']] as const) : []),
    ...(reach.writes.length > 0 ? ([['tracker', 'upsert']] as const) : []),
    ...(reach.reads.folders.length > 0 ? ([['files', 'read']] as const) : []),
    ...(reach.starts.some((x) => x.kind === 'file') ? ([['files', 'read']] as const) : []),
    ...(reach.starts.some((x) => x.kind === 'message') ? ([['mail', 'read']] as const) : []),
  ].map(([tool, operation]) => [tool, operation]);
}
/** What full access never gives: it can reach somebody, runs what a stranger wrote, or costs money. */
export const needsSheet = (reach: Reach): boolean =>
  reach.uses.length > 0 || reach.packages !== undefined || reach.feeds.length > 0 || reach.judges.length > 0;
/** Whether something of the owner's is given to its code. */
export const readsTheirs = ({ reads, starts, feeds }: Reach): boolean =>
  reads.trackers.length + reads.folders.length + starts.length + feeds.length > 0;

/** Whether full access covers each of these things of the owner's now. It is asked at every use (R-265). */
export const hasAccess = (r: Reader, bot: string, reach: Reach): boolean =>
  !needsSheet(reach) && accessOf(reach).every(([tool, operation]) => accessCovers(r, bot, tool, operation));
/** Before each run: whether the right by which it is in force still gives all that this version reaches. */
export function stillMay(
  r: Reader,
  { bot, authority }: Pick<Stored, 'bot' | 'authority'>,
  draft: Draft,
): boolean {
  const reach = reachOf(draft);
  if (isBare(reach)) return true;
  return authority.by === 'signed' ? isWithin(reach, authority.reach) : hasAccess(r, bot, reach);
}
/**
 * In a space that is for this Mac only, nothing of the owner's goes to code that can ask a site (R-266). What an earlier
 * version has made of it and kept is given to this one too.
 */
export function wouldLeave(r: Reader, v: Pick<Version, 'bot' | 'slug' | 'space' | 'draft'>): boolean {
  const reach = reachOf(v.draft);
  return reach.uses.length > 0 && isLocalOnly(r, v.space) && (readsTheirs(reach) || keptOf(r, v).isTheirs);
}
