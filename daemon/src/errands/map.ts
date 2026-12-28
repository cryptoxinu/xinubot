import type { ErrandFieldKind } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import type { FormFacts, FormField } from '../browser/types.ts';
import { plainWords } from '../browser/write-words.ts';
import { type About, classOf, obligationOf } from './controls.ts';
import { keptAlong, sealed } from './along.ts';
import { isEmptyValue } from './canonical.ts';
import type { Classed, Control, Field, KeptPage, PageMap } from './types.ts';
import { MOST_FIELDS } from './types.ts';
import { isNoChoice, isOptInLabel, isTermsLabel, stepIn, stepSaid, wantsAccount } from './words.ts';
import { insideQuotes } from '../policy/outside-name.ts';

const BY_TYPE: Readonly<Record<string, ErrandFieldKind>> = {
  ...{ email: 'email', tel: 'phone', url: 'url', number: 'number', range: 'number', date: 'date' },
  ...{ file: 'file', password: 'password', checkbox: 'check', text: 'text', '': 'text', search: 'text' },
  ...{ time: 'text', month: 'text', week: 'text', 'datetime-local': 'text' },
};
/** The forms in which a browser takes these from code. */
const PATTERNS: Readonly<Record<string, string>> = {
  time: '\\d{2}:\\d{2}(:\\d{2})?',
  month: '\\d{4}-\\d{2}',
  week: '\\d{4}-W\\d{2}',
  'datetime-local': '\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}',
};
const MB = 1024 ** 2;
/** Nobody but the owner puts one of these in, wherever it is asked for. */
const CARD = /^cc-/;
const isCode = (f: FormField): boolean => (f.token ?? '').split(/\s+/).includes('one-time-code');

function kindOf(f: FormField): ErrandFieldKind {
  if (isCode(f)) return 'code';
  if ((f.token ?? '').split(/\s+/).some((t) => CARD.test(t))) return 'unknown';
  if (f.tag === 'textarea') return 'long_text';
  if (f.tag === 'select') return f.takesSeveral === true ? 'multi_choice' : 'choice';
  // A box that the page draws is ticked by a click, as any other.
  if (f.inputType === 'checkbox') return 'check';
  // Everything that a page draws itself is worked by hand, with the gestures of rule 15.
  if (f.tag !== 'input') return 'unknown';
  return BY_TYPE[f.inputType ?? ''] ?? 'unknown';
}

/** The label as it counts: its case, its signs and the star of a field that must be filled in do not. */
export const plainLabel = (label: string): string => (plainWords(label) ?? [label]).join(' ');

interface Asked {
  field: FormField;
  /** The round buttons of one group are one question. */
  group: FormField[];
}
function questionsOf(fields: readonly FormField[]): Asked[] {
  const groups = new Map<string, Asked>();
  const all: Asked[] = [];
  for (const field of fields) {
    const there = field.group === undefined ? undefined : groups.get(field.group);
    if (there !== undefined) there.group.push(field);
    else {
      const one = { field, group: [field] };
      all.push(one);
      if (field.group !== undefined) groups.set(field.group, one);
    }
  }
  return all;
}

/** So much of one answer is shown on a sheet. */
export const LONGEST_SHOWN = 20_000;
const DOUBTS: Readonly<Record<NonNullable<FormFacts['doubt']>, string>> = {
  two_forms: 'there are two forms on this page, and nobody can say which one is meant',
  other_site: 'a part of this form stands in a frame of another site, so nobody can say where it goes',
  window: 'the form is sent through another window, which nobody can watch',
};

const cut = (s: string, n: number): string => s.replace(/\s+/g, ' ').trim().slice(0, n);
/** What the choice of a round button is called, without the name of its group. */
const nameOfChoice = (f: FormField): string =>
  f.legend !== undefined && f.legend !== '' && f.label.startsWith(`${f.legend}: `)
    ? f.label.slice(f.legend.length + 2)
    : f.label;

/** Why nothing can be said truly of this question on a sheet. */
function refusalOf(
  group: readonly FormField[],
  options: readonly { value: string; text: string }[],
): string | undefined {
  if (group.some((f) => f.fires === true))
    return 'a click on it would send the form or leave the page, whatever it looks like';
  if (group.some((f) => f.isCut === true || f.value.length > LONGEST_SHOWN))
    return 'its words or what stands in it are too long to be shown whole';
  if (group.some((f) => f.takesSeveral === true))
    return 'it takes several answers at once, which no line can say yet';
  const byValue = new Map<string, string>();
  for (const { value, text } of options) {
    // A line between the choices and "Please choose" send nothing.
    if (value === '' && group.length === 1) continue;
    const there = byValue.get(value);
    if (there !== undefined && (there !== text || group.length > 1))
      return 'two of its choices send the same, so nobody can say which one is meant';
    byValue.set(value, text);
  }
  return undefined;
}

