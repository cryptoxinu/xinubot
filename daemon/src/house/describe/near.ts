import type { Json, JsonObject } from '@xinu/proto';
import { isItsOwn } from '../near/wire.ts';
import type { Description } from './check.ts';

// A description of one thing at home (R-631). Its `origin` is what that thing says of itself, and never where it is: the
// address and the port come from what the house hears at the moment of each request.

const NEAR = 'near:';
/** As in the list of what was heard: the type of the announcement, and the name or the number that the thing gives. */
const ORIGIN = /^near:[a-z][a-z0-9_]{0,31}:[A-Za-z0-9][A-Za-z0-9 ._:()-]{0,79}$/;

export const isNearOrigin = (origin: string): boolean => ORIGIN.test(origin);
export const originOf = (thing: string): string => `${NEAR}${thing}`;
/** The key of the thing as the house hears it, or null for a maker on the internet. */
export const nearOf = ({ origin }: Pick<Description, 'origin'>): string | null =>
  origin.startsWith(NEAR) ? origin.slice(NEAR.length) : null;

/**
 * Whatever reads like a place of its own. Nothing of a request can lead the program anywhere else, but a thing may pass on
 * what it is told ("/fetch?from=…"), and then the text that the owner signs would hide where that leads. It finds the usual
 * spellings and not every one: a bare name such as "hub" is a word like any other. All of it stands on the sheet.
 */
const PLACES = [
  /\/\//,
  /@/,
  /::/,
  /(?:^|[^\d.])\d{1,3}(?:\.\d{1,3}){3}(?![\d.])/,
  /\b0x[0-9a-f]{6,}/i,
  /(?:^|\D)\d{8,10}(?!\d)/,
  /localhost/i,
  /\.(?:local|lan|home|internal|arpa)\b/i,
  /[a-z0-9-]\.[a-z]{2,}(?=[:/])/i,
  /(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}/i,
  // Three parts or more, and no file; or two with an end that hosts have.
  /[a-z0-9-]+(?:\.[a-z0-9-]+)+\.(?!(?:json|xml|cgi|php|html?|txt)\b)[a-z]{2,}/i,
  /[a-z0-9-]\.(?:com|net|org|info|biz|io|cc|xyz|top)\b/i,
  /[\w\]}]:\d{1,5}(?:\/|$)/,
];
/** A whole number above every colour, as an address is when it is written as one. */
const LARGE = 2 ** 24;
/** The four numbers of an address of a home, one by one. A colour has four too, and seldom these. */
function isFour(v: readonly Json[]): boolean {
  if (v.length !== 4 || !v.every((x) => Number.isInteger(x) && Number(x) >= 0 && Number(x) <= 255))
    return false;
  const [a, b] = v.map(Number) as [number, number];
  return (
    a === 10 ||
    a === 127 ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b < 32)
  );
}
export function namesPlace(v: Json | undefined): boolean {
  if (typeof v === 'string') return PLACES.some((p) => p.test(v));
  if (typeof v === 'number') return Number.isInteger(v) && Math.abs(v) >= LARGE;
  if (Array.isArray(v)) return isFour(v) || v.some(namesPlace);
  if (typeof v !== 'object' || v === null) return false;
  return Object.entries(v).some(([name, x]) => namesPlace(name) || namesPlace(x));
}

/** Every request with what fills its places. */
export function faultsOfNear(d: Description): string[] {
  const all: [string, Json | undefined][] = [
    ['things.request', d.things.request as unknown as JsonObject],
    ...Object.entries(d.abilities).flatMap(
      ([ability, { set, wakes, slots }]): [string, Json | undefined][] => [
        [`abilities.${ability}.set`, set as unknown as JsonObject | undefined],
        [`abilities.${ability}.wakes`, wakes],
        [`abilities.${ability}.slots`, slots as unknown as JsonObject | undefined],
      ],
    ),
    ['code', d.code === undefined ? undefined : [...d.code.reads, ...d.code.asks.map((a) => a.path)]],
    ['key', d.key === undefined ? undefined : { header: d.key.header, value: d.key.value }],
  ];
  return [
    ...all.flatMap(([where, v]) =>
      namesPlace(v)
        ? [`${where} names an address, a port or a host: where the thing is, code finds out by itself`]
        : [],
    ),
    ...(d.key !== undefined && isItsOwn(d.key.header) ? ['key.header is one that is written by code'] : []),
  ];
}
