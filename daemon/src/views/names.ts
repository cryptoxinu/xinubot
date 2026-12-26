import type { Json, JsonObject } from '@xinu/proto';
import { KIND_ALIASES, LOOK, plainName } from './aliases.ts';
import { calendarOf, chartOf, withKind } from './filled.ts';
import { KINDS, type Node, isObject, nodeOf } from './form.ts';
import { FieldNames, fieldsOf, meant } from './meant.ts';
import { ActionNames } from './named-actions.ts';
import { RowNames } from './named-rows.ts';
import { ValueNames } from './named-values.ts';
import { ROWS_IN } from './one-row.ts';
import type { Report } from './report.ts';
import { omit, textOf } from './rows.ts';

/**
 * A view with the names that the format has, where a bot used those of another kit (K90-8). A name is taken for another
 * only where exactly one free field fits what stands there. Every such change is noted; what stays unknown is a fault.
 */

export class Names {
  readonly #report: Report;
  readonly #names: FieldNames;
  readonly #values: ValueNames;
  readonly #actions: ActionNames;
  readonly #rows: RowNames;

  constructor(view: JsonObject, report: Report) {
    this.#report = report;
    this.#names = new FieldNames(report, wordsIn(view).join(' ').toLowerCase());
    this.#values = new ValueNames(report, this.#names);
    this.#actions = new ActionNames(report, this.#names, this.#values, view['actions']);
    this.#rows = new RowNames(report, this.#names, this.#actions, view);
  }