function fieldOf({ field: f, group }: Asked, o: { formDigest: string; page: number }): Field {
  const isGroup = f.group !== undefined;
  const label = cut(isGroup && (f.legend ?? '') !== '' ? (f.legend ?? '') : f.label, 2000);
  const kind = isGroup ? 'choice' : kindOf(f);
  const options = isGroup
    ? group.map((g) => ({ value: g.choice ?? '', text: cut(nameOfChoice(g), 500) }))
    : f.options?.map((x) => ({ value: x.value, text: x.text }));
  const required = group.some((g) => g.required);
  // Of a round button its own place in the page does not count, and neither does which of them came first.
  const own = isGroup ? f.group : f.key;
  const pattern = f.pattern ?? PATTERNS[f.inputType ?? ''];
  const error = group.map((g) => g.error).find((e) => e !== undefined);
  const refused = refusalOf(group, options ?? []);
  const invalid = group.map((g) => g.invalid).find((e) => e !== undefined);
  const value = isGroup ? (group.find((g) => g.value === 'true')?.choice ?? '') : f.value;
  // "Please choose" on a list that the page draws is no choice, and stands there as its text.
  const isOpen = kind === 'unknown' && f.tag !== 'input' && isNoChoice(value);
  const isConsent = kind === 'check' && (isTermsLabel(label) || isOptInLabel(label));
  return {
    id: `f${sha256Hex(
      canonicalJson([f.frameOrigin, o.formDigest, o.page, plainLabel(label), kind, own ?? '']),
    ).slice(0, 20)}`,
    ...{ ref: f.ref, label, required, kind, origin: f.frameOrigin },
    ...(isGroup ? { refs: Object.fromEntries(group.map((g) => [g.choice ?? '', g.ref])) } : {}),
    ...(f.help === undefined ? {} : { help: cut(f.help, 1000) }),
    ...(options === undefined ? {} : { options }),
    ...(f.maxLength === undefined ? {} : { maxChars: f.maxLength }),
    ...(pattern === undefined ? {} : { pattern }),
    ...(f.accept === undefined ? {} : { accept: f.accept }),
    // A box that must be ticked to go on agrees to something. Any other may bring mail, and is cleared.
    ...(isConsent
      ? { consent: required && !isOptInLabel(label) ? ('terms' as const) : ('opt_in' as const) }
      : {}),
    ...(f.link === undefined ? {} : { link: f.link }),
    ...(f.token === undefined ? {} : { token: f.token }),
    ...(kind !== 'check' || f.choice === undefined ? {} : { mark: f.choice }),
    ...(refused === undefined ? {} : { refused }),
    ...(invalid === undefined ? {} : { invalid }),
    value: isOpen ? '' : value,
    ...(error === undefined ? {} : { error }),
  };
}

/** Two fields with one identity cannot be told apart on the next look, so no line is said of either. */
function withoutTwins(fields: readonly Field[]): Field[] {
  const count = new Map<string, number>();
  for (const f of fields) count.set(f.id, (count.get(f.id) ?? 0) + 1);
  return fields.map((f, i) =>
    (count.get(f.id) ?? 0) > 1
      ? { ...f, id: `${f.id}-${i}`, refused: 'there are two of it, and nobody can tell which is which' }
      : f,
  );
}

