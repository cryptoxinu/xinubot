import type { Labels } from '@xinu/proto';
import { leftToday } from '../engine/budget.ts';
import type { Asked } from '../engine/plans-asked.ts';
import { type Reader, findRun, isOwnersTurn } from '../engine/rows.ts';
import type { Run } from '../engine/types.ts';
import { ofTree, spent } from '../engine/usage.ts';
import { givesTo } from '../models/entry.ts';
import type { KnownKind, ModelFacts } from '../models/facts.ts';
import { byVersion } from '../models/families.ts';
import { endOf, planDoors, roomNow } from '../models/plan-door.ts';
import { CLAUDE_PROXY, accountGroup, switchPolicy } from '../models/switch-policy.ts';
import type { ContextPolicy, ModelControl, ModelRef, ProfileState } from '../models/types.ts';
import { STRENGTHS, type Strength } from '../models/vendor-list.ts';
import { itemsInForce, runLimit } from '../policy/signed-items.ts';
import type { Clock } from '../ports.ts';
import { type SaidTo, saidTo } from '../runtime/input.ts';
import { contextPolicy } from '../runtime/provider-check.ts';
import { askedBy } from '../runtime/same-account.ts';
import type { AnsweredBy } from '../store/messages.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import { accountsBefore } from './accounts-before.ts';
import { NOTHING_SAID, askOf } from './ask.ts';
import { type Candidate, type Facts, type Out, type WorkKind, weaker } from './automatic.ts';
import { type Bounds, type Today, familyId, readBounds, todayOf } from './bounds.ts';
import { labelsOf } from './check.ts';
import { sameModel, sameRef } from './labels.ts';
import type { Need } from './only.ts';
import type { Role, Where } from './types.ts';

export interface FactsParts {
  clock: Clock;
  control: () => ModelControl | null;
  facts: () => ModelFacts | null;
  /** Whether the owner's signed leave could let this run draw on a plan (R-637). The one place that decides is asked
   * through `PlanLeaves.look`; without it no run but an attended owner's own may use a plan. */
  leaveCovers?: (r: Reader, run: { id: string; attended: boolean }) => boolean;
  /** Whether a model has a value of the vault in its memory in this talk (R-728). */
  isVaultRead?: (threadId: string) => boolean;
}
/** All that the choice for one run rests on. */
export interface Seen {
  facts: Facts;
  candidates: Candidate[];
  known: KnownKind[];
  bounds: Bounds;
  today: Today;
  /** Whether this work may draw on a plan at all (R-637). */
  mayUsePlans: boolean;
  /** There were candidates, and none of them can do this, which the answer needs. So there are none. */
  lacks?: Need;
}
/** What is asked of the candidates of one choice. */
export interface Wanted {
  /** Only these. */
  among?: (c: Candidate) => boolean;
  /** The one sign-in that the owner means. It stands in for no other one of its company, so none bars it (R-148). */
  account?: string;
  /** Only those that see pictures. */
  seesPictures?: boolean;
  /** The bot is to be sparing: whoever is taken has to be able to do the work, as it was chosen for no other reason. */
  isEfficient?: boolean;
  /** Whether another model can look at pictures in a talk that holds this, so that whoever answers need not see them. */
  hasEyes?: (policy: ContextPolicy) => boolean;
  /** Of the messages that wait, those that this answer is not for. */
  later?: readonly string[];
}

const strengthIn = (v: unknown): Strength | undefined => STRENGTHS.find((s) => s === v);

