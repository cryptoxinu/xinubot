import type { Tx } from '../store/index.ts';
import { type Limit, credit, systemLimits } from './budget.ts';
import { policyItem } from './rows.ts';
import type { UsageReport } from './types.ts';
import { ALL, assumedFree, costBy, held, ofAutomation, ofBot, settled, shownTo } from './usage.ts';
import { dayOf, dayStart, monthOf, ownerZone } from './zone.ts';

type Reader = Pick<Tx, 'prepare'>;
const DAYS_SHOWN = 31;
const PACE_DAYS = 7;
const LEAST_OVERRUN = 0.1;

/** What `GET /usage` answers from the engine. All of it comes from stored rows. */
export function usageReport(r: Reader, now: number, deviceId?: string): UsageReport {
  const zone = ownerZone(r);
  const month = monthOf(now, zone);
  const inMonth = { ...ALL, period: month };
  const lines = { ...(deviceId === undefined ? ALL : shownTo(deviceId)), period: month };
  const byDay = Array.from({ length: DAYS_SHOWN }, (_, i) =>
    dayOf(dayStart(now, zone, i - DAYS_SHOWN + 1), zone),
  );
  return {
    zone,
    byDay: byDay.map((day) => ({ day: day.name, costMicro: settled(r, { ...ALL, period: day }) })),
    byBot: costBy(r, 'r.bot AS bot', lines).map((c) => ({
      bot: String(c['bot']),
      costMicro: Number(c['cost']),
    })),
    byAutomation: costBy(r, 'a.bot AS bot, a.automation AS automation', {
      ...lines,
      where: `a.automation IS NOT NULL AND ${lines.where}`,
    }).map((c) => ({
      ...{ bot: String(c['bot']), automation: String(c['automation']), costMicro: Number(c['cost']) },
    })),
    byProvider: costBy(r, 'u.provider AS provider', lines).map((c) => ({
      ...{ provider: String(c['provider']), costMicro: Number(c['cost']) },
    })),
    limits: limitsInForce(r, now, zone).map((l) => standing(r, l, now, zone)),
    credits: r
      .prepare('SELECT DISTINCT provider FROM credits ORDER BY provider')
      .all()
      .flatMap((c) => {
        const provider = String(c['provider']);
        const left = credit(r, provider);
        return left === null
          ? []
          : [{ provider, loadedMicro: left.loadedMicro, leftMicro: Math.max(0, left.leftMicro) }];
      }),
    assumedFree: assumedFree(r, inMonth),
    possibleOverrunMicro: possibleOverrun(r),
  };
}

/** Those of the system, of each bot and of each automation. */
function limitsInForce(r: Reader, now: number, zone: string): (Limit & { of?: string })[] {
  const day = dayOf(now, zone);
  const keys = r
    .prepare(
      `SELECT DISTINCT key FROM policy_items WHERE kind = 'limit' AND state = 'in_force'
         AND (key GLOB 'bot_day:*' OR key GLOB 'automation:*') ORDER BY key`,
    )
    .all()
    .map((k) => String(k['key']));
  const narrow = keys.flatMap((key): (Limit & { of: string })[] => {
    const name = key.startsWith('bot_day:') ? ('bot_day' as const) : ('automation' as const);
    const of = key.slice(name.length + 1);
    const [bot = '', slug = ''] = of.split('/');
    const item = policyItem(r, 'limit', key) as { ceilingMicro?: unknown };
    if (typeof item.ceilingMicro !== 'number') return [];
    const money = name === 'bot_day' ? ofBot(bot) : ofAutomation(bot, slug);
    return [
      { name, of, scope: `${key}:${day.name}`, money: { ...money, period: day }, ceiling: item.ceilingMicro },
    ];
  });
  return [...systemLimits(r, day, monthOf(now, zone)), ...narrow];
}

function standing(
  r: Reader,
  l: Limit & { of?: string },
  now: number,
  zone: string,
): UsageReport['limits'][number] {
  const spentMicro = settled(r, l.money);
  const heldMicro = held(r, l.money);
  const leftMicro = Math.max(0, l.ceiling - spentMicro - heldMicro);
  const from = dayStart(now, zone, -PACE_DAYS);
  const today = dayOf(now, zone);
  const aDay = settled(r, { ...l.money, period: { name: '', from, to: today.from } }) / PACE_DAYS;
  const { period } = l.money;
  const at = leftMicro === 0 ? now : aDay > 0 ? dayStart(now, zone, Math.ceil(leftMicro / aDay)) : Infinity;
  return {
    ...{ limit: l.name, spentMicro, heldMicro, ceilingMicro: l.ceiling, leftMicro },
    ...(l.of === undefined ? {} : { scope: l.of }),
    ...(period !== undefined && at < period.to ? { reachedOn: dayOf(at, zone).name } : {}),
  };
}

/** What is held, times the largest share by which an attempt of the same model has passed its reservation. */
function possibleOverrun(r: Reader): number {
  const open = held(r, ALL);
  if (open === 0) return 0;
  const row = r
    .prepare(
      `SELECT max(CAST(u.cost_micro - v.amount_micro AS REAL) / v.amount_micro) AS n
       FROM usage u JOIN reservations v ON v.id = u.reservation_id WHERE u.estimated = 0 AND v.amount_micro > 0`,
    )
    .get();
  return Math.ceil(open * Math.max(LEAST_OVERRUN, Number(row?.['n'] ?? 0)));
}
