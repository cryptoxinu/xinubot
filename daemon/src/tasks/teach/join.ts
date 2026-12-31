import { LIMITS } from '../schema/check.ts';
import type { TaskJson } from '../schema/types.ts';

const letters = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * A task that is taught once more: what is new comes to what is there, and nothing goes. So words that are only like
 * the old ones take nothing away; "not Hertz any more" does.
 */
export function joined(old: TaskJson, now: TaskJson): TaskJson {
  const ids = new Map<string, string>();
  const sources = [...old.sources];
  for (const s of now.sources) {
    const same = sources.findIndex(
      (x) =>
        // The same site with another account of the owner is another place (rule 80).
        !(x.account !== undefined && s.account !== undefined && x.account !== s.account) &&
        ((x.origin !== undefined && x.origin === s.origin) ||
          letters(x.label).includes(letters(s.label)) ||
          letters(s.label).includes(letters(x.label))),
    );
    const there = sources[same];
    if (there !== undefined) {
      ids.set(s.id, there.id);
      const items = [...new Set([...(there.items ?? []), ...(s.items ?? [])])];
      const origin = there.origin ?? s.origin;
      const account = there.account ?? s.account;
      sources[same] = {
        ...there,
        ...(origin === undefined ? {} : { origin }),
        ...(account === undefined ? {} : { account }),
        ...(items.length === 0 ? {} : { items }),
      };
      continue;
    }
    const taken = new Set(sources.map((x) => x.id));
    let id = s.id;
    for (let n = 2; taken.has(id); n += 1) id = `${s.id}-${n}`;
    ids.set(s.id, id);
    sources.push({ ...s, id });
  }
  const steps = [...old.steps];
  for (const s of now.steps)
    if (!steps.some((x) => letters(x.text) === letters(s.text)))
      steps.push({ ...s, ...(s.source === undefined ? {} : { source: ids.get(s.source) ?? s.source }) });
  const rules = [...old.rules];
  for (const r of now.rules)
    if (!rules.some((x) => letters(x.words) === letters(r.words))) {
      const top = Math.max(0, ...rules.map((x) => Number(/^r(\d+)$/u.exec(x.id)?.[1] ?? 0)));
      rules.push({ ...r, id: `r${top + 1}` });
    }
  const inputs = [...old.inputs];
  for (const i of now.inputs)
    if (!inputs.some((x) => letters(x.name) === letters(i.name) || (x.type === i.type && x.type !== 'text')))
      inputs.push(i);
  const fields = [...new Set([...(old.result.fields ?? []), ...(now.result.fields ?? [])])];
  return {
    ...old,
    inputs: inputs.slice(0, LIMITS.inputs),
    ...{ sources, rules, exact: old.exact || now.exact },
    steps: steps.map((s, n) => ({ ...s, n: n + 1 })),
    result: {
      ...old.result,
      // Two places to compare make a comparison of what was one answer.
      form: old.result.form === 'text' ? now.result.form : old.result.form,
      ...(fields.length === 0 ? {} : { fields }),
    },
  };
}
