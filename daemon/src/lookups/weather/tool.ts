import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { refuseLocalOnly } from '../../tools/web/search-tool.ts';
import type { Tool, ToolContext, ToolResult } from '../../tools/types.ts';
import { webResult } from '../../web/results.ts';
import { CANNOT, answered, askFirst } from '../first-ask.ts';
import { lookupFacts, townAsItLeaves } from '../leaving.ts';
import { LOOKS_UP, type LookupParts, answerWith, askerOf, object, unitsFor } from '../parts.ts';
import { SERVICES } from '../services.ts';
import { UNITS, type Units } from '../units.ts';
import { HERE, clockAt, dayAnswer, dayFacts, nowFacts, weatherView } from './answer.ts';
import type { Forecast, ForecastPort, Point, Town } from './forecast.ts';

export const WEATHER_TOOL = 'weather';
const MOST_DAYS = 10;

interface WeatherArgs {
  place?: string;
  usual?: boolean;
  day?: string;
  days?: number;
  units?: Units;
}
const WHICH_TOWN = 'Which town is it for?';

/** Where the forecast is for, and what the card calls it. */
interface Where {
  point: Point;
  name: string;
  /** Others of that name, for a doubt that the model can clear up. */
  others: string[];
  /** Where the phone of the owner is, rounded: nothing of it is kept. */
  isPhones?: true;
}

