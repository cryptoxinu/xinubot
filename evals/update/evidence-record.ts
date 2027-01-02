/** How the release evidence is read: one file for each requirement, and whatever is not there, or not right, proves nothing. */
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Nobody has shown it: the evidence is missing, old, of another build, or cannot be read. */
export class Unproven extends Error {}
/** The evidence is there, and it says that the release may not go out. */
export class Refused extends Error {}

export type Fields = Readonly<Record<string, unknown>>;

const misshapen = (): Unproven => new Unproven('its evidence does not have the form that it must have');

export function fieldsOf(v: unknown): Fields {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw misshapen();
  return v as Fields;
}
export function listOf(v: unknown): readonly unknown[] {
  if (!Array.isArray(v)) throw misshapen();
  return v as unknown[];
}
export function textOf(v: unknown): string {
  if (typeof v !== 'string' || v.trim() === '') throw misshapen();
  return v;
}
export const textOrNull = (v: unknown): string | null => (v === null ? null : textOf(v));
export function flagOf(v: unknown): boolean {
  if (typeof v !== 'boolean') throw misshapen();
  return v;
}
export function countOf(v: unknown): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw misshapen();
  return v;
}
/** One of the words that are known here. Another one is no answer. */
export function oneOf<T extends string>(v: unknown, known: readonly T[]): T {
  const found = known.find((k) => k === v);
  if (found === undefined) throw misshapen();
  return found;
}
export function timeOf(v: unknown): number {
  const text = textOf(v);
  const at = Date.parse(text);
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(text) || Number.isNaN(at)) throw misshapen();
  return at;
}

export const DAY = 24 * 60 * 60 * 1000;
export const WEEK = 7 * DAY;
/** Two machines do not have quite the same time. */
const AHEAD = 5 * 60 * 1000;
const MOST_BYTES = 32 * 1024 * 1024;

/** The release that a piece of evidence has to be about. */
export interface About {
  /** The folder with the evidence. */
  evidence: string;
  tag: string;
  commit: string;
  now: number;
  /** The digests of both images, as release.json has them. */
  images: () => { host: string; client: string };
}

/** The evidence for one requirement, `<id>.json`, when it is about this very build and new enough. */
export function readRecord(o: About, id: string, mostAge: number): Fields {
  const file = join(o.evidence, `${id}.json`);
  const at = lstatSync(file, { throwIfNoEntry: false });
  if (at === undefined) throw new Unproven(`there is no ${id}.json`);
  if (!at.isFile() || at.size > MOST_BYTES) throw misshapen();
  let read: unknown;
  try {
    read = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw misshapen();
  }
  const record = fieldsOf(read);
  if (record['v'] !== 1) throw misshapen();
  if (record['tag'] !== o.tag || record['commit'] !== o.commit)
    throw new Unproven('its evidence is about another tag or commit');
  const [images, ours] = [fieldsOf(record['images']), o.images()];
  if (images['host'] !== ours.host || images['client'] !== ours.client)
    throw new Unproven('its evidence is about other images');
  const age = o.now - timeOf(record['made']);
  if (age < -AHEAD) throw new Unproven('its evidence is from a time to come');
  if (age > mostAge) throw new Unproven('its evidence is too old');
  return record;
}
