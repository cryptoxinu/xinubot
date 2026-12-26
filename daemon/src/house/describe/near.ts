import type { Json, JsonObject } from '@xinu/proto';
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
 * what it is told ("/fetch?from=…"), and then the text that the owner signs would hide where that leads.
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
  /[\w\]}]:\d{1,5}(?:\/|$)/,
];
const namesPlace = (text: string): boolean => PLACES.some((p) => p.test(text));
function textsIn(v: Json | undefined): string[] {
  if (typeof v === 'string') return [v];
  if (Array.isArray(v)) return v.flatMap(textsIn);
  if (typeof v !== 'object' || v === null) return [];
  return Object.entries(v).flatMap(([name, x]) => [name, ...textsIn(x)]);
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
    ['key', d.key === undefined ? undefined : { header: d.key.header, value: d.key.value }],
  ];
  return all.flatMap(([where, v]) =>
    textsIn(v).some(namesPlace)
      ? [`${where} names an address, a port or a host: where the thing is, code finds out by itself`]
      : [],
  );
}
