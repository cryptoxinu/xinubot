import type { JsonObject } from '@xinu/proto';
import { isObject, nodeOf } from './form.ts';
import { type FieldNames, fieldsOf, isScalar, memberOf } from './meant.ts';
import { ROWS_IN } from './one-row.ts';
import type { Report } from './report.ts';
import { omit, textOf } from './rows.ts';

/** The rules and filters of a view with the names that the format has. */
export class ValueNames {
  readonly #report: Report;
  readonly #names: FieldNames;

  constructor(report: Report, names: FieldNames) {
    this.#report = report;
    this.#names = names;
  }

  /** A value that code works out, with its rule, its rows and its sides as the format names them. */
  worked(v: JsonObject, host: JsonObject, path: string): JsonObject {
    const rules = nodeOf('Rule').enum ?? [];
    let given = v;
    const [only] = Object.keys(v);
    if (!('rule' in v) && !('from' in v) && only !== undefined && rules.includes(only)) {
      given = this.#report.mended(path, 'named', { rule: only, of: v[only] ?? null, ...omit(v, only) });
    }
    const rule = memberOf(rules, given['rule'] ?? null) ?? textOf(given['rule']);
    if (rule !== '' && rule !== given['rule'])
      given = this.#report.mended(`${path}.rule`, 'read_as', { ...given, rule });
    const ofTwo = rule === 'left' || rule === 'per' || rule === 'until';
    const out: JsonObject = ofTwo ? this.#sides(given, rule, path) : this.#of(given, host, path);
    if (isObject(out['where'])) out['where'] = this.filter(out['where'], `${path}.where`);
    for (const key of ['a', 'b']) {
      const side = out[key];
      if (isObject(side)) out[key] = this.worked(side, host, `${path}.${key}`);
    }
    return out;
  }

  /** `{rule, block: "cats", field: "amount"}` and `{rule, column: "amount"}` in the aside of its own rows. */
  #of(v: JsonObject, host: JsonObject, path: string): JsonObject {
    if (v['from'] !== undefined && isObject(v['from'])) return { ...v };
    const { of } = v;
    if (isObject(of) && !('block' in of) && !('source' in of)) {
      const name = ['id', 'rows', 'list', 'table', 'from'].find((k) => typeof of[k] === 'string');
      if (name !== undefined)
        return {
          ...v,
          of: this.#report.mended(`${path}.of.${name}`, 'named', {
            ...omit(of, name),
            block: of[name] ?? null,
          }),
        };
    }
    if (of !== undefined) {
      const field = v['field'];
      if (typeof of !== 'string' || of.includes('.') || typeof field !== 'string') return { ...v };
      return { ...omit(v, 'field'), of: this.#report.mended(`${path}.field`, 'named', { block: of, field }) };
    }
    const at = ['block', 'rows', 'list', 'table', 'from', 'data', 'items'].find(
      (k) => typeof v[k] === 'string',
    );
    const field = ['field', 'column', 'key', 'over'].find((k) => typeof v[k] === 'string');
    const own = typeof host['id'] === 'string' && textOf(host['type']) in ROWS_IN;
    const block = at === undefined ? (own ? host['id'] : undefined) : v[at];
    if (typeof block !== 'string') return { ...v };
    const rest = omit(v, ...[at, field].filter((k) => k !== undefined));
    const now = { block, ...(field === undefined ? {} : { field: v[field] ?? null }) };
    return { ...rest, of: this.#report.mended(`${path}.of`, 'named', now) };
  }

  #sides(v: JsonObject, rule: string, path: string): JsonObject {
    const out = { ...v };
    const { of } = out;
    if (Array.isArray(of) && of.length === 2 && !('a' in out) && !('b' in out)) {
      Reflect.deleteProperty(out, 'of');
      return this.#report.mended(`${path}.of`, 'named', { ...out, a: of[0] ?? null, b: of[1] ?? null });
    }
    const first =
      rule === 'until'
        ? ['date', 'to', 'day', 'at', 'until', 'of', 'value']
        : ['of', 'from', 'value', 'amount'];
    const second = ['minus', 'subtract', 'by', 'divisor', 'to', 'each', 'less'];
    for (const [side, words] of [
      ['a', first],
      ...(rule === 'until' ? [] : [['b', second] as const]),
    ] as const) {
      const key = words.find((k) => out[k] !== undefined && !isObject(out[k]));
      if (side in out || key === undefined) continue;
      out[side] = out[key] ?? null;
      Reflect.deleteProperty(out, key);
      this.#report.mended(`${path}.${key}`, 'named', side);
    }
    return out;
  }

  /** `{done: false}` is `{field: "done", is: false}`. */
  filter(f: JsonObject, path: string): JsonObject {
    const node = nodeOf('Filter');
    const [only, ...more] = Object.keys(f);
    if (only !== undefined && more.length === 0 && !(only in fieldsOf(node))) {
      const v = f[only] ?? null;
      if (isScalar(v)) return this.#report.mended(path, 'named', { field: only, is: v });
    }
    const out = this.#names.of(f, node, path);
    if (Array.isArray(out['is'])) {
      const { is, ...rest } = out;
      return this.#report.mended(`${path}.is`, 'named', { ...rest, oneOf: is });
    }
    return out;
  }
}
