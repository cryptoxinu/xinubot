import type { Json, JsonObject } from '@xinu/proto';
import { isObject, nodeOf, resolved } from './form.ts';
import type { FieldNames } from './meant.ts';
import type { ValueNames } from './named-values.ts';
import type { Report } from './report.ts';
import { omit, textOf } from './rows.ts';

/** The actions of a view, wherever a bot has written them: in the list, in a button or in a row. */
export class ActionNames {
  /** Those that stood where only an id may stand. */
  readonly made: JsonObject[] = [];
  readonly #report: Report;
  readonly #names: FieldNames;
  readonly #values: ValueNames;
  readonly #ids: Set<string>;

  constructor(report: Report, names: FieldNames, values: ValueNames, given: Json | undefined) {
    this.#report = report;
    this.#names = names;
    this.#values = values;
    this.#ids = new Set(
      Array.isArray(given) ? given.flatMap((a) => (isObject(a) ? textOf(a['id']) : [])) : [],
    );
  }

  /** A button says what it does or names an action; what it says becomes an action of the view. */
  button(b: JsonObject, path: string): JsonObject {
    const { id, action } = b;
    if (typeof action === 'string' && !('label' in b) && !('ask' in b) && !('does' in b)) return b;
    if (action === undefined && typeof id === 'string' && this.#ids.has(id) && !('ask' in b))
      return this.#report.mended(`${path}.action`, 'named', {
        type: 'button',
        id: `${id}_button`,
        action: id,
      });
    const own = typeof action === 'string' && this.#ids.has(action);
    if (own) return this.#report.mended(`${path}.label`, 'named', { ...omit(b, 'label', 'text', 'title') });
    const inner = isObject(action) ? { ...omit(b, 'action'), ...action } : b;
    const made = this.#lifted(omit(inner, 'type', 'when'), path);
    return {
      type: 'button',
      ...(typeof id === 'string' ? { id } : {}),
      ...(b['when'] === undefined ? {} : { when: b['when'] }),
      action: made,
    };
  }

  /** An action written where its id should stand. */
  ownAction(o: JsonObject, path: string): void {
    const { action, ask } = o;
    if (isObject(action)) o['action'] = this.#lifted(action, path);
    else if (typeof ask === 'string' && action === undefined) {
      Reflect.deleteProperty(o, 'ask');
      o['action'] = this.#lifted({ label: textOf(o['title'] ?? 'Ask'), ask }, path);
    }
  }

  #lifted(given: JsonObject, path: string): string {
    const named = textOf(given['id']);
    let n = this.made.length + 1;
    const taken = (id: string): boolean => this.#ids.has(id) || this.made.some((a) => a['id'] === id);
    while (taken(`tap${n}`)) n++;
    const id = named !== '' && !taken(named) ? named : `tap${n}`;
    const action = this.action({ ...given, id }, `actions.${id}`);
    if (isObject(action)) this.made.push(action);
    return this.#report.mended(path, 'lifted', id);
  }

  /** `ask`, `local` and the like beside `label` are what the action does; a label alone asks what it says. */
  action(given: Json, path: string): Json {
    if (!isObject(given)) return given;
    const at = typeof given['id'] === 'string' ? `actions.${given['id']}` : path;
    const out: JsonObject = { ...given };
    const does = out['does'];
    if (typeof does === 'string') out['does'] = this.#report.mended(`${at}.does`, 'named', { ask: does });
    else if (does === undefined) {
      const key = ['ask', 'local', 'record', 'step'].find((k) => k in out);
      const word = ['prompt', 'message', 'question', 'say', 'query', 'action', 'do', 'onclick'].find(
        (k) => typeof out[k] === 'string',
      );
      const label = textOf(out['label'] ?? out['title'] ?? out['text'] ?? out['name']);
      const [what, v] = key !== undefined ? [key, out[key]] : ['ask', word === undefined ? label : out[word]];
      if (v !== undefined && v !== '') {
        for (const k of [key, word]) if (k !== undefined) Reflect.deleteProperty(out, k);
        out['does'] = this.#report.mended(`${at}.does`, 'named', { [what]: v });
      }
    } else if (isObject(does) && !['ask', 'local', 'record', 'step'].some((k) => k in does)) {
      const word = ['prompt', 'message', 'text', 'question', 'say', 'query'].find(
        (k) => typeof does[k] === 'string',
      );
      if (word !== undefined)
        out['does'] = this.#report.mended(`${at}.does.${word}`, 'named', { ask: does[word] ?? '' });
    }
    const now = this.#names.of(out, nodeOf('Action'), at);
    // A main act changes something of the owner's; any other word for how strong a button looks says nothing here.
    if (
      typeof now['role'] === 'string' &&
      !(nodeOf('Action').properties?.['role']?.enum ?? []).includes(now['role'])
    ) {
      this.#report.mended(`${at}.role`, 'look', null);
      return this.#does(omit(now, 'role'), at);
    }
    return this.#does(now, at);
  }

  #does(a: JsonObject, path: string): JsonObject {
    const does = a['does'];
    const local = isObject(does) ? does['local'] : undefined;
    if (typeof local === 'string')
      return { ...a, does: { local: this.#report.mended(`${path}.does.local`, 'read_as', { op: local }) } };
    if (!isObject(local)) return a;
    const ops = resolved(nodeOf('LocalOp').properties?.['op'] ?? {}).enum ?? [];
    const short = ops.find((o) => o in local && !('op' in local));
    const own =
      short === undefined
        ? local
        : this.#report.mended(`${path}.does.local`, 'named', {
            op: short,
            ...omit(local, short),
            ...shortOf(short, local[short] ?? null),
          });
    const now = this.#names.of(own, nodeOf('LocalOp'), `${path}.does.local`);
    if (isObject(now['where'])) now['where'] = this.#values.filter(now['where'], `${path}.does.local.where`);
    return { ...a, does: { local: now } };
  }
}

const shortOf = (op: string, v: Json): JsonObject => {
  if (isObject(v)) return v;
  if (typeof v !== 'string') return {};
  return op === 'sort' ? { field: v } : { block: v };
};
