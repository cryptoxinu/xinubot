import type { Json, JsonObject, Labels, PlacePurpose } from '@xinu/proto';
import type { JSONSchema } from '../models/types.ts';
import type { LabelStore } from '../policy/types.ts';
import type { Redactor } from '../ports.ts';
import { NONE, OWNER_PLACE } from '../tools/labels.ts';
import type { Operation, ToolContext, ToolResult } from '../tools/types.ts';
import type { CodeViews } from '../views/from-code.ts';
import type { Citations } from '../web/citations.ts';
import { FROM_WEB, webResult } from '../web/results.ts';
import { audienceOfRun } from '../engine/automation-visibility.ts';
import { ownerZone } from '../engine/zone.ts';
import type { Asker } from './desk.ts';
import type { AskParts } from './first-ask.ts';
import { SERVICES, type Service } from './services.ts';
import { type Units, unitsOf } from './units.ts';
import type { Point } from './weather/forecast.ts';

declare module '../host.ts' {
  interface PortMap {
    /** Where the owner's phone is, when a question needs it: `daemon/src/gateway/place.ts`. */
    ownerPlace: OwnerPlace;
  }
}
export interface OwnerPlace {
  /** Whether `now` would ask a phone. It asks nobody: before the first yes to a service the phone hears nothing. */
  canAsk(o: { runId: string; threadId: string }): boolean;
  /**
   * Asked only for a question that needs it. The code that asks says what for, never the model, and the phone rounds by
   * that. Null: the phone does not say, whatever the reason. Who asks keeps the answer nowhere, rounded or not, nor what
   * was found under it (R-589).
   */
  now(o: {
    runId: string;
    threadId: string;
    purpose: PlacePurpose;
    signal: AbortSignal;
  }): Promise<Point | null>;
}

/** What both tools need. */
export interface LookupParts extends AskParts {
  labels: () => LabelStore;
  redactor: () => Redactor;
  citations: () => Citations;
  views: () => CodeViews | null;
  ownerPlace: () => OwnerPlace | null;
}

/** For whom a tool asks: whoever sees the talk of its run. */
export const askerOf = (p: Pick<LookupParts, 'store'>, { runId, space, signal }: ToolContext): Asker => ({
  ...{ space, signal },
  audience: p.store().readTx((r) => audienceOfRun(r, runId)),
});

/** What is known of these: a field without a value is left out. */
export const given = (fields: Record<string, Json | null | undefined>): JsonObject =>
  Object.fromEntries(
    Object.entries(fields).filter((f): f is [string, Json] => f[1] !== null && f[1] !== undefined),
  );
export const object = (properties: Record<string, Json>): JSONSchema => ({
  ...{ type: 'object', properties, additionalProperties: false },
});
/** Of an operation that asks a public service, and the owner once before that. */
export const LOOKS_UP = {
  ...{ effect: 'read', waits: true, timeoutMs: 45_000 },
  // What the service says is a stranger's. The question for the owner is not, or no phone would be asked after it.
  labels: 'per_result',
} as const satisfies Partial<Operation>;

/** How numbers are written. What the owner wants from now on is kept beside the switch of the service. */
export function unitsFor(p: LookupParts, service: Service, wanted?: Units): Units {
  return p.store().tx((t) => {
    const kept = p.services().kept(t, service);
    if (wanted !== undefined && kept['units'] !== wanted) p.services().keep(t, service, { units: wanted });
    const other = p.services().kept(t, service === 'weather' ? 'places' : 'weather');
    return wanted ?? unitsOf({ ...other, ...kept }, ownerZone(t));
  });
}

const SHOWN =
  'The owner sees a card with this already. Answer the question itself in one or two short sentences, cite the ref, and do not repeat the card.';

/** What lies around the owner says where they are: it is theirs, and strangers have written it. */
const AROUND_OWNER: Labels = { ...FROM_WEB, private: true, privateSources: [OWNER_PLACE] };

/** The card, when somebody is there to look at it, and the facts for the model with the source and its age. */
export async function answerWith(
  p: LookupParts,
  o: {
    service: Service;
    facts: JsonObject;
    view: JsonObject;
    readAt: number;
    more?: string;
    url?: string;
    /** It holds words and numbers of ours alone, and no word that came from outside. */
    isOurs?: boolean;
    /** It was looked for around the place that the phone gave. */
    isAroundOwner?: boolean;
  },
  ctx: ToolContext,
): Promise<ToolResult> {
  const { credit, creditUrl } = SERVICES[o.service];
  // Of one place it is the entry of that place.
  const url = o.url ?? creditUrl;
  const [ref = ''] = await p.citations().mark(ctx.runId, [{ url, title: credit, retrievedAt: o.readAt }]);
  const cardId = ctx.attended
    ? (p.views()?.show(o.view, ctx, { asOf: o.readAt, untrusted: o.isOurs !== true }) ?? null)
    : null;
  const notes = [...(o.more === undefined ? [] : [o.more]), ...(cardId === null ? [] : [SHOWN])];
  const result = webResult({
    ...o.facts,
    sources: [{ ref, url, title: credit }],
    minutesOld: Math.max(0, Math.round((ctx.clock.now() - o.readAt) / 60_000)),
    ...(cardId === null ? {} : { cardId }),
    ...(notes.length === 0 ? {} : { note: notes.join(' ') }),
  });
  if (o.isOurs === true) return { ...result, origin: 'system', labels: NONE };
  return o.isAroundOwner === true ? { ...result, labels: AROUND_OWNER } : result;
}