  view(given: JsonObject): JsonObject {
    const node = nodeOf('View');
    const out = this.#names.of(given, node, '');
    const { actions, blocks } = out;
    if (Array.isArray(actions))
      out['actions'] = actions.map((a, i) => this.#actions.action(a, `actions[${i}]`));
    if (Array.isArray(blocks)) {
      const all = this.#blocks(blocks, 'blocks').map((b) => this.#pointed(b));
      out['blocks'] = all.map((b) => (isObject(b) && b['type'] === 'calendar' ? this.#days(b, all) : b));
      this.#aboveAll(out, node);
    }
    if (this.#actions.made.length > 0)
      out['actions'] = [...(Array.isArray(out['actions']) ? out['actions'] : []), ...this.#actions.made];
    return out;
  }

  /** A calendar over the rows of another block shows their days. */
  #days(b: JsonObject, all: readonly Json[]): JsonObject {
    const { rows } = b;
    const other = typeof rows === 'string' ? all.find((x) => isObject(x) && x['id'] === rows) : undefined;
    const list = isObject(other) ? other[ROWS_IN[textOf(other['type']) as 'list'] ?? 'rows'] : undefined;
    const events = Array.isArray(list) ? list : [];
    return calendarOf(b, events, `blocks.${textOf(b['id'])}`, this.#report);
  }

  /** A sentence that stands beside the title is a text of its own. */
  #aboveAll(out: JsonObject, node: Node): void {
    for (const key of PROSE) {
      const v = out[key];
      if (key in fieldsOf(node) || typeof v !== 'string' || v.trim() === '') continue;
      Reflect.deleteProperty(out, key);
      out['blocks'] = [
        ...(out['blocks'] as Json[]),
        this.#report.mended(key, 'lifted', { type: 'text', text: v }),
      ];
    }
  }

  #blocks(list: Json[], path: string): Json[] {
    return list.flatMap((b, i) => this.#block(b, `${path}[${i}]`));
  }

  #block(given: Json, path: string): Json[] {
    if (typeof given === 'string')
      return /\s/.test(given.trim())
        ? [this.#report.mended(path, 'read_as', { type: 'text', text: given })]
        : [given];
    if (!isObject(given)) return [given];
    const row = this.#rowOfButtons(given, path);
    if (row !== undefined) return row;
    const typed = this.#kind(given, path);
    const name = KINDS.get(textOf(typed['type']));
    if (name === undefined) return [typed];
    const at = typeof typed['id'] === 'string' ? `blocks.${typed['id']}` : path;
    if (typed['type'] === 'button') return [this.#actions.button(typed, at)];
    const node = nodeOf(name);
    const prose = this.#prose(typed['type'] === 'chart' ? chartOf(typed, at, this.#report) : typed, node);
    const own = this.#names.of(prose.block, node, at);
    return [this.#inside(own, at), ...prose.texts];
  }

  /** `{type: "buttons", buttons: [...]}` is so many buttons. */
  #rowOfButtons(b: JsonObject, path: string): Json[] | undefined {
    if (!['buttons', 'actions', 'buttonrow', 'buttongroup'].includes(plainName(textOf(b['type']))))
      return undefined;
    const list = b['buttons'] ?? b['actions'] ?? b['items'];
    if (!Array.isArray(list)) return undefined;
    return list.map((x, i) => {
      const one: JsonObject = isObject(x) ? omit(x, 'type') : { action: x };
      return this.#actions.button({ type: 'button', ...one }, `${path}.buttons[${i}]`);
    });
  }

  #kind(b: JsonObject, path: string): JsonObject {
    const type = textOf(b['type']);
    if (KINDS.has(type)) return b;
    const word = plainName(type);
    const same = [...KINDS.keys()].find((k) => plainName(k) === word || `${plainName(k)}block` === word);
    if (same !== undefined && word !== '')
      return this.#report.mended(`${path}.type`, 'read_as', { ...b, type: same });
    if (type === '') {
      const by = BY_PART.find(([key]) => key in b)?.[1];
      return by === undefined ? b : this.#report.mended(`${path}.type`, 'filled', { ...b, type: by });
    }
    const alias = KIND_ALIASES[word];
    if (alias === undefined) return b;
    // A heading over nothing is a sentence that stands out.
    if (
      alias.type === 'section' &&
      !['blocks', 'items', 'content', 'children'].some((k) => Array.isArray(b[k]))
    ) {
      const text = b['text'] ?? b['title'] ?? b['content'] ?? null;
      if (typeof text !== 'string') return b;
      return this.#report.mended(`${path}.type`, 'read_as', {
        ...omit(b, 'text', 'title', 'content', 'level'),
        ...{ type: 'text', text },
      });
    }
    return this.#report.mended(`${path}.type`, 'read_as', { ...omit(alias, 'type'), ...b, type: alias.type });
  }

  /** Sentences that a block has no field for stand as a text behind it. */
  #prose(b: JsonObject, node: Node): { block: JsonObject; texts: Json[] } {
    const fields = fieldsOf(node);
    if ('text' in fields || 'blocks' in fields) return { block: b, texts: [] };
    const found = PROSE.filter((k) => {
      const v = b[k];
      return typeof v === 'string' && !(k in fields) && meant(k, v, node, b) === undefined;
    });
    if (found.length === 0) return { block: b, texts: [] };
    const texts = found.map((k) =>
      this.#report.mended(`blocks.${textOf(b['id'])}.${k}`, 'lifted', { type: 'text', text: textOf(b[k]) }),
    );
    return { block: omit(b, ...found), texts };
  }

  #inside(b: JsonObject, path: string): JsonObject {
    const out = { ...b };
    const kind = textOf(b['type']);
    for (const key of ['aside', 'value', 'note', 'change', 'goal'])
      if (key in out && isObject(out[key])) out[key] = this.#values.worked(out[key], out, `${path}.${key}`);
    if (isObject(out['when'])) out['when'] = this.#values.filter(out['when'], `${path}.when`);
    if (isObject(out['where'])) out['where'] = this.#values.filter(out['where'], `${path}.where`);
    if ('action' in out) this.#actions.ownAction(out, path);
    if (Array.isArray(out['blocks'])) out['blocks'] = this.#blocks(out['blocks'], `${path}.blocks`);
    switch (kind) {
      case 'list':
        return this.#rows.list(out, path);
      case 'table':
        return this.#rows.table(out, path);
      case 'timeline':
        return this.#rows.rows(out, 'events', 'TimelineEvent', path);
      case 'calendar':
        return this.#rows.rows(out, 'events', 'CalendarEvent', path);
      case 'chart':
        return withKind(out, path, this.#report);
      case 'tabs':
        return this.#tabs(out, path);
      case 'map':
        return this.#rows.rows(out, 'stops', 'Stop', path);
      case 'choice':
      case 'picker':
        return this.#choice(this.#rows.rows(out, 'options', 'ChoiceOption', path), path);
      case 'slider':
      case 'stepper':
        return this.#started(out, path);
      case 'timer':
        return this.#timed(out, path);
      default:
        return out;
    }
  }

  #tabs(b: JsonObject, path: string): JsonObject {
    const { tabs } = b;
    if (!Array.isArray(tabs)) return b;
    const node = nodeOf('TabPart');
    return {
      ...b,
      tabs: tabs.map((t, i) => {
        if (!isObject(t)) return t;
        const at = `${path}.tabs[${i}]`;
        const { content } = t;
        const own =
          typeof content === 'string'
            ? { ...omit(t, 'content'), blocks: [{ type: 'text', text: content }] }
            : t;
        const out = this.#names.of(own, node, at);
        return Array.isArray(out['blocks'])
          ? { ...out, blocks: this.#blocks(out['blocks'], `${at}.blocks`) }
          : out;
      }),
    };
  }

  #choice(b: JsonObject, path: string): JsonObject {
    const out = { ...b };
    const fill = (kind: string): void => {
      out['kind'] = this.#report.mended(`${path}.kind`, 'filled', kind);
    };
    if (Array.isArray(out['questions'])) {
      const node = nodeOf('Question');
      out['questions'] = out['questions'].map((q, i) => {
        if (!isObject(q)) return q;
        const own = this.#names.of(q, node, `${path}.questions[${i}]`);
        const { right, options } = own;
        // The right answer by its place in the list.
        const byPlace = typeof right === 'number' && Array.isArray(options) ? options[right] : undefined;
        return byPlace === undefined || (Array.isArray(options) && options.includes(right ?? null))
          ? own
          : { ...own, right: byPlace };
      });
      if (out['type'] === 'choice' && out['kind'] === undefined) fill('quiz');
    } else if (out['kind'] === undefined && Array.isArray(out['options']))
      fill(out['type'] === 'picker' ? 'one' : 'chips');
    else if (out['kind'] === undefined && out['type'] === 'picker') fill('date');
    return out;
  }