/** Reads what Automatic decides by. Nothing of it is a model's word, and nothing of it is asked of one. */
export function gather(r: Reader, o: FactsParts, role: Role, w: Where, wanted: Wanted = {}): Seen | null {
  const [control, facts] = [o.control(), o.facts()];
  if (control === null || facts === null) return null;
  const now = o.clock.now();
  const run = w.runId === undefined ? null : findRun(r, w.runId);
  const said: SaidTo =
    w.threadId === undefined
      ? { own: [], labels: NONE, hasPicture: false }
      : saidTo(r, w.threadId, w.runId, wanted.later);
  const parent = run?.parentId === undefined ? null : findRun(r, run.parentId);
  const above = parent === null ? NONE : labelsOf(r, parent.threadId);
  const labels = unionLabels(unionLabels(labelsOf(r, w.threadId), said.labels), above);
  const policy = contextPolicy(labels, w.space);
  const [bounds, known] = [readBounds(r), facts.all()];
  const today = todayOf(r, bounds, now);
  const { alone } = w;
  const kind = kindOf(role, run, alone !== undefined);
  const limits = [
    // Less what other work keeps for itself: a choice that counts on that would be refused.
    ...(today.dayLimit === null ? [] : [leftToday(r, run, now)]),
    ...(run === null || run.budgetMicro === 0 ? [] : [runLimit(r, run) - spent(r, ofTree(run.id))]),
    ...(alone === undefined || alone.budgetMicro === 0 ? [] : [alone.budgetMicro]),
  ];
  const isOwners = alone === undefined && (run === null || isOwnersTurn(run));
  const mayUsePlans =
    alone?.plans === true ||
    (kind === 'talk' && isOwners) ||
    (run !== null && (o.leaveCovers?.(r, { id: run.id, attended: run.attended }) ?? false));
  const candidates = candidatesOf(r, {
    ...{ control, facts, known, bounds, policy, space: w.space, mayUsePlans, now },
    ...(wanted.account === undefined ? {} : { account: wanted.account }),
    asked: run === null ? [] : askedBy(r, run.id),
    wantsPictures: said.hasPicture || wanted.seesPictures === true,
  }).filter((c) => wanted.among?.(c) ?? true);
  const last = kind === 'talk' ? lastIn(r, w.threadId, known) : null;
  // A preference for the proxy group follows a manual account change. Do not rewrite the identity of a
  // previous answer: the boundary for text from outside is still the address that received it.
  const proxy = bounds.firstPlans[CLAUDE_PROXY];
  const prefers = (id: string | null): boolean =>
    known.some((k) => k.vendor.claudeProxy === true && k.vendor.id === id);
  const preferred = candidates.find((c) => c.ref.profile === proxy?.account && c.isBarred !== true);
  const switched = proxy !== undefined && last !== null && proxy.at > last.at && prefers(last.vendor);
  const askFirst =
    preferred !== undefined && (prefers(bounds.askFirst) || (bounds.askFirst === null && switched))
      ? preferred.vendor
      : bounds.askFirst;
  const isEfficient = wanted.isEfficient === true;
  const fit = fitting(candidates, {
    ...{ control, known },
    needsEyes:
      wanted.seesPictures === true || (isEfficient && said.hasPicture && wanted.hasEyes?.(policy) !== true),
    needsVault: isEfficient && w.threadId !== undefined && o.isVaultRead?.(w.threadId) === true,
    tokens: isEfficient ? (last?.tokens ?? 0) : 0,
  });
  return {
    ...{ known, bounds: { ...bounds, askFirst }, today, mayUsePlans },
    ...fit,
    facts: {
      ...{ kind, now, isTainted: labels.untrusted, isCareful: today.isCareful },
      ...(isEfficient ? { isEfficient: true } : {}),
      ask: isOwners ? askOf(said.own) : NOTHING_SAID,
      ...(run?.strength === undefined ? {} : { wish: run.strength }),
      last,
      ...(parent === null || kind !== 'part' ? {} : { above: aboveOf(r, parent, above, known) }),
      leftMicro: limits.length === 0 ? null : Math.max(0, Math.min(...limits)),
    },
  };
}

