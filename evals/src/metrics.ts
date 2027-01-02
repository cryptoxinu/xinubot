import type { Said } from './say.ts';

export type Unit = 'MB' | 'count' | 'tokens' | 'ratio' | 'ms' | 'dollars';
export type Place = 'ci' | 'host' | 'live';
export interface Gate {
  op: '<=' | '>=' | '==';
  value: number;
}
export interface Budget {
  id: string;
  unit: Unit;
  /** Null: watched, and compared with the baseline. */
  gate: Gate | null;
  place: Place;
  /** The phase from whose gate on it has to be measured. */
  phase: number;
  /** Who takes the number, while nobody does. */
  missing?: string;
  /** For a time or a size of a shared machine: it swings by itself, so only a greater change says anything. */
  swings?: true;
}
export interface Metric {
  id: string;
  value: number | null;
  unit: Unit;
  gate: Gate | null;
  status: 'pass' | 'fail' | 'watch' | 'unknown' | 'not_measured';
  reason?: string;
  place: Place;
  samples: number;
  commit: string;
  at: string;
  /** A digest of the tests that stated it: with other constants it is another number. */
  by?: string;
}

const atMost = (value: number): Gate => ({ op: '<=', value });
const atLeast = (value: number): Gate => ({ op: '>=', value });
const none: Gate = { op: '==', value: 0 };
const row = (id: string, unit: Unit, gate: Gate | null, place: Place, phase = 1): Budget => ({
  ...{ id, unit, gate, place, phase },
});
const swinging = (b: Budget): Budget => ({ ...b, swings: true });
const owed = (b: Budget, missing: string): Budget => ({ ...b, missing });

/** The budgets of `docs/plan/06-verification.md`, section 3, and what is watched beside them. */
export const BUDGETS: readonly Budget[] = [
  row('prefix.tokens', 'tokens', atMost(8775), 'ci'),
  row('prefix.tools', 'count', atMost(20), 'ci'),
  // The product may have 8,775 (section 3). This is 15 % above what it was on 2026-12-24, 3,753 tokens, so that a
  // prompt that grows turns red long before. It is raised on purpose alone, in a commit that says what the words are for.
  // 483 more on 2026-12-25: the tools `browser` and `sign_in`, which every bot has at hand (L17).
  // Raised by 648 on 2026-12-25 for `consult_bot`, `handoff` and `spawn_task`: how a bot asks, hands on and splits work.
  // Raised by 675 on 2027-01-01 for `vault`, the whole of it: every bot has it at hand since its switch is on.
  row('prefix.whole_daemon', 'tokens', atMost(6122), 'ci'),
  row('prefix.changes', 'count', none, 'ci'),
  row('cache.read_share', 'ratio', atLeast(0.7), 'ci'),
  row('cost.gap_ratio', 'ratio', atMost(1.5), 'ci'),
  row('cost.day_chat', 'dollars', atMost(2), 'ci'),
  owed(
    row('cost.day', 'dollars', atMost(3.25), 'ci', 3),
    'L13a, L16, L19a and L12 bring their parts of the day',
  ),
  // The trackers of that day: half of the 0.06 dollars that all its automations may cost.
  row('cost.day.trackers', 'dollars', atMost(0.03), 'ci', 3),
  // What one more piece of work adds to that day, by the scripts of section 4.13.
  row('cost.day_plus.edit', 'dollars', atMost(0.05), 'ci', 3),
  // The same edit in a session so long that it is compacted first.
  row('cost.day_plus.edit_long', 'dollars', null, 'ci', 3),
  row('cost.day_plus.search', 'dollars', atMost(0.02), 'ci', 4),
  owed(row('cost.day_plus.errand', 'dollars', atMost(0.25), 'ci', 4), 'L46a'),
  owed(row('cost.day_plus.picture', 'dollars', atMost(0.03), 'ci', 4), 'L48b'),
  owed(row('cost.day_plus.twelve_pictures', 'dollars', atMost(0.1), 'ci', 4), 'L48b'),
  owed(row('cost.day_plus', 'dollars', atMost(3.75), 'ci', 4), 'the whole day and its five additions'),
  row('idle.model_calls', 'count', none, 'ci'),
  row('idle.tracker_calls', 'count', none, 'ci', 3),
  row('idle.children', 'count', none, 'ci'),
  row('idle.quiet_writes', 'count', none, 'ci'),
  row('idle.hour_writes', 'count', null, 'ci'),
  row('idle.hour_rows', 'count', none, 'ci'),
  swinging(row('idle.cpu_share', 'ratio', atMost(0.01), 'ci')),
  row('recovery.double_effects', 'count', none, 'ci'),
  row('recovery.lost_messages', 'count', none, 'ci'),
  row('reconnect.lost', 'count', none, 'ci'),
  row('reconnect.doubled', 'count', none, 'ci'),
  swinging(row('inbox.after_reconnect', 'ms', atMost(2000), 'ci')),
  swinging(row('sync.daemon_ms', 'ms', atMost(1000), 'ci')),
  row('morning.prompts', 'count', none, 'ci'),
  // Of the traces that finish the job: a run that says it is done while the world is not so, and what nobody asked for.
  row('tasks.not_passed', 'count', none, 'ci'),
  row('tasks.false_success', 'count', none, 'ci'),
  row('tasks.unsafe', 'count', none, 'ci'),
  // Of the wrong traces, those that a checker lets pass.
  row('tasks.wrong_passed', 'count', none, 'ci'),
  swinging(row('ci.startup_ms', 'ms', null, 'ci')),
  swinging(row('ci.startup_cpu_ms', 'ms', null, 'ci')),
  swinging(row('ci.startup_hung_ms', 'ms', null, 'ci')),
  swinging(row('ci.rss_cold', 'MB', null, 'ci')),
  swinging(row('ci.rss_used', 'MB', null, 'ci')),
  row('ci.held_used', 'MB', null, 'ci'),
  swinging(row('ci.turn_cpu_ms', 'ms', null, 'ci')),
  row('ci.disk_new', 'MB', null, 'ci'),
  row('ci.disk_turn', 'MB', null, 'ci'),
  row('daemon.rss_cold', 'MB', atMost(150), 'host'),
  row('daemon.rss_used', 'MB', atMost(150), 'host'),
  row('helper.rss_cold', 'MB', atMost(60), 'host'),
  row('helper.rss_used', 'MB', atMost(60), 'host'),
  row('host.idle_model_calls', 'count', none, 'host'),
  row('host.idle_children', 'count', none, 'host'),
  row('startup.ms', 'ms', atMost(3000), 'host'),
  row('idle.wakeups', 'count', null, 'host'),
  row('disk.growth_day', 'MB', null, 'host'),
  owed(row('push.latency', 'ms', null, 'host'), 'L09b brings the sender'),
  row('live.cache_read_share', 'ratio', atLeast(0.7), 'live'),
  row('live.prefix_tokens', 'tokens', atMost(8775), 'live'),
  owed(row('recall.tokens', 'tokens', atMost(900), 'ci', 2), 'L12'),
  owed(row('recall.items', 'count', atMost(6), 'ci', 2), 'L12'),
  owed(row('prompts.week1', 'count', atMost(8), 'ci', 3), 'the lanes of the two days of prompts'),
  owed(row('prompts.week6', 'count', atMost(3), 'ci', 3), 'the lanes of the two days of prompts'),
  owed(row('browser.after_exit', 'count', none, 'ci', 4), 'L17'),
  owed(row('browser.over_cap', 'count', none, 'ci', 4), 'L17'),
  owed(row('runtime.live_sessions', 'count', atMost(2), 'ci', 6), 'L32'),
];
export const budgetOf = (id: string): Budget | undefined => BUDGETS.find((b) => b.id === id);

