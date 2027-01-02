import type { JsonObject } from '@xinu/proto';
import { ownerZone } from '../../engine/zone.ts';
import { XinuError } from '../../errors.ts';
import { refuseLocalOnly } from '../../tools/web/search-tool.ts';
import type { Tool, ToolContext, ToolResult } from '../../tools/types.ts';
import { webResult } from '../../web/results.ts';
import { streetIn } from '../../web/streets.ts';
import { CANNOT, answered, askFirst } from '../first-ask.ts';
import { asItLeaves, lookupFacts } from '../leaving.ts';
import { LOOKS_UP, type LookupParts, answerWith, askerOf, object, unitsFor } from '../parts.ts';
import { SERVICES } from '../services.ts';
import { UNITS, type Units } from '../units.ts';
import type { Point } from '../weather/forecast.ts';
import { LOOK_AT_PAGE, type Shown, inOrder, openNow, placeFacts, placesView } from './answer.ts';
import type { PlaceFinder, Wish } from './finder.ts';
import { KINDS, KIND_NAMES, type KindName } from './kinds.ts';

export const PLACES_TOOL = 'places';
const ON_CARD = 5;
const FOR_MODEL = 8;
const NEAR_WHAT = 'Near which place?';

interface PlacesArgs {
  name?: string;
  kind?: KindName;
  near?: string;
  nearMe?: boolean;
  at?: string;
  units?: Units;
}

export function placesTool(p: LookupParts & { finder: PlaceFinder }): Tool {
  const asked = { service: 'places', tool: PLACES_TOOL, operation: 'find' } as const;

  /** Every text of the question as it leaves, and nothing else of the conversation. */
  const leaving = (
    { name, near }: PlacesArgs,
    { threadId }: ToolContext,
  ): { name?: string; near?: string } => ({
    ...(name === undefined ? {} : { name: asItLeaves(p.redactor(), threadId, name, 100) }),
    ...(near === undefined ? {} : { near: asItLeaves(p.redactor(), threadId, near, 120) }),
  });

  async function look(args: PlacesArgs, ctx: ToolContext, here: Point | null): Promise<ToolResult> {
    const { name, near } = leaving(args, ctx);
    const wish: Wish = {
      ...(name === undefined ? {} : { name }),
      ...(args.kind === undefined ? {} : { kind: args.kind }),
      ...(near !== undefined ? { near: { text: near } } : here === null ? {} : { near: { point: here } }),
    };
    const looked = await p.finder.find(wish, askerOf(p, ctx));
    if (looked.unknownArea === true)
      return webResult({
        found: false,
        note: 'The map does not know the place to look near. Ask which one is meant.',
      });
    if (looked.found.length === 0) return webResult({ found: false, note: NOTHING });
    const time = args.at ?? ctx.clock.now();
    // A place right beside the owner has the clock of the owner.
    const zone = here === null ? undefined : p.store().readTx(ownerZone);
    const all = inOrder(looked.found.map((f): Shown => ({ ...f, open: openNow(f, time, zone) })));
    const units = unitsFor(p, 'places', args.units);
    const { credit } = SERVICES.places;
    const view = placesView({
      ...{ wish, looked, shown: all.slice(0, ON_CARD), units, credit },
      isLater: args.at !== undefined,
    });
    const facts: JsonObject = {
      ...(looked.around === undefined ? {} : { near: looked.around }),
      ...(args.at === undefined ? {} : { openAt: args.at }),
      places: all.slice(0, FOR_MODEL).map((s) => placeFacts(s, units)),
    };
    const towns = new Set(all.map((s) => `${s.town} ${s.country}`));
    const more = [
      ...(wish.near === undefined && towns.size > 1 ? [SEVERAL_TOWNS] : []),
      ...(all.slice(0, ON_CARD).some((s) => s.open.state === 'unknown') ? [LOOK_AT_PAGE] : []),
    ].join(' ');
    const [only] = all;
    return answerWith(
      p,
      {
        ...{ service: 'places', facts, view, readAt: looked.readAt, isAroundOwner: here !== null },
        ...(more === '' ? {} : { more }),
        ...(all.length === 1 && only !== undefined ? { url: only.url } : {}),
      },
      ctx,
    );
  }

  /** Asks for the yes to the map first, then the phone when the place is still open, and then the map. */
  async function goOn(args: PlacesArgs, ctx: ToolContext): Promise<ToolResult> {
    const { runId, threadId, signal } = ctx;
    const isOpen = args.nearMe === true && args.near === undefined;
    const withPlace = { ...asked, place: NEAR_WHAT };
    // Both questions stand on one card, unless a phone can say the place after the yes.
    const lacks = isOpen && p.ownerPlace()?.canAsk({ runId, threadId }) !== true;
    const first = askFirst(p, lacks ? withPlace : asked, ctx);
    if (first !== null || !isOpen) return first ?? look(args, ctx, null);
    const here = (await p.ownerPlace()?.now({ runId, threadId, purpose: 'places', signal })) ?? null;
    if (here !== null) return look(args, ctx, here);
    return askFirst(p, withPlace, ctx);
  }

  return {
    name: PLACES_TOOL,
    description:
      'Shops, cafés, pharmacies, sights and other places from a public map: address, distance, opening hours, whether it is open now, website. By `name`, or by `kind` with `near` (a place, a street or a town) or `nearMe` (where the owner is; the owner is asked if nobody knows). `at`: another time by the clock there. The answer comes with a card.',
    localSummary:
      'Find a place by name or near me: shop, café, pharmacy; address, opening hours, open now or closed.',
    load: 'deferred',
    operations: {
      find: {
        ...LOOKS_UP,
        schema: object({
          name: {
            type: 'string',
            minLength: 2,
            maxLength: 100,
            description: 'As its sign says, with the town.',
          },
          kind: { type: 'string', enum: [...KIND_NAMES] },
          near: { type: 'string', minLength: 2, maxLength: 120 },
          nearMe: { type: 'boolean' },
          at: { type: 'string', pattern: '^\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d$' },
          units: { type: 'string', enum: [...UNITS] },
        }),
      },
    },
    notYet: CANNOT,
    summary: () => 'Looking at the map',

    facts(_, given, ctx) {
      const args = given as PlacesArgs;
      refuseLocalOnly(p.store(), p.labels(), ctx);
      requireQuestion(args);
      const { name, near } = leaving(args, ctx);
      const what = name ?? (args.kind === undefined ? '' : KINDS[args.kind].many);
      const where = near ?? (args.nearMe === true ? 'the place of the owner' : undefined);
      return Promise.resolve(lookupFacts('places', where === undefined ? what : `${what} near ${where}`));
    },
    run: (_, given, ctx) => goOn(given as PlacesArgs, ctx),
    async resume(_, given, ctx, end) {
      const said = answered(p, 'places', end);
      if ('stop' in said) return said.stop;
      const { place } = said.go;
      return goOn({ ...(given as PlacesArgs), ...(place === undefined ? {} : { near: place }) }, ctx);
    },
  };
}