function kindOf(role: Role, run: Run | null, isAlone: boolean): WorkKind {
  if (role === 'background') return 'background';
  if (role === 'write_out') return 'write_out';
  if (run === null) return isAlone ? 'automation' : 'talk';
  if (run.automation !== undefined) return 'automation';
  if (run.link === 'spawn' || run.link === 'consult' || run.link === 'handoff') return 'part';
  // The news of a part that has ended goes into the talk, and is told there.
  return run.link !== undefined || run.source === 'owner' ? 'talk' : 'automation';
}

/** Who answered last in the talk. How hard the work was is known only of an answer of Automatic's own. */
function lastIn(r: Reader, threadId: string | undefined, known: readonly KnownKind[]): Facts['last'] {
  if (threadId === undefined) return null;
  const row = r
    .prepare(
      `SELECT answered_by, created_at FROM messages WHERE thread_id = ? AND role = 'bot' AND answered_by IS NOT NULL
       ORDER BY n DESC LIMIT 1`,
    )
    .get([threadId]);
  if (row === undefined) return null;
  const { provider, model, profile, work } = JSON.parse(String(row['answered_by'])) as AnsweredBy;
  const ref = { provider, model, ...(profile === undefined ? {} : { profile }) };
  const vendor = known.find((k) => sameRef(k.ref, ref))?.vendor.id ?? provider;
  const read = r
    .prepare(
      `SELECT u.input + u.cached_read + u.cache_write + u.output AS n
       FROM usage u JOIN steps s ON s.id = u.step_id JOIN runs x ON x.id = u.run_id
       WHERE x.thread_id = ? AND s.session_id IS NOT NULL ORDER BY u.created_at DESC, u.id DESC LIMIT 1`,
    )
    .get([threadId]);
  return {
    ...{ ref, vendor, strength: strengthIn(work) ?? 'middle', at: Number(row['created_at']) },
    tokens: Number(read?.['n'] ?? 0),
  };
}

/** What the run that hands a part on has itself, and so may ask for. */
function aboveOf(
  r: Reader,
  parent: Run,
  labels: Labels,
  known: readonly KnownKind[],
): NonNullable<Facts['above']> {
  const own: Strength = parent.tier === 'background' ? 'small' : (parent.strength ?? 'middle');
  const mayHave = isOwnersTurn(parent) && !labels.untrusted ? 'strong' : own;
  const row = r
    .prepare(
      `SELECT provider, model, profile FROM usage WHERE run_id = ? AND output > 0
       ORDER BY created_at DESC, id DESC LIMIT 1`,
    )
    .get([parent.id]);
  const by = known.find(
    ({ ref }) =>
      row !== undefined &&
      sameModel(ref, { provider: String(row['provider']), model: String(row['model']) }) &&
      (row['profile'] === null || ref.profile === row['profile']),
  );
  return {
    ...{ mayHave, strength: weaker(by?.strength ?? own, 'strong') },
    ...{ vendor: by?.vendor.id ?? '', price: by?.price ?? null },
  };
}

const sees = (known: readonly KnownKind[], ref: ModelRef): boolean =>
  known.find((k) => sameRef(k.ref, ref))?.info.capabilities.includes('images') === true;

/** What the next answer adds to what a talk holds already. */
const ROOM = 1.5;
/**
 * Those that can do what this talk needs: see its picture, have the value of the vault that it goes on with, and read all
 * of it. When none of them can, there is nobody, and `lacks` says for want of what: a model that cannot do the work is no
 * answer to that.
 */
