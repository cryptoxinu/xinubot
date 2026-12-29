import type { HealthKind, Labels } from '@xinu/proto';
import { clockTime, ownerZone } from '../engine/zone.ts';
import { dayIn } from '../memory/dates.ts';
import type { Store } from '../store/index.ts';
import { HEALTH, NONE } from '../tools/labels.ts';
import type { Tool, Unsupported } from '../tools/types.ts';
import { daysIn, isWhole } from './days.ts';
import { firstDay, kindsNow, plus } from './kinds.ts';

export const NUMBERS_TOOL = 'health_numbers';
/** The one operation of it. */
export const READ = 'read';
const [USUAL_DAYS, MOST_DAYS] = [7, 31];
const KINDS: readonly HealthKind[] = ['steps', 'sleep', 'pulse', 'training'];

/** What every one of these numbers brings with it, and all that is made of them. */
const OF_HEALTH: Labels = { ...NONE, spaces: ['personal'], private: true, privateSources: [HEALTH] };

const ON_PHONE = 'You can switch it on in the app on your iPhone, under You.';
const CANNOT: Readonly<Record<string, Unsupported>> = {
  off: {
    kind: 'needs_you',
    what: 'Apple Health is switched off here.',
    nearest: ON_PHONE,
  },
  space: {
    kind: 'not_allowed',
    what: 'Numbers from Apple Health stay in the space Personal.',
    nearest: 'You can ask for them in a chat there.',
  },
  kind: { kind: 'needs_you', what: 'You have not switched this number on.', nearest: ON_PHONE },
};

interface ReadArgs {
  kinds?: HealthKind[];
  days?: number;
}

/** The daily numbers, for a bot in Personal. They carry the label by which no cloud model ever gets them (R-642). */
export function numbersTool(store: () => Store): Tool {
  return {
    name: NUMBERS_TOOL,
    description:
      "The owner's own numbers of each day from Apple Health: steps, sleep, resting pulse, training. A day without a value means that nothing came from Health, never zero. A day with `asOf` was read at that hour, before it was over: say so, and take it into no average. The sleep of a day is that of the night that ended on it. Give no medical advice and no warning. The numbers are saved nowhere and sent to nobody.",
    localSummary: "The owner's steps, sleep, resting pulse and training of each day, from Apple Health.",
    load: 'deferred',
    operations: {
      [READ]: {
        effect: 'read',
        labels: 'per_result',
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            kinds: { type: 'array', items: { type: 'string', enum: [...KINDS] }, minItems: 1, maxItems: 4 },
            days: { type: 'integer', minimum: 1, maximum: MOST_DAYS },
          },
        },
      },
    },
    notYet: CANNOT,
    summary: () => 'Looking at your numbers',

    run(_, given, ctx) {
      const { kinds = KINDS, days = USUAL_DAYS } = given as ReadArgs;
      const cannot = (notYet: string) => ({ content: [], origin: 'system' as const, labels: NONE, notYet });
      if (ctx.space !== 'personal') return Promise.resolve(cannot('space'));
      const found = store().readTx((r) => {
        const on = kindsNow(r);
        if (on.length === 0) return 'off';
        const asked = kinds.filter((k) => on.includes(k));
        if (asked.length === 0) return 'kind';
        const zone = ownerZone(r);
        const to = dayIn(ctx.clock.now(), zone);
        const from = [plus(to, 1 - days), firstDay(r) ?? ''].sort().at(-1) ?? to;
        return { from, to, rows: daysIn(r, { kinds: asked, from, to }), asked, zone };
      });
      if (typeof found === 'string') return Promise.resolve(cannot(found));
      const facts = {
        ...{
          from: found.from,
          to: found.to,
          units: { steps: 'count', sleep: 'minutes', pulse: 'beats a minute', training: 'minutes' },
        },
        numbers: found.asked.map((kind) => {
          const mine = found.rows.filter((d) => d.kind === kind);
          return {
            kind,
            ...(mine.length === 0
              ? { note: 'nothing came from Health' }
              : {
                  days: mine.map((d) => ({
                    ...{ day: d.day, value: d.value },
                    ...(isWhole(d, found.zone) ? {} : { asOf: clockTime(d.readAt, found.zone) }),
                  })),
                }),
          };
        }),
      };
      return Promise.resolve({
        content: [{ type: 'text' as const, text: JSON.stringify(facts) }],
        origin: 'system' as const,
        labels: OF_HEALTH,
      });
    },
  };
}
