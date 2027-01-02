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

/**
 * A check in words of ours. What the owner said byte for byte stays with them. The words are such that code reads the same
 * ban from them again, since a ban holds by its words (`checksOf`). Null: it says a value, an account or an item of theirs.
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
    case 'order':
      return `Sort by ${either(
        c.by.map((b) => `${b.field}, ${b.dir === 'asc' ? 'lowest' : 'highest'} first`),
        'and then by',
      )}.`;
    case 'must_show':
      return `Always show ${c.field}.`;
    case 'in_order':
      return 'Do the steps in exactly this order.';
    case 'leave_out':
    case 'limit':
    case 'codes_all':
    case 'account_at':
      return null;
  }
}

/** A site that anybody can reach. The address of a machine at home is of its owner. */
function isPublic(origin: string): boolean {
  const { hostname, port } = new URL(origin);
  return (
    port === '' && /^(?!.*\.(?:local|lan|home|internal|test|localhost)$)[^:]*\.\p{L}{2,}$/iu.test(hostname)
  );
}

/** Its id here is made of what the owner calls it, so it goes by its number. */
const placeId = (i: number): string => `p${i + 1}`;

function sourcesOf(task: TaskJson, left: Set<string>): TaskSource[] {
  return task.sources.map(({ origin, route, connection, tool, account, items }, i) => {
    if (connection !== undefined || account !== undefined) left.add('account');
    if ((items ?? []).length > 0) left.add('item of the vault');
    if (tool !== undefined) left.add('system that reads a place');
    const isKept = origin !== undefined && isPublic(origin);
    if (origin !== undefined && !isKept) left.add('address at home');
    // Without its system or its connection a place is read as any site is.
    const id = placeId(i);
    const plain = route === 'fetch' || route === 'browser' ? route : 'browser';
    // What the owner calls a place is theirs. Its address says which one is meant, and of any other its number does.
    return isKept
      ? { id, label: host(origin), origin, route: plain }
      : { id, label: `Place ${i + 1}, of whoever uses this`, route: 'by_hand' };
  });
}

function rulesOf(task: TaskJson, sources: readonly TaskSource[], left: Set<string>): TaskRule[] {
  const known = new Set(sources.flatMap((s) => s.origin ?? []));
  const hosts = (c: RuleCheck): string[] => ('origins' in c ? c.origins : 'origin' in c ? [c.origin] : []);
  const seen = new Set<string>();
  const rules: TaskRule[] = [];
  for (const rule of task.rules) {
    const checks = checksOf(rule, task.sources);
    if (checks.length === 0) left.add('rule that only its own words say');
    for (const check of checks) {
      const words = ruleWords(check);
      // "Only use" names places of the task. A ban may name any site.
      const isOdd = hosts(check).some((o) => !(check.kind === 'only_sites' ? known.has(o) : isPublic(o)));
      if (check.kind === 'limit' || check.kind === 'leave_out') left.add('limit or filter with a value');
      else if (words === null || isOdd) left.add('rule on something of its owner');
      else if (!seen.has(words)) {
        seen.add(words);
        rules.push({ id: `r${rules.length + 1}`, words, from: NOWHERE, check });
      }
    }
  }
  return rules;
}

const numberedOf = (task: TaskJson, id: string | undefined): { source?: string } => {
  const i = task.sources.findIndex((s) => s.id === id);
  return i < 0 ? {} : { source: placeId(i) };
};

/**
 * What of a task may travel (SEC-380): its name, its steps, the names of its inputs, the sites that anybody can reach and
 * those checks of its rules that hold no value. It is a list of what goes and not of what stays, so that a new field of a
 * task stays until somebody decides otherwise. The words of a rule, of "when" and of a place, the cases that it is not for,
 * what it assumes, its limits, filters and choices, each account, item and system, and every trace of the chat in which it
 * was taught are not on it. `at`: the moment that the file says.
 */
export function plainTask(given: TaskJson, o: { name?: string; at: number }): PlainTask {
  const left = new Set<string>();
  const { title, exact, result } = given;
  const name = o.name ?? given.name;
  if (given.notFor.length > 0) left.add('case that it is not for');
  if (given.inputs.some((i) => i.assume !== undefined)) left.add('value that it assumes');
  if (given.inputs.some((i) => i.choices !== undefined)) left.add('choice to pick from');
  const sources = sourcesOf(given, left);
  const { form, fields } = result;
  const task: Omit<TaskJson, 'id'> = {
    ...{ v: 1, name, title, when: `The owner asks for “${title}”.`, notFor: [] },
    inputs: given.inputs.map(({ name: input, type, required }) => ({
      ...{ name: input, required },
      // Without the choices to pick from it is asked for as any words are.
      type: type === 'choice' ? 'text' : type,
    })),
    sources,
    ...(given.learned === undefined
      ? {}
      : {
          learned: given.learned.map(({ host, version, steps }) => ({
            host,
            version,
            proved: false as const,
            steps,
          })),
        }),
    steps: given.steps.map(({ text, source }, i) => ({
      ...{ n: i + 1, text, from: [] },
      ...numberedOf(given, source),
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