function fitting(
  all: readonly Candidate[],
  o: {
    control: ModelControl;
    known: readonly KnownKind[];
    needsEyes: boolean;
    needsVault: boolean;
    tokens: number;
  },
): Pick<Seen, 'candidates' | 'lacks'> {
  const { control, known, tokens } = o;
  const holds = ({ ref }: Candidate): number =>
    known.find((k) => sameRef(k.ref, ref))?.info.contextTokens ?? 0;
  const getsVault = ({ ref }: Candidate): boolean => {
    const runtime = control.runtimeOf(ref);
    return runtime === null || planDoors.get(runtime)?.isWithoutVault !== true;
  };
  const among: Readonly<Record<Need, (x: Candidate[]) => Candidate[]>> = {
    picture: (x) => (o.needsEyes ? x.filter((c) => sees(known, c.ref)) : x),
    vault: (x) => (o.needsVault ? x.filter(getsVault) : x),
    // With none that has room for the next answer too, one that holds the talk shortens it first.
    length: (x) => {
      const roomy = x.filter((c) => holds(c) >= tokens * ROOM);
      return roomy.length > 0 ? roomy : x.filter((c) => holds(c) >= tokens);
    },
  };
  let left = [...all];
  for (const need of ['picture', 'vault', 'length'] as const) {
    const fit = among[need](left);
    if (fit.length === 0 && left.length > 0) return { candidates: [], lacks: need };
    left = fit;
  }
  return { candidates: left };
}