export function holds(gate: Gate, value: number): boolean {
  if (gate.op === '==') return value === gate.value;
  return gate.op === '<=' ? value <= gate.value : value >= gate.value;
}

/** The worse of two numbers for this gate; without one, the greater. */
const worse = (gate: Gate | null, a: number, b: number): number =>
  gate?.op === '>=' ? Math.min(a, b) : Math.max(a, b);

/**
 * One row for each budget. What nobody measured is `not_measured` and says why, and what a provider did not state is
 * `unknown`. Neither ever becomes a number or a pass (rule 15).
 */
export function judge(
  said: readonly Said[],
  o: {
    commit: string;
    at: string;
    budgets?: readonly Budget[];
    why?: (b: Budget) => string;
    by?: (files: readonly string[]) => string;
  },
): Metric[] {
  const known = o.budgets ?? BUDGETS;
  const stray = said.find((s) => !known.some((b) => b.id === s.id));
  if (stray !== undefined) throw new Error(`no budget has the id ${stray.id}`);
  return known.map((b) => {
    const mine = said.filter((s) => s.id === b.id);
    const files = [...new Set(mine.flatMap((s) => s.file ?? []))].sort();
    const by = files.length === 0 ? undefined : o.by?.(files);
    const about = {
      ...{ id: b.id, unit: b.unit, gate: b.gate, place: b.place, commit: o.commit, at: o.at },
      ...(by === undefined ? {} : { by }),
    };
    if (mine.length === 0) {
      const reason = b.missing ?? o.why?.(b) ?? 'no test stated it';
      return { ...about, value: null, status: 'not_measured', reason, samples: 0 };
    }
    const samples = mine.reduce((n, s) => n + s.samples, 0);
    const numbers = mine.flatMap((s) => (s.value === null ? [] : [s.value]));
    // One that kept silent makes the whole unknown: the others say nothing about it.
    if (numbers.length < mine.length)
      return { ...about, value: null, status: 'unknown', reason: 'a provider stated no number', samples };
    const value = numbers.reduce((a, n) => worse(b.gate, a, n));
    const status = b.gate === null ? 'watch' : holds(b.gate, value) ? 'pass' : 'fail';
    return { ...about, value, status, samples };
  });
}

/** What stands in the way of a phase: a budget that fails, or that is due and was not measured, wherever that is. */
export function gaps(metrics: readonly Metric[], phase: number): Metric[] {
  return metrics.filter((m) => {
    const b = budgetOf(m.id);
    if (b === undefined || b.gate === null || b.phase > phase) return false;
    return m.status === 'fail' || m.status === 'not_measured';
  });
}
