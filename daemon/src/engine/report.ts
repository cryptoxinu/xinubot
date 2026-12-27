import type { UsageQuery } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import { showsAutomation } from './automation-visibility.ts';
import { type Limit, credit, systemLimits } from './budget.ts';
import { ceilingOf, narrowLimits } from '../policy/signed-items.ts';
import type { UsageReport, UsageSelection } from './types.ts';
import {
  ALL,
  type Stretch,
  assumedFree,
  costBy,
  held,
  ofAutomation,
  ofBot,
  settled,
  shownTo,
  stretch,
} from './usage.ts';
import { foldedStretch, overrunOf } from './usage-months.ts';
import { type Period, dayOf, dayStart, monthOf, ownerZone } from './zone.ts';

type Reader = Pick<Tx, 'prepare'>;
const DAYS_SHOWN = 31;
const PACE_DAYS = 7;
const LEAST_OVERRUN = 0.1;

/** What `GET /usage` answers from the engine. All of it comes from stored rows. */
export function usageReport(
  r: Reader,
  now: number,
  { deviceId, asked = {} }: { deviceId?: string | undefined; asked?: UsageQuery } = {},
): UsageReport {
  const zone = ownerZone(r);
  const month = monthOf(now, zone);
  const inMonth = { ...ALL, period: month };
  const lines = { ...(deviceId === undefined ? ALL : shownTo(deviceId)), period: month };
  // A hand-off can work in a shared thread even when the automation began in a private one.
  const originVisible =
    deviceId === undefined
      ? '1'
      : 'o.thread_id IN (SELECT id FROM threads WHERE private_to IS NULL OR private_to = ?)';
  const shows = (bot: string, slug: string): boolean =>
    deviceId === undefined || showsAutomation(r, bot, slug, deviceId);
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
    byAutomation: costBy(r, 'o.bot AS bot, o.automation AS automation', {
      ...lines,
      where: `o.automation IS NOT NULL AND ${lines.where} AND ${originVisible}`,
      params: deviceId === undefined ? lines.params : [...lines.params, deviceId],
      byOrigin: true,
    })
      .filter((c) => shows(String(c['bot']), String(c['automation'])))
      .map((c) => ({
        ...{ bot: String(c['bot']), automation: String(c['automation']), costMicro: Number(c['cost']) },
      })),
    byProvider: costBy(r, 'u.provider AS provider', lines).map((c) => ({
      ...{ provider: String(c['provider']), costMicro: Number(c['cost']) },
    })),
    limits: limitsInForce(r, now, zone, shows).map((l) => standing(r, l, now, zone)),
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
    selection: selected(r, asked, { month, deviceId }),
  };
}

/** By mandate, and by work with and without the owner, for any stretch: what is settled, and what is held beside it. */
function selected(
  r: Reader,
  { from, to, attended, mandate }: UsageQuery,
  { month, deviceId }: { month: Period; deviceId: string | undefined },
): UsageSelection {
  const period = { name: '', from: from ?? month.from, to: to ?? month.to };
  if (period.from >= period.to) throw new XinuError('invalid_argument', 'the stretch ends before it begins');
  const all = { ...(deviceId === undefined ? ALL : shownTo(deviceId)), period };
  const rows = [
    ...stretch(r, 'usage', all),
    ...stretch(r, 'held', all),
    ...foldedStretch(r, period, deviceId),
  ].filter(
    (x) =>
      (attended === undefined || x.attended === attended) && (mandate === undefined || x.mandate === mandate),
  );
  const sum = (of: readonly Stretch[]): { settledMicro: number; heldMicro: number } => {
    const total = (kind: Stretch['kind']): number =>
      of.reduce((n, x) => n + (x.kind === kind ? x.costMicro : 0), 0);
    return { settledMicro: total('usage'), heldMicro: total('held') };
  };
  return {
    ...{ from: period.from, to: period.to, ...sum(rows) },
    byAttended: [...Map.groupBy(rows, (x) => x.attended)]
      .map(([key, of]) => ({ attended: key, ...sum(of) }))
      .sort((a, b) => (a.attended < b.attended ? -1 : 1)),
    byMandate: [...Map.groupBy(rows, (x) => x.mandate)]
      .flatMap(([key, of]) => (key === null ? [] : [{ mandateId: key, ...sum(of) }]))
      .sort((a, b) => b.settledMicro - a.settledMicro || (a.mandateId < b.mandateId ? -1 : 1)),
  };
}

/** Those of the system, of each bot and of each automation. */
function limitsInForce(
  r: Reader,
  now: number,
  zone: string,
  shows: (bot: string, slug: string) => boolean,
): (Limit & { of?: string })[] {
  const day = dayOf(now, zone);
  const narrow = narrowLimits(r).flatMap((key): (Limit & { of: string })[] => {
    const name = key.startsWith('bot_day:') ? ('bot_day' as const) : ('automation' as const);
    const of = key.slice(name.length + 1);
    const [bot = '', slug = ''] = of.split('/');
    if (name === 'automation' && !shows(bot, slug)) return [];
    const ceiling = ceilingOf(r, key);
    if (ceiling === null) return [];
    const money = name === 'bot_day' ? ofBot(bot) : ofAutomation(bot, slug);
    return [{ name, of, scope: `${key}:${day.name}`, money: { ...money, period: day }, ceiling }];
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
  // No limit lasts for longer than a month. A day too far away is none that the calendar knows.
  const days = leftMicro === 0 ? 0 : aDay > 0 ? Math.ceil(leftMicro / aDay) : Infinity;
  const at = days === 0 ? now : days > DAYS_SHOWN ? Infinity : dayStart(now, zone, days);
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
  return Math.ceil(open * Math.max(LEAST_OVERRUN, overrunOf(r)));
}