export function weatherTool(p: LookupParts & { forecast: ForecastPort }): Tool {
  const asked = { service: 'weather', tool: WEATHER_TOOL, operation: 'forecast' } as const;

  /** The town that the owner once named as the usual one, which is kept beside the switch. */
  const usualTown = (): Town | null => {
    const { town } = p.store().readTx((r) => p.services().kept(r, 'weather')) as { town?: Town };
    return town ?? null;
  };
  const phone = (ctx: ToolContext): Promise<Point | null> =>
    p.ownerPlace()?.now({
      ...{ runId: ctx.runId, threadId: ctx.threadId, signal: ctx.signal },
      purpose: 'weather',
    }) ?? Promise.resolve(null);

  const named = async (text: string, keep: boolean, ctx: ToolContext): Promise<Where | null> => {
    const name = townAsItLeaves(p.redactor(), ctx.threadId, text);
    const who = askerOf(p, ctx);
    const [first, ...others] = await p.forecast.towns(name, who);
    if (first === undefined) return null;
    // The usual town is every talk's. One that is named in a private talk stays there.
    if (keep && who.audience === 'space')
      p.store().tx((t) => {
        const { lat, lon, within } = first;
        p.services().keep(t, 'weather', { town: { name: first.name, within, lat, lon } });
      });
    return whereOf(first, others);
  };

  /** From here on the switch is on. */
  async function look(args: WeatherArgs, ctx: ToolContext, where: Where): Promise<ToolResult> {
    const units = unitsFor(p, 'weather', args.units);
    const isKept = where.isPhones !== true;
    const f = await p.forecast.at(where.point, { ...askerOf(p, ctx), isKept });
    const now = ctx.clock.now();
    const days = daysAsked(f, args, now).map((d) => dayAnswer(f, d, now));
    const { credit } = SERVICES.weather;
    const facts: JsonObject = {
      ...{ place: where.name, clockThere: clockAt(now, f.zone), now: nowFacts(f, units) },
      days: days.map((d) => dayFacts(d, units)),
      ...(where.others.length === 0 ? {} : { sameName: where.others }),
    };
    const view = weatherView({ place: where.name, forecast: f, days, units, credit });
    // Without the name of a town no word of it is a stranger's: a later question may go to the phone again.
    return answerWith(p, { service: 'weather', facts, view, readAt: f.readAt, isOurs: !isKept }, ctx);
  }

  /** The owner has said yes to the service, so the phone may be asked now. */
  async function goOn(args: WeatherArgs, ctx: ToolContext): Promise<ToolResult> {
    const { place, usual = false } = args;
    if (place !== undefined) {
      const where = await named(place, usual, ctx);
      return where === null
        ? webResult({ found: false, note: `${SERVICES.weather.asks} knows no town of this name.` })
        : look(args, ctx, where);
    }
    const here = await phone(ctx);
    if (here !== null) return look(args, ctx, { point: here, name: HERE, others: [], isPhones: true });
    const town = usualTown();
    if (town !== null) return look(args, ctx, whereOf(town, []));
    return askFirst(p, { ...asked, place: WHICH_TOWN }, ctx);
  }

  return {
    name: WEATHER_TOOL,
    description:
      'The weather of a town, from a forecast service: rain, umbrella, snow, temperature, wind, now and for the next ten days. Without `place` it takes where the owner is or the usual town, and asks the owner if nobody knows. `usual`: the owner lives there. The answer comes with a card.',
    localSummary:
      'Weather forecast of a town: rain, umbrella, temperature, wind; now, today, tomorrow, the week.',
    load: 'deferred',
    operations: {
      forecast: {
        ...LOOKS_UP,
        schema: object({
          place: { type: 'string', minLength: 2, maxLength: 80, description: 'A town or a postcode alone.' },
          usual: { type: 'boolean' },
          day: { type: 'string', pattern: '^(?:today|tomorrow|\\d{4}-\\d\\d-\\d\\d)$' },
          days: { type: 'integer', minimum: 1, maximum: MOST_DAYS },
          units: { type: 'string', enum: [...UNITS] },
        }),
      },
    },
    notYet: CANNOT,
    summary: () => 'Looking at the weather',

    facts(_, given, ctx) {
      refuseLocalOnly(p.store(), p.labels(), ctx);
      const { place } = given as WeatherArgs;
      const query =
        place === undefined ? 'the place of the owner' : townAsItLeaves(p.redactor(), ctx.threadId, place);
      return Promise.resolve(lookupFacts('weather', query));
    },

    async run(_, given, ctx) {
      const args = given as WeatherArgs;
      const isOn = p.store().readTx((r) => p.services().state(r, 'weather')) === 'on';
      const { runId, threadId } = ctx;
      // Both questions stand on one card, unless a phone can say the place after the yes.
      const lacks = !isOn && args.place === undefined && p.ownerPlace()?.canAsk({ runId, threadId }) !== true;
      return askFirst(p, { ...asked, ...(lacks ? { place: WHICH_TOWN } : {}) }, ctx) ?? goOn(args, ctx);
    },
    async resume(_, given, ctx, end) {
      const said = answered(p, 'weather', end);
      if ('stop' in said) return said.stop;
      const { place } = said.go;
      // Asked for the place, the owner names the town that counts from now on.
      const args = { ...(given as WeatherArgs), ...(place === undefined ? {} : { place, usual: true }) };
      return goOn(args, ctx);
    },
  };
}

const whereOf = (t: Town, others: readonly Town[]): Where => ({
  point: t,
  name: t.name,
  others: [t, ...others].length < 2 ? [] : [t, ...others].map((x) => `${x.name}, ${x.within}`),
});

/** The days that were asked for, by the calendar of the place. Without a word it is today. */
function daysAsked(f: Forecast, { day = 'today', days = 1 }: WeatherArgs, now: number): Forecast['days'] {
  const today = Temporal.PlainDate.from(clockAt(now, f.zone).slice(0, 10));
  // They are compared as texts, so a day that no calendar has is not found either.
  const from =
    day === 'today' ? today.toString() : day === 'tomorrow' ? today.add({ days: 1 }).toString() : day;
  const found = f.days.filter((d) => d.date >= from).slice(0, days);
  if (found[0]?.date !== from)
    throw new XinuError(
      'invalid_argument',
      `the forecast reaches from ${f.days[0]?.date ?? '?'} to ${f.days.at(-1)?.date ?? '?'}`,
    );
  return found;
}