/** What Automatic may take here, the preferred of each strength first, each with what stands in its way now. */
export function candidatesOf(
  r: Reader,
  o: {
    control: ModelControl;
    facts: ModelFacts;
    known: readonly KnownKind[];
    bounds: Bounds;
    policy: ContextPolicy;
    space: string;
    mayUsePlans: boolean;
    wantsPictures: boolean;
    /** The sign-ins that the run has asked already, the last one first. */
    asked?: readonly Asked[];
    /** Only this sign-in is meant, and it takes over from nobody. */
    account?: string;
    now: number;
  },
): Candidate[] {
  const { control, facts, known, bounds, policy, space } = o;
  const inBounds = known.filter(
    (k) =>
      k.strength !== null &&
      !bounds.off.has(familyId(k)) &&
      (!k.isPlan || o.mayUsePlans) &&
      (k.strength !== 'top' || facts.standing(k.ref, space).forAutomatic),
  );
  const open = inBounds.flatMap((k) => {
    const door = planOut(control, k, o.now);
    if (door === 'gone') return [];
    const out = control.choices([k.ref], policy)[0]?.skipped ?? door;
    return NEVER.has(out?.why ?? '') ? [] : [{ k, out }];
  });
  const ends = control.profiles();
  const endAt = (ref: ModelRef): ProfileState | undefined => ends.find((p) => p.profile === ref.profile);
  // Another key of a limit that is reached would go around it.
  const held = open.filter((x) => x.out !== null).map((x) => x.k.ref);
  const free = open.filter((x) => x.out === null).map((x) => x.k.ref);
  const barred = control.choices([...held, ...free], policy).filter((c) => c.skipped?.why === 'limit');
  const fullPlans = open.flatMap(({ k, out }) =>
    k.isPlan && out?.why === 'quota' ? (endAt(k.ref) ?? []) : [],
  );
  /** What the limit of another sign-in says of this one. Of two plans of one company `accountsBefore` says it. */
  const limitOf = ({ ref }: KnownKind): Out | null => {
    const to = endAt(ref);
    if (to === undefined) return null;
    const group = accountGroup(to);
    const isOfOne = (p: ProfileState | undefined): boolean =>
      group !== undefined && p !== undefined && accountGroup(p) === group;
    const found = barred.find((c) => sameRef(c.ref, ref));
    const others = held.filter((x) => !isOfOne(endAt(x)));
    const no =
      found === undefined || group === undefined ? found : control.choices([...others, ref], policy).at(-1);
    if (no?.skipped?.why === 'limit') return no.skipped;
    return fullPlans.some(
      (p) =>
        !isOfOne(p) && switchPolicy(endOf(p), endOf(to), 'limit', bounds.switching).policy !== 'automatic',
    )
      ? { why: 'limit', detail: 'it draws on a limit that is reached' }
      : null;
  };
  const entries = itemsInForce(r, 'provider_entry').filter((i) => i.key.startsWith(`${space}/`));
  const since = new Map(
    entries
      .toSorted((a, b) => a.since - b.since || (a.id < b.id ? -1 : 1))
      .map((i, n) => [i.key.slice(space.length + 1), n]),
  );
  const whyNot = accountsBefore({
    ...{ control, policy, bounds, now: o.now, asked: o.asked ?? [] },
    place: (p) => since.get(p.provider) ?? since.size,
    isOfSpace: (p) =>
      (o.account === undefined || p.profile === o.account) &&
      entries.some(
        (i) =>
          i.key === `${space}/${p.provider}` &&
          (space === 'personal' || i.trust === 'in_force') &&
          givesTo(i.value, space, p.profile),
      ),
  });
  const sinceOf = (k: KnownKind): number => since.get(k.ref.provider) ?? since.size;
  const isFirst = ({ ref }: KnownKind): boolean => {
    const p = endAt(ref);
    const group = p === undefined ? undefined : accountGroup(p);
    return group !== undefined && bounds.firstPlans[group]?.account === ref.profile;
  };
  // A preferred account stands just before its siblings without moving any other company.
  const siblings = (a: KnownKind, b: KnownKind): boolean =>
    a.vendor.claudeProxy === true
      ? b.vendor.claudeProxy === true
      : a.isPlan === b.isPlan && a.vendor.id === b.vendor.id;
  const of = (k: KnownKind): number => {
    if (!isFirst(k)) return sinceOf(k);
    return Math.min(...open.filter((x) => siblings(k, x.k)).map((x) => sinceOf(x.k))) - 0.5;
  };
  const pictures = (k: KnownKind): number =>
    o.wantsPictures && !k.info.capabilities.includes('images') ? 1 : 0;
  const order = open.toSorted(
    ({ k: a }, { k: b }) =>
      pictures(a) - pictures(b) ||
      Number(b.isPlan) - Number(a.isPlan) ||
      of(a) - of(b) ||
      Number(a.family === null) - Number(b.family === null) ||
      (a.vendor.hasFamilies ? byVersion(a.ref.model, b.ref.model) : byPrice(a, b)) ||
      (a.ref.model < b.ref.model ? -1 : 1),
  );
  // Of a family only the newest: an older one is never better, and the owner can still choose it.
  const newest = order.filter(
    ({ k }, i) =>
      k.family === null ||
      order.findIndex(({ k: x }) => x.ref.profile === k.ref.profile && x.family === k.family) === i,
  );
  return newest.map(({ k, out }): Candidate => {
    const no = whyNot(k.ref);
    return {
      ...{ ref: k.ref, vendor: k.vendor.id, strength: k.strength ?? 'top', isPlan: k.isPlan, price: k.price },
      out: out ?? no ?? limitOf(k),
      ...(no === null ? {} : { isBarred: true as const }),
    };
  });
}
/** What does not pass by itself, or is no model to talk with. */
const NEVER: ReadonlySet<string> = new Set(['policy', 'paused', 'model', 'price', 'unsupported']);

/** The cheaper first of the small ones, the dearer first of the others. */
function byPrice(a: KnownKind, b: KnownKind): number {
  const d = (a.price?.output ?? 0) - (b.price?.output ?? 0);
  return a.strength === 'small' ? d : -d;
}

/** What the door of a plan says: only one that is open is used, and one that is full is told of. */
export function planOut(control: ModelControl, k: KnownKind, at: number): Out | null | 'gone' {
  const runtime = k.isPlan ? control.runtimeOf(k.ref) : null;
  if (!k.isPlan) return null;
  const door = runtime === null ? undefined : planDoors.get(runtime);
  const profile = k.ref.profile ?? '';
  if (door?.program().step !== 'ready') return 'gone';
  const now = door.signIn(profile);
  if (now.step === 'lost') return { why: 'auth', detail: 'it needs a new sign-in' };
  if (now.step !== 'signed_in') return 'gone';
  const room = roomNow(door, profile, at);
  if (room === null || room.usedPct < 100) return null;
  const until = room.fullAgainAt === undefined ? {} : { until: room.fullAgainAt };
  return { why: 'quota', detail: 'its limit is used up', ...until };
}
