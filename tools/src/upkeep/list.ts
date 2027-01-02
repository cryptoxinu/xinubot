/**
 * What the look has found, in the one form that the job which writes takes. That job may write issues, and what the look
 * read came from outside, so only names, versions and days get through. This file needs no package.
 */
export const KINDS = [
  ...['fault', 'roots', 'ends', 'gone', 'read', 'marks'],
  ...['node', 'system', 'action', 'package', 'swift', 'program', 'held'],
] as const;
export type Kind = (typeof KINDS)[number];

export interface Thing {
  kind: Kind;
  name: string;
  /** What we stand on. */
  have: string;
  newest?: string;
  /** Since when the newest is out, or the day on which something ends or was read last. Of what is held: until when. */
  on?: string;
}
export interface List {
  day: string;
  things: Thing[];
  /** Where nobody answered, or in a way that we do not know. */
  unread: string[];
}

const NAME = /^@?[A-Za-z0-9][\w.-]*(?:\/[\w.-]+){0,6}$/;
const VERSION = /^[A-Za-z0-9][\w.+-]{0,63}$/;
const MOST = 500;

export const isDay = (text: unknown): text is string =>
  typeof text === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(text) &&
  !Number.isNaN(Date.parse(text)) &&
  new Date(text).toISOString().startsWith(text);
const isName = (v: unknown): v is string => typeof v === 'string' && v.length <= 100 && NAME.test(v);
const isVersion = (v: unknown): v is string => typeof v === 'string' && VERSION.test(v);
const isKind = (v: unknown): v is Kind => KINDS.some((k) => k === v);

function thingOf(given: unknown): Thing {
  const { kind, name, have, newest, on, ...more } = given as Record<string, unknown>;
  if (
    !isKind(kind) ||
    !isName(name) ||
    !isVersion(have) ||
    !(newest === undefined || isVersion(newest)) ||
    !(on === undefined || isDay(on)) ||
    Object.keys(more).length > 0
  )
    throw new Error('the list holds something that is no name, no version and no day');
  return {
    ...{ kind, name, have },
    ...(newest === undefined ? {} : { newest }),
    ...(on === undefined ? {} : { on }),
  };
}

/** Takes the whole list or nothing of it. */
export function readList(text: string): List {
  const { day, things, unread, ...more } = JSON.parse(text) as Record<string, unknown>;
  if (!isDay(day) || !Array.isArray(things) || !Array.isArray(unread) || Object.keys(more).length > 0)
    throw new Error('this is no list of the upkeep');
  if (things.length > MOST || unread.length > MOST) throw new Error('the list is too long');
  if (!unread.every(isName)) throw new Error('the list names a place that is no name');
  return { day, things: things.map(thingOf), unread };
}
