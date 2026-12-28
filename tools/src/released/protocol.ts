import type { ProtocolRange } from '../../../proto/gen/ts/index.ts';
import { additionsOf } from '../../../proto/src/additions.ts';
import { buildSchema } from '../../../proto/src/schema.ts';
import type { Finding } from '../lib.ts';
import { type KeptProtocol, compareProtocols } from './proto-diff.ts';

/** A row of `proto/breaks.json`: from this protocol on, an older app has to be updated before the Mac. */
export interface BreakRow {
  min: number;
  reason: string;
  /** The places, as the check names them. */
  what: string[];
}

export interface Released<T> {
  version: string;
  kept: T;
}

/** How many of the newest releases the apps of the owner can still be from. */
const SPOKEN_WITH = 2;
const BREAKS = 'proto/breaks.json';
const SCHEMA = 'proto/schema';

/** Whether an app of each of the last releases understands the daemon of now, and the other way (R-566). The newest first. */
export function checkProtocol(
  now: KeptProtocol,
  releases: readonly Released<KeptProtocol>[],
  rows: readonly BreakRow[],
  mode: 'published' | 'offline' = 'published',
): Finding[] {
  const found: Finding[] = [];
  const say = (rule: string, note: string, file = SCHEMA): number => found.push({ rule, file, note });
  const { min, max } = now.protocol;
  for (const r of rows)
    if (r.reason.trim() === '' || r.min > min)
      say('break-row', `${r.min}: no reason, or not in force`, BREAKS);

  const [last] = releases;
  if (last === undefined) return found;
  const was = last.kept.protocol;
  const row = rows.find((r) => r.min === min);
  if (min < was.min || max < was.max) say('protocol-went-back', `${show(now.protocol)} after ${show(was)}`);
  if (min > was.min && row === undefined)
    say(
      'break-without-reason',
      `an app of ${last.version} is too old now. Give the reason for ${min}`,
      BREAKS,
    );

  // Without the publication list any kept version could be one of the two installed apps.
  const compared = mode === 'offline' ? releases : releases.slice(0, SPOKEN_WITH);
  for (const { version, kept } of compared) {
    const { breaks, added } = compareProtocols(kept.files, now.files);
    const isCut = kept.protocol.max < min;
    for (const { at, why } of breaks) {
      if (!isCut) say('breaks-an-app', `${at} ${why}, and an app of ${version} still speaks with it`);
      else if (version === last.version && row?.what.includes(at) !== true)
        say('break-without-reason', `${at} ${why}. Name it in the row for ${min}`, BREAKS);
    }
    if (isCut) continue;
    for (const { at, since } of added)
      if (since === undefined || since <= kept.protocol.max)
        say(
          'new-without-since',
          `${at} is not known to a daemon of ${version}. It needs x-since ${was.max + 1}`,
        );
  }

  const marks = (files: KeptProtocol['files']): Map<string, number> =>
    new Map(additionsOf(buildSchema(files)).map(({ since, ...where }) => [JSON.stringify(where), since]));
  const [before, after] = [marks(last.kept.files), marks(now.files)];
  for (const [where, since] of before)
    if (since > min && after.get(where) !== since) say('since-changed', `${where} came with ${since}`);

  const isRaised = [...after.values()].some((since) => since > was.max);
  if (max > was.max + 1 && max > min) say('protocol-jumps', `${show(now.protocol)} after ${show(was)}`);
  else if (max > was.max && !isRaised && min === was.min)
    say('protocol-raised-for-nothing', `${show(now.protocol)} after ${show(was)}`);
  return found;
}

const show = ({ min, max }: ProtocolRange): string => `${min} to ${max}`;