/** One page of the form as code reads it (rule 4). Nothing on it is believed, and all of it is shown as the page's word. */
export function mapOf(
  facts: FormFacts,
  /** `key`: of this Mac. */
  o: { key: string; formDigest: string; page: number; classed: readonly Classed[] },
): PageMap {
  const open = facts.fields.filter((f) => f.isOff !== true);
  // Of a group that somebody sees, the button that is not to be seen is none of its choices.
  const seen = open.filter((f) => f.visible);
  const step = stepIn(facts.stepText ?? '') ?? stepSaid(facts.text);
  const page = step?.at ?? o.page;
  const obligation = obligationOf(facts.payment, facts.controls, {
    ...{ isDue: facts.money.isDue, makesAccount: wantsAccount(facts.text) },
  });
  const questions = questionsOf(seen);
  const fields = withoutTwins(
    questions.slice(0, MOST_FIELDS).map((q) => fieldOf(q, { formDigest: o.formDigest, page })),
  );
  // What the owner said holds while the fields that stood beside the control are still there.
  const said = o.classed.filter(
    (c) => c.page === page && c.fields.every((id) => fields.some((f) => f.id === id)),
  );
  const known = Object.fromEntries(said.map((c) => [c.word, c.is]));
  // A box to tick is a question of the page and no button that leads on.
  const asked = new Set(facts.fields.map((f) => f.ref));
  const controls = facts.controls
    .filter((c) => !asked.has(c.ref) && (c.submits || c.class !== 'read'))
    .map((c): Control => ({
      ...{ ref: c.ref, label: cut(c.name, 500) },
      ...classOf(c, { obligation, step, known }),
    }));
  const wants = wantsOf(facts, fields, step);
  return {
    page,
    ...(step === null ? {} : { pagesKnown: step.of }),
    ...{ url: facts.url, origin: facts.origin, snapshotId: facts.snapshotId },
    receives: [...new Set([facts.origin, ...facts.documents, ...facts.sendsTo])].sort(),
    ...{
      to: [...facts.sendsAt].sort(),
      along: sealed(o.key, facts.along),
      loose: facts.loose,
      money: facts.money,
    },
    ...(facts.doubt === undefined ? {} : { doubt: DOUBTS[facts.doubt] }),
    text: facts.text,
    // A page with more questions than a sheet holds is one that was not read to its end.
    unread: facts.unread + Math.max(0, questions.length - MOST_FIELDS),
    scripts: { count: facts.scripts.length, origins: facts.scripts.slice(0, 8) },
    ...{ fields, controls, obligation },
    skippedHidden: Math.max(0, facts.count - open.filter((f) => f.visible).length),
    puzzle: facts.challenge === undefined || facts.challenge.solved ? 'none' : facts.challenge.kind,
    errors: fields.flatMap((f) => (f.error === undefined ? [] : [{ field: f.id, text: cut(f.error, 300) }])),
    ...(wants === undefined ? {} : { wants }),
    steps: facts.steps ?? [],
  };
}

/**
 * What the site wants of the owner before the form goes on. One field for a mail address and "Next" look like the first half
 * of a sign-in. Where the page says that it is a later step, or one of three or more, they are a page of the form.
 */
function wantsOf(facts: FormFacts, fields: readonly Field[], step: About['step']): PageMap['wants'] {
  if (fields.some((f) => f.kind === 'code')) return 'code';
  const secrets = fields.filter((f) => f.kind === 'password').length;
  if (secrets > 0) return secrets > 1 || wantsAccount(facts.text) ? 'account' : 'sign_in';
  const isOfForm = step !== null && (step.at > 1 || step.of > 2);
  return facts.signIn === 'form' && !isOfForm ? 'sign_in' : undefined;
}

const without = <T extends object, K extends keyof T>(from: T, ...keys: K[]): Omit<T, K> =>
  Object.fromEntries(Object.entries(from).filter(([k]) => !keys.includes(k as K))) as Omit<T, K>;

/** What of a page stays for the sheet: no reference to it, for those hold for one look only. */
export function keptOf(m: PageMap): KeptPage {
  const page = without(
    m,
    ...(['snapshotId', 'controls', 'steps', 'errors', 'along', 'loose', 'unread', 'doubt', 'text'] as const),
  );
  return {
    ...page,
    fields: m.fields.map((f) => without(f, 'ref', 'refs', 'error', 'invalid')),
    ...keptAlong(m.along),
  };
}
/** Why no sheet can say truly what this page would send. Null: one can. */
export function untold(m: PageMap): string | null {
  if (m.doubt !== undefined) return m.doubt;
  if (m.unread > 0) return 'a part of this page cannot be read, so nobody can say what it sends';
  const [loose] = m.loose;
  if (loose !== undefined)
    return `the page would send something that nobody can see on it: “${insideQuotes(cut(loose, 100))}”`;
  const f = m.fields.find((x) => x.refused !== undefined && (x.required || !isEmptyValue(x.kind, x.value)));
  return f === undefined ? null : `“${insideQuotes(cut(f.label, 100))}”: ${f.refused ?? ''}`;
}

/** The most that a file for a field may have, where the page does not say it: what the browser carries at once. */
export const MOST_FILE_BYTES = 50 * MB;
