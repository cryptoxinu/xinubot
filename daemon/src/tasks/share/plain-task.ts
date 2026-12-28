import { sha256Hex } from '@xinu/proto/signing';
import { checksOf } from '../rules/held.ts';
import type { RuleCheck, Span, TaskJson, TaskRule, TaskSource } from '../schema/types.ts';

/** A task without what is of one owner alone, and in words of ours what stayed behind, each as the end of "it brings no …". */
export interface PlainTask {
  task: TaskJson;
  left: string[];
}
/** Where a sentence stood is of the chats of one installation, so it says of a sentence that travels only that it did. */
const NOWHERE: Span = { messageId: 'shared', start: 0, end: 0 };

const either = (all: readonly string[], word: string): string =>
  all.length < 2 ? all.join('') : `${all.slice(0, -1).join(', ')} ${word} ${all.at(-1) ?? ''}`;
const host = (origin: string): string => new URL(origin).host;
const HOW = { eq: 'is', ne: 'is not', gt: 'is more than', lt: 'is less than', has: 'has' } as const;

/**
 * A check in words of ours. What the owner said byte for byte stays with them. The words are such that code reads the same
 * ban from them again, since a ban holds by its words (`checksOf`). Null: it is about an account or an item of theirs.
 */
export function ruleWords(c: RuleCheck): string | null {
  switch (c.kind) {
    case 'sources_all':
      return 'Check every place, and say which one could not be read.';
    case 'never_act':
      return `Never ${c.act.join(' or ')} anything.`;
    case 'ask_before':
      return `Ask me before you ${c.act.join(' or ')} anything.`;
    case 'only_sites':
      return `Only use ${either(c.origins.map(host), 'and')}.`;
    case 'never_site':
      return `Never use ${host(c.origin)}.`;
    case 'ask_site':
      return `Ask me before you use ${host(c.origin)}.`;
    case 'leave_out':
      return `Leave out each row where ${c.field} ${HOW[c.op]} ${c.value}.`;
    case 'limit':
      return `${c.field}: ${c.op === 'max' ? 'at most' : 'at least'} ${c.value}.`;
    case 'order':
      return `Sort by ${either(
        c.by.map((b) => `${b.field}, ${b.dir === 'asc' ? 'lowest' : 'highest'} first`),
        'and then by',
      )}.`;
    case 'must_show':
      return `Always show ${c.field}.`;
    case 'in_order':
      return 'Do the steps in exactly this order.';
    case 'codes_all':
    case 'account_at':
      return null;
  }
}

/** A site that anybody can reach. The address of a machine at home is of its owner. */
function isPublic(origin: string): boolean {
  const { hostname, port } = new URL(origin);
  return port === '' && /^(?!.*\.(?:local|lan|home|internal|test|localhost)$)[^:]*\.\p{L}{2,}$/iu.test(hostname);
}

function sourcesOf(task: TaskJson, left: Set<string>): TaskSource[] {
  return task.sources.map(({ id, label, origin, route, connection, tool, account, items }) => {
    if (connection !== undefined || account !== undefined) left.add('account');
    if ((items ?? []).length > 0) left.add('item of the vault');
    if (tool !== undefined) left.add('system that reads a place');
    const isKept = origin !== undefined && isPublic(origin);
    if (origin !== undefined && !isKept) left.add('address at home');
    // Without its system or its connection a place is read as any site is.
    const plain = route === 'fetch' || route === 'browser' ? route : 'browser';
    return { id, label, ...(isKept ? { origin, route: plain } : { route: 'by_hand' }) };
  });
}

function rulesOf(task: TaskJson, sources: readonly TaskSource[], left: Set<string>): TaskRule[] {
  const known = new Set(sources.flatMap((s) => s.origin ?? []));
  const hosts = (c: RuleCheck): string[] =>
    'origins' in c ? c.origins : 'origin' in c ? [c.origin] : [];
  const seen = new Set<string>();
  const rules: TaskRule[] = [];
  for (const rule of task.rules) {
    const checks = checksOf(rule, task.sources);
    if (checks.length === 0) left.add('rule that only its own words say');
    for (const check of checks) {
      const words = ruleWords(check);
      // "Only use" names places of the task. A ban may name any site.
      const isOdd = hosts(check).some((o) => !(check.kind === 'only_sites' ? known.has(o) : isPublic(o)));
      if (words === null || isOdd) left.add('rule on something of its owner');
      else if (!seen.has(words)) {
        seen.add(words);
        rules.push({ id: `r${rules.length + 1}`, words, from: NOWHERE, check });
      }
    }
  }
  return rules;
}

/**
 * What of a task may travel (SEC-380): its name, its steps, its places and the checks of its rules. It is a list of what
 * goes and not of what stays, so that a new field of a task stays until somebody decides otherwise. The words of a rule and
 * of "when", the cases that it is not for, what it assumes, each account, item and system, and every trace of the chat in
 * which it was taught are not on it. `at`: the moment that the file says.
 */
export function plainTask(given: TaskJson, o: { name?: string; at: number }): PlainTask {
  const left = new Set<string>();
  const { title, exact, result } = given;
  const name = o.name ?? given.name;
  if (given.notFor.length > 0) left.add('case that it is not for');
  if (given.inputs.some((i) => i.assume !== undefined)) left.add('value that it assumes');
  const sources = sourcesOf(given, left);
  const { form, fields } = result;
  const task: Omit<TaskJson, 'id'> = {
    ...{ v: 1, name, title, when: `The owner asks for “${title}”.`, notFor: [] },
    inputs: given.inputs.map(({ name: input, type, required, choices }) => ({
      ...{ name: input, type, required },
      ...(choices === undefined ? {} : { choices }),
    })),
    sources,
    steps: given.steps.map(({ text, source }, i) => ({
      ...{ n: i + 1, text, from: [] },
      ...(source === undefined ? {} : { source }),
    })),
    exact,
    rules: rulesOf(given, sources, left),
    result: { form, ...(fields === undefined ? {} : { fields }) },
    ...{ madeBy: 'bot', taughtAt: new Date(o.at).toISOString() },
  };
  // Not the id that it has here, by which two files could be told to be of one owner.
  const id = `tsk-${sha256Hex(JSON.stringify(task)).slice(0, 26)}`;
  return { task: { ...task, id }, left: [...left] };
}
