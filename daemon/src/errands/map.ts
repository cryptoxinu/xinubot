import type { ErrandFieldKind } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import type { FormFacts, FormField } from '../browser/types.ts';
import { plainWords } from '../browser/write-words.ts';
import { type About, classOf, obligationOf } from './controls.ts';
import type { Control, Field, KeptPage, PageMap } from './types.ts';
import { MOST_FIELDS, MOST_PAGES } from './types.ts';
import { isOptInLabel, isTermsLabel, stepIn, stepSaid, wantsAccount } from './words.ts';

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
  if (f.tag === 'select') return 'choice';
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

const cut = (s: string, n: number): string => s.replace(/\s+/g, ' ').trim().slice(0, n);
/** What the choice of a round button is called, without the name of its group. */
const nameOfChoice = (f: FormField): string =>
  f.legend !== undefined && f.legend !== '' && f.label.startsWith(`${f.legend}: `)
    ? f.label.slice(f.legend.length + 2)
    : f.label;

function fieldOf({ field: f, group }: Asked, o: { formKey: string; page: number }): Field {
  const isGroup = f.group !== undefined;
  const label = cut(isGroup && (f.legend ?? '') !== '' ? (f.legend ?? '') : f.label, 500);
  const kind = isGroup ? 'choice' : kindOf(f);
  const options = isGroup
    ? group.map((g) => ({ value: g.choice ?? '', text: cut(nameOfChoice(g), 500) }))
    : f.options?.map((x) => ({ value: x.value, text: x.text }));
  const required = group.some((g) => g.required);
  // Of a round button its own place in the page does not count, and neither does which of them came first.
  const own = isGroup ? f.group : f.key;
  const pattern = f.pattern ?? PATTERNS[f.inputType ?? ''];
  const error = group.map((g) => g.error).find((e) => e !== undefined);
  const isConsent = kind === 'check' && (isTermsLabel(label) || isOptInLabel(label));
  return {
    id: `f${sha256Hex(
      canonicalJson([f.frameOrigin, o.formKey, o.page, plainLabel(label), kind, own ?? '']),
    ).slice(0, 20)}`,
    ...{ ref: f.ref, label, required, kind, origin: f.frameOrigin },
    ...(isGroup ? { refs: Object.fromEntries(group.map((g) => [g.choice ?? '', g.ref])) } : {}),
    ...(f.help === undefined ? {} : { help: cut(f.help, 1000) }),
    ...(options === undefined ? {} : { options: options.slice(0, 500) }),
    ...(f.maxLength === undefined ? {} : { maxChars: f.maxLength }),
    ...(pattern === undefined ? {} : { pattern }),
    ...(f.accept === undefined ? {} : { accept: f.accept }),
    // A box that must be ticked to go on agrees to something. Any other may bring mail, and is cleared.
    ...(isConsent
      ? { consent: required && !isOptInLabel(label) ? ('terms' as const) : ('opt_in' as const) }
      : {}),
    ...(f.link === undefined ? {} : { link: f.link }),
    ...(f.token === undefined ? {} : { token: f.token }),
    value: isGroup ? (group.find((g) => g.value === 'true')?.choice ?? '') : f.value,
    ...(error === undefined ? {} : { error }),
  };
}

/** Two fields with one identity cannot be told apart on the next look, so neither of them is filled in. */
function withoutTwins(fields: readonly Field[]): Field[] {
  const count = new Map<string, number>();
  for (const f of fields) count.set(f.id, (count.get(f.id) ?? 0) + 1);
  return fields.map((f, i) =>
    (count.get(f.id) ?? 0) > 1 ? { ...f, id: `${f.id}-${i}`, kind: 'unknown' as const } : f,
  );
}

/** One page of the form as code reads it (rule 4). Nothing on it is believed, and all of it is shown as the page's word. */
export function mapOf(
  facts: FormFacts,
  o: { formKey: string; page: number; known: Readonly<Record<string, 'step' | 'final'>> },
): PageMap {
  const open = facts.fields.filter((f) => f.isOff !== true);
  // Of a group that somebody sees, the button that is not to be seen is none of its choices.
  const seen = open.filter((f) => f.visible);
  const step = stepIn(facts.stepText ?? '') ?? stepSaid(facts.text);
  const page = step?.at ?? o.page;
  const obligation = obligationOf(facts.payment, facts.controls);
  const fields = withoutTwins(
    questionsOf(seen)
      .slice(0, MOST_FIELDS)
      .map((q) => fieldOf(q, { formKey: o.formKey, page })),
  );
  // A box to tick is a question of the page and no button that leads on.
  const asked = new Set(facts.fields.map((f) => f.ref));
  const controls = facts.controls
    .filter((c) => !asked.has(c.ref) && (c.submits || c.class !== 'read'))
    .map((c): Control => ({
      ...{ ref: c.ref, label: cut(c.name, 500) },
      ...classOf(c, { obligation, step, known: o.known }),
    }));
  const wants = wantsOf(facts, fields, step);
  return {
    page,
    ...(step === null ? {} : { pagesKnown: step.of }),
    ...{ url: facts.url, origin: facts.origin, snapshotId: facts.snapshotId },
    receives: [...new Set([facts.origin, ...facts.documents, ...facts.sendsTo])].sort().slice(0, MOST_PAGES),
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
  const page = without(m, 'snapshotId', 'controls', 'steps', 'errors');
  return { ...page, fields: m.fields.map((f) => without(f, 'ref', 'refs', 'error')) };
}

/** The most that a file for a field may have, where the page does not say it: what the browser carries at once. */
export const MOST_FILE_BYTES = 50 * MB;