  /** A control starts somewhere: at its lowest value, where the bot has not said. */
  #started(b: JsonObject, path: string): JsonObject {
    if (b['value'] !== undefined || typeof b['min'] !== 'number') return b;
    return { ...b, value: this.#report.mended(`${path}.value`, 'filled', b['min']) };
  }

  #timed(b: JsonObject, path: string): JsonObject {
    const minutes = b['minutes'];
    if (b['seconds'] !== undefined || typeof minutes !== 'number') return b;
    return { ...omit(b, 'minutes'), seconds: this.#report.mended(`${path}.minutes`, 'named', minutes * 60) };
  }

  /** The block with the new names of the fields that its rules point at. */
  #pointed(b: Json, own = ''): Json {
    if (this.#rows.moved.size === 0) return b;
    if (Array.isArray(b)) return b.map((x) => this.#pointed(x, own));
    if (!isObject(b)) return b;
    let id = typeof b['type'] === 'string' ? textOf(b['id']) : own;
    const { of, rows } = b;
    if (typeof b['type'] === 'string' && typeof rows === 'string') id = rows;
    if (typeof of === 'string') id = of.split('.', 1)[0] ?? id;
    if (isObject(of) && typeof of['block'] === 'string') id = of['block'];
    const moved = this.#rows.moved.get(id);
    return Object.fromEntries(
      Object.entries(b).map(([k, v]) => {
        if (k === 'of' && typeof v === 'string' && v.includes('.')) {
          const field = v.slice(v.indexOf('.') + 1);
          return [k, `${id}.${moved?.get(field) ?? field}`];
        }
        if (['field', 'show', 'by', 'sort'].includes(k) && typeof v === 'string')
          return [k, moved?.get(v) ?? v];
        return [k, k === 'cells' ? v : this.#pointed(v, id)];
      }),
    );
  }
}

const PROSE = [
  'description',
  'subtitle',
  'summary',
  'intro',
  'note',
  'footer',
  'footnote',
  'caption',
  'text',
  'details',
];
/** The kind of a block that names none, by the part that only this kind has. */
const BY_PART: readonly [string, string][] = [
  ...([
    ['columns', 'table'],
    ['rows', 'list'],
    ['items', 'list'],
    ['events', 'timeline'],
  ] as [string, string][]),
  ...([
    ['series', 'chart'],
    ['questions', 'choice'],
    ['options', 'choice'],
    ['tabs', 'tabs'],
  ] as [string, string][]),
  ...([
    ['text', 'text'],
    ['content', 'text'],
    ['value', 'stat'],
  ] as [string, string][]),
];
function wordsIn(v: Json, key = ''): string[] {
  if (typeof v === 'string') return LOOK.test(key) ? [] : [v];
  if (Array.isArray(v)) return v.flatMap((x) => wordsIn(x, key));
  return isObject(v) ? Object.entries(v).flatMap(([k, x]) => wordsIn(x, k)) : [];
}