const NOTHING =
  'The map has nothing like this there. Not every place is on it, so look with web_search before you say that there is none.';
const SEVERAL_TOWNS =
  'They lie in different towns: say which town each is in, and ask which is meant if that matters.';

function requireQuestion({ name, kind, near, nearMe, at }: PlacesArgs): void {
  const wrong = (why: string): never => {
    throw new XinuError('invalid_argument', why);
  };
  if (name === undefined && kind === undefined) wrong('give a name or a kind of place');
  if (name === undefined && near === undefined && nearMe !== true)
    wrong('a kind of place needs `near` or `nearMe`');
  if (at !== undefined && !isTime(at)) wrong('there is no such time');
}
function isTime(at: string): boolean {
  try {
    Temporal.PlainDateTime.from(at, { overflow: 'reject' });
    return true;
  } catch {
    return false;
  }
}

const eachIn = ({ places }: JsonObject, field: 'website' | 'address'): string[] =>
  (Array.isArray(places) ? places : []).flatMap((x) => {
    const value = typeof x === 'object' && x !== null && !Array.isArray(x) ? x[field] : undefined;
    return typeof value === 'string' ? [value] : [];
  });
/** The websites of the places, which the bot may open. What else a place says of itself is no address. */
export const websitesIn = (facts: JsonObject): string[] => eachIn(facts, 'website');
export const streetsIn = (facts: JsonObject): string[] =>
  eachIn(facts, 'address').flatMap((a) => streetIn(a) ?? []);
