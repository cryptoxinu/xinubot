import type {
  AutomaticFamily,
  AutomaticState,
  ModelPickerAnswer,
  PickerGroup,
  PickerModel,
  PickerModelNot,
} from '@xinu/proto';
import type { Roster } from '../bots/roster.ts';
import type { Reader } from '../engine/rows.ts';
import { ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import type { KnownKind, ModelFacts, PerMillion, Standing } from '../models/facts.ts';
import { byVersion } from '../models/families.ts';
import { EXTRA_USE_OPEN, NOT_IN_PLAN } from '../models/plan-door.ts';
import { CLAUDE_PROXY, canSwitch } from '../models/switch-policy.ts';
import type { ContextPolicy, ModelControl, Skipped } from '../models/types.ts';
import { STRENGTHS, type Strength } from '../models/vendor-list.ts';
import type { Clock } from '../ports.ts';
import { contextPolicy } from '../runtime/provider-check.ts';
import type { Tx } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import { agentsOf, botAgent } from './agents.ts';
import { NOTHING_SAID, type AskSize } from './ask.ts';
import { USUAL, decide } from './automatic.ts';
import { gather, planOut } from './automatic-facts.ts';
import { PLAIN, outWords, shownName } from './automatic-words.ts';
import { type BoundsChange, changeBounds, familyId, readBounds, todayOf } from './bounds.ts';
import { policyAt } from './check.ts';
import { sameRef, signInNames, speaksFor } from './labels.ts';
import { isWithin } from './only.ts';
import type { Resolver } from './resolver.ts';
import { type Resolved, type Where, meant } from './types.ts';

export interface PickerParts {
  clock: Clock;
  control: () => ModelControl;
  facts: () => ModelFacts;
  resolver: Resolver;
  roster: () => Roster | null;
}

/** The groups that stand first, in this order; the others follow by their names. */
const FIRST: readonly string[] = ['claude', 'openai', 'ambient'];
const capital = (s: string): string => s.replace(/^./, (c) => c.toUpperCase());
const rank = (s: Strength | null): number => (s === null ? -1 : STRENGTHS.indexOf(s));
/** Micro-dollars for a usual answer. Undefined: nothing is paid by the answer, or nobody knows. */
const usual = (p: PerMillion | null): number | undefined =>
  p === null ? undefined : Math.round((USUAL.input * p.input + USUAL.output * p.output) / 1_000_000);

/** All that the picker shows for one place. */
export function pickerOf(r: Reader, o: PickerParts, where: Where): ModelPickerAnswer {
  const policy = policyAt(r, where);
  const resolved = o.resolver.resolve(r, 'talk', where, { policy });
  const known = o.facts().all();
  return {
    now: nowWords(resolved, known),
    space: where.space,
    automatic: automaticOf(r, o, where, resolved.mode === 'automatic'),
    groups: groupsOf(r, o, { known, resolved, policy, space: where.space }),
    agents: agentsOf(r, o, where.space),
    ...(where.bot === undefined ? {} : { agent: botAgent(r, o, where.bot) }),
  };
}

/** Before anything is asked, "it is an ordinary question" would speak of a question that nobody has put yet. */
const nowWords = (a: Resolved, known: readonly KnownKind[]): string =>
  a.automatic?.because === PLAIN && a.now !== undefined
    ? `${a.mode === 'automatic' ? 'Automatic takes' : 'This bot takes'} ${shownName(known, a.now)} for an ordinary question.`
    : a.why;

function groupsOf(
  r: Reader,
  o: PickerParts,
  x: { known: readonly KnownKind[]; resolved: Resolved; policy: ContextPolicy; space: string },
): PickerGroup[] {
  const { known, resolved, policy, space } = x;
  const names = signInNames(r);
  const time = { now: o.clock.now(), zone: ownerZone(r) };
  const modelOf = (k: KnownKind, group: readonly KnownKind[]): PickerModel => {
    const answerMicro = usual(k.price);
    const efforts = k.info.efforts.filter((e) => e !== 'minimal');
    const isChosen = meant(resolved).some((c) => speaksFor(c, k.ref));
    const isOneOfSeveral = group.some((b) => b !== k && b.ref.model === k.ref.model);
    const showName = isOneOfSeveral || k.vendor.claudeProxy === true;
    const signIn = showName && k.ref.profile !== undefined ? names.get(k.ref.profile) : undefined;
    const skippedAs = (as: ContextPolicy) => o.control().choices([k.ref], as)[0]?.skipped;
    const skipped = skippedAs(policy);
    const not = notNow({
      skipped,
      isForContent: skipped?.why === 'policy' && skippedAs(contextPolicy(NONE, space))?.why !== 'policy',
      plan: planOut(o.control(), k, o.clock.now()),
      standing: o.facts().standing(k.ref, space),
      space,
      time,
    });
    return {
      ...{ ref: k.ref, name: k.name, paid: k.isPlan ? 'plan' : 'use' },
      ...(k.goodFor === null ? {} : { goodFor: k.goodFor }),
      ...(k.strength === null ? {} : { strength: k.strength }),
      ...(signIn === undefined ? {} : { signIn }),
      ...(answerMicro === undefined ? {} : { answerMicro }),
      isNewest: isNewest(k, group),
      // Of a list that is asked in turn the first is the choice, and the others stand in for it.
      isChosen,
      ...(efforts.length > 0 ? { efforts } : {}),
      ...(isChosen && resolved.effort !== undefined && efforts.includes(resolved.effort)
        ? { effort: resolved.effort }
        : {}),
      answersNow: resolved.now !== undefined && sameRef(resolved.now, k.ref),
      seesPictures: k.info.capabilities.includes('images'),
      ...(not === null ? {} : { not }),
    };
  };
  const place = (v: string): number => (FIRST.includes(v) ? FIRST.indexOf(v) : FIRST.length);
  const proxy = known.find((k) => k.vendor.claudeProxy === true)?.vendor.id;
  const groups = Map.groupBy(known, (k) =>
    k.vendor.claudeProxy === true ? (proxy ?? k.vendor.id) : k.vendor.id,
  );
  return [...groups]
    .map(([vendor, kinds]) => {
      const own = kinds.toSorted(inOrder);
      const isPaid = (is: boolean): boolean => own.some((k) => k.isPlan === is);
      return {
        ...{ vendor, name: own[0]?.vendor.name ?? capital(vendor) },
        paid: [...(isPaid(true) ? (['plan'] as const) : []), ...(isPaid(false) ? (['use'] as const) : [])],
        models: own.map((k) => modelOf(k, own)),
      };
    })
    .toSorted((a, b) => place(a.vendor) - place(b.vendor) || a.name.localeCompare(b.name, 'en'));
}
/** The most able first, of those the newest, and what is on the plan before what is paid by use. */
const inOrder = (a: KnownKind, b: KnownKind): number =>
  rank(b.strength) - rank(a.strength) ||
  byVersion(a.ref.model, b.ref.model) ||
  Number(b.isPlan) - Number(a.isPlan) ||
  (a.name < b.name ? -1 : 1);
const isNewest = (k: KnownKind, all: readonly KnownKind[]): boolean =>
  k.family === null ||
  !all.some(
    (x) =>
      x.family === k.family && x.ref.profile === k.ref.profile && byVersion(x.ref.model, k.ref.model) < 0,
  );

/** Why the yes for every model of the sign-in does not cover this one, and what helps. */
const UNCOVERED: Readonly<Record<NonNullable<Standing['why']>, PickerModelNot>> = {
  no_yes: { text: '', help: 'allow' },
  odd_name: { text: 'Its name has characters that no model needs' },
  other_place: { text: 'Its sign-in leads to another place than the one that you allowed', help: 'allow' },
  top: { text: 'One of the most expensive, so you allow it by itself', help: 'allow' },
  price_unknown: { text: 'Its price is not known', help: 'price' },
  dearer: { text: 'It costs more than you allowed for every model', help: 'allow' },
  once_dearer: { text: 'It has cost more than you allowed for every model', help: 'allow' },
  own_terms: { text: 'Its conditions can differ from those of the others', help: 'allow' },
};

function notNow(o: {
  skipped: Skipped | undefined;
  /** The space may use it, and what is in this chat may not go there. */
  isForContent: boolean;
  plan: ReturnType<typeof planOut>;
  standing: Standing;
  space: string;
  time: { now: number; zone: string };
}): PickerModelNot | null {
  const { skipped, plan, standing, space, time } = o;
  if (skipped?.detail === EXTRA_USE_OPEN) return { text: capital(EXTRA_USE_OPEN), help: 'allow' };
  if (o.isForContent) return { text: 'What is in this chat may not go to it' };
  if (skipped?.why === 'policy') {
    if (skipped.detail.includes('listens on a port of this Mac'))
      return { text: 'It answers on an open port of this Mac, so it gets public things only' };
    const why = standing.yes === null ? UNCOVERED[standing.why ?? 'no_yes'] : UNCOVERED.no_yes;
    return why.text === '' ? { ...why, text: `${capital(space)} may not use it yet` } : why;
  }
  if (skipped?.why === 'price') return UNCOVERED.price_unknown;
  if (plan === 'gone') return { text: 'Needs you to sign in', help: 'sign_in' };
  const out = skipped ?? plan;
  if (out === null) return null;
  if (out.why === 'model' && out.detail === NOT_IN_PLAN) return { text: capital(NOT_IN_PLAN) };
  if (out.why === 'auth') return { text: 'Needs you to sign in again', help: 'sign_in' };
  return {
    text: capital(outWords(out, time)),
    ...(out.until === undefined ? {} : { until: out.until }),
  };
}

/** Automatic, what it would take, and what holds it, as the owner's screen for its bounds shows it. */
export function automaticOf(r: Reader, o: PickerParts, where: Where, isChosen: boolean): AutomaticState {
  const bounds = readBounds(r);
  const today = todayOf(r, bounds, o.clock.now());
  return {
    ...{ isChosen, words: wordsOf(r, o, where), families: familiesOf(r, o, where.space) },
    ...(bounds.askFirst === null ? {} : { askFirst: bounds.askFirst }),
    ...(today.carefulFrom === null ? {} : { carefulFromMicro: today.carefulFrom }),
    ...(today.dayLimit === null ? {} : { dayLimitMicro: today.dayLimit }),
    ...{ carefulIsPreset: today.isPreset, isCareful: today.isCareful, strongToday: today.isLifted },
    switching: bounds.switching,
  };
}

/** Which model small, ordinary and hard things go to here, by the rule itself and not by a second one. */
function wordsOf(r: Reader, o: PickerParts, where: Where): string {
  const { only, efficient } = o.resolver.routing(r, where.bot);
  const seen = gather(r, o, 'talk', where, efficient === true ? { isEfficient: true } : {});
  // For a bot that is kept to an agent only its models are any of the rule's.
  const pool = (seen?.candidates ?? []).filter((c) => only === undefined || isWithin(only, c.ref));
  const first = (size: AskSize): string | null => {
    if (seen === null) return null;
    // Who answered last here is no part of the rule.
    const facts = { ...seen.facts, last: null, ask: { ...NOTHING_SAID, size } };
    const ref = decide(facts, pool, seen.bounds.askFirst)?.chain[0];
    return ref === undefined ? null : shownName(seen.known, ref);
  };
  const [small, middle, strong] = [first('light'), first('plain'), first('hard')];
  if (small === null || middle === null || strong === null)
    return 'No models are available to Automatic here.';
  if (small === middle && middle === strong) return `Everything goes to ${small}.`;
  if (small === middle) return `Small and ordinary things go to ${small}, hard ones to ${strong}.`;
  if (middle === strong) return `Small things go to ${small}, all others to ${strong}.`;
  return `Small things go to ${small}, ordinary ones to ${middle}, hard ones to ${strong}.`;
}

/** What Automatic may take or not. One that the space may not use at all is none of its affairs, but for the dearest. */
function familiesOf(r: Reader, o: PickerParts, space: string): AutomaticFamily[] {
  const { off } = readBounds(r);
  const facts = o.facts();
  const all = facts.all().toSorted(inOrder);
  return [...new Set(all.map(familyId))].flatMap((id): AutomaticFamily[] => {
    const standings = all
      .filter((k) => familyId(k) === id && k.strength !== null)
      .map((k) => ({ k, isTop: k.strength === 'top', ...facts.standing(k.ref, space) }));
    const row = (k: KnownKind, more: Pick<AutomaticFamily, 'id' | 'isOn' | 'needsSignature' | 'ref'>) => {
      const same = standings.filter((s) => s.k.ref.model === k.ref.model);
      const answerMicro = usual(same.find((s) => s.k.price !== null)?.k.price ?? null);
      return {
        ...{ vendor: k.vendor.id, name: k.name, strength: k.strength ?? 'top', ...more },
        ...(k.goodFor === null ? {} : { goodFor: k.goodFor }),
        ...(answerMicro === undefined ? {} : { answerMicro }),
      };
    };
    // The one that it takes: of the dearest class only what was signed for it by name.
    const taken = standings.find((s) => (s.isTop ? s.forAutomatic : s.yes !== null));
    const isOff = off.has(id);
    const newest = standings.find((s) => s.isTop);
    const rows =
      taken === undefined
        ? []
        : [
            row(taken.k, {
              ...{ id, isOn: !isOff, needsSignature: false },
              ...(taken.isTop ? { ref: taken.k.ref } : {}),
            }),
          ];
    const isAsked =
      newest !== undefined &&
      !newest.forAutomatic &&
      (taken === undefined || (!isOff && byVersion(newest.k.ref.model, taken.k.ref.model) < 0));
    if (!isAsked) return rows;
    // A later one of the dearest class needs its own signature, beside the one that has it already.
    const own = rows.length === 0 ? id : `${id}/${newest.k.ref.model}`;
    return [...rows, row(newest.k, { id: own, isOn: false, needsSignature: true, ref: newest.k.ref })];
  });
}

/** What an app asks for. `firstAccount`: the plan that is asked first at its company from now on. */
export type AskedBounds = Omit<BoundsChange, 'first'> & { firstAccount?: string };

/** Refuses what names nothing that is there: a switch that does nothing would look like one that works. */
export function setBounds(t: Tx, o: PickerParts, { firstAccount, ...c }: AskedBounds, by: string): void {
  const known = o.facts().all();
  const [ids, before] = [new Set(known.map(familyId)), readBounds(t).off];
  const stray = [...(c.on ?? []), ...(c.off ?? [])].find((id) => !ids.has(id) && !before.has(id));
  if (stray !== undefined)
    throw new XinuError('invalid_argument', `there is no such kind of model: ${stray}`, { field: 'off' });
  if (c.askFirst != null && !known.some((k) => k.vendor.id === c.askFirst))
    throw new XinuError('invalid_argument', 'no sign-in is at this company', { field: 'askFirst' });
  const first = firstAccount === undefined ? {} : { first: firstOf(o, firstAccount) };
  changeBounds(t, { ...c, ...first }, by, o.clock.now());
}
/** Only a switchable sign-in. Each space still decides which models it allows there. */
function firstOf(o: PickerParts, account: string): NonNullable<BoundsChange['first']> {
  const field = { field: 'firstAccount' };
  const p = o
    .control()
    .profiles()
    .find((x) => x.profile === account);
  if (p?.claudeProxy === true) {
    if (p.state !== 'ok' || !p.usable)
      throw new XinuError('conflict', 'this proxy account is unavailable', field);
    return { runtime: CLAUDE_PROXY, account };
  }
  if (p?.runtime === undefined) throw new XinuError('invalid_argument', 'there is no such plan', field);
  if (!canSwitch(p.runtime))
    throw new XinuError('unsupported', 'this company allows one plan, and no change between two', field);
  if (p.state === 'paused' || p.state === 'sign_in_lost')
    throw new XinuError('conflict', 'nobody can use this plan now: sign in first, or end its pause', field);
  return { runtime: p.runtime, account };
}
