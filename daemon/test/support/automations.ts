import type { Automation, Script, TimeTrigger } from '../../src/scheduler/automation.ts';

export const every = (expr: string, tz = 'owner'): TimeTrigger => ({ kind: 'cron', expr, tz });
const NOTHING: Script = { language: 'sh', source: 'echo \'{"result":"nothing"}\'' };
/** One that runs a script each morning and tells the owner. `o` says what is different. */
export function automation(o: Partial<Automation> & { free?: string[] } = {}): Automation {
  const { free: without = [], ...own } = o;
  const works = ['prompt', 'script', 'job', 'task'].some((k) => k in own);
  const money = 'prompt' in own ? 50_000 : 0;
  const a: Automation = {
    ...{ name: 'Look at the shop', slug: 'shop', trigger: every('0 9 * * *') },
    delivery: { space: 'personal', notify: 'push' },
    budget: { perRunMicro: money, perDayMicro: money * 5 },
    ...{ tools: [], model: 'background', missed: 'run_once', priority: 'normal', provenance: 'user' },
    ...(works ? {} : { script: NOTHING }),
    ...own,
  };
  return Object.fromEntries(Object.entries(a).filter(([k]) => !without.includes(k))) as unknown as Automation;
}
export const WHY = 'It writes a short piece about the day, and each day is another.';
