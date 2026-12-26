import type { Action, Block, Filter, JsonObject, Operand, Rule, Value, View, Worked } from '@xinu/proto';
import { nearest } from './form.ts';
import { checkAxis } from './charts.ts';
import {
  asAsk,
  asksBefore,
  asksForSecret,
  fieldAsksForSecret,
  isEngineStep,
  signedAct,
  speaksAsApp,
} from './labels.ts';
import { amountOf, dayIn } from './numbers.ts';
import { isOfTwo, standsOn } from './operands.ts';
import type { Report } from './report.ts';
import { isEmpty, isWorked, omit } from './rows.ts';
import { namesSource } from './source-rows.ts';

/** Where one part of a view names another: whether it is there, and whether it can be named so. */

type Bad = { blocks: ReadonlySet<string>; actions: ReadonlySet<string> };

const CONTROLS = ['choice', 'slider', 'stepper', 'picker', 'field'];
const LAYOUTS = ['section', 'columns', 'tabs', 'strip'];
const WITH_ROWS = [
  'list',
  'table',
  'timeline',
  'calendar',
  'chart',
  'board',
  'tree',
  'map',
  'media',
  'choice',
  'picker',
];

const SIDES: Partial<Record<Rule, string>> = {
  left: '`left` is `a` minus `b`: {"rule":"left","a":"1200 EUR","b":"id of a stat"}',
  per: '`per` is `a` for each `b`: {"rule":"per","a":"id of a stat","b":"4 people"}',
  until: '`until` is the days from today to `a`: {"rule":"until","a":"2027-03-23"}',
};

const quoted = (names: Iterable<string>): string => [...names].slice(0, 40).join(', ');

class Joints {
  readonly #view: View;
  readonly #bad: Bad;
  readonly #report: Report;
  readonly #ids: string[];
  readonly #types: Map<string, string>;

  constructor(view: View, bad: Bad, report: Report) {
    this.#view = view;
    this.#bad = bad;
    this.#report = report;
    this.#types = new Map(view.blocks.map((b) => [b.id, b.type]));
    this.#ids = [...this.#types.keys(), ...bad.blocks];
  }

  /** The id of a block as it is written there, or undefined with a fault. A left-out block is taken as it is. */
  block(id: string, path: string, kinds: readonly string[], what: string): string | undefined {
    const near = this.#ids.includes(id) ? id : this.#sameName(id);
    if (near === undefined) {
      const hint = nearest(id, this.#ids);
      const says = `there is no block ${JSON.stringify(id.slice(0, 40))}.${hint === undefined ? '' : ` Did you mean ${hint}?`}`;
      return this.#report.fault(path, 'no_such_block', `${says} The blocks: ${quoted(this.#ids)}`);
    }
    if (near !== id) this.#report.mended(path, 'named', near);
    const type = this.#types.get(near);
    if (type === undefined || type === 'left_out' || kinds.includes(type)) return near;
    return this.#report.fault(path, 'no_such_block', `${near} is a ${type}, and this must name ${what}`);
  }

  /** One block of that name in other letters, or with that title. */
  #sameName(id: string): string | undefined {
    const plain = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    const same = this.#ids.filter((x) => plain(x) === plain(id));
    if (same.length === 1) return same[0];
    const titled = this.#view.blocks.filter(
      (b) => 'title' in b && b.title !== undefined && plain(b.title) === plain(id),
    );
    return titled.length === 1 ? titled[0]?.id : undefined;
  }

  action(id: string, path: string): void {
    const all = (this.#view.actions ?? []).map((a) => a.id);
    if (all.includes(id) || this.#bad.actions.has(id)) return;
    const says = `there is no action ${JSON.stringify(id.slice(0, 40))}. Put it into \`actions\` of the view: {"id":${JSON.stringify(id.slice(0, 40))},"label":"...","does":{"ask":"..."}}`;
    this.#report.fault(path, 'no_such_action', says);
  }

  source(id: string, path: string): void {
    const all = (this.#view.sources ?? []).map((s) => s.id);
    if (all.includes(id)) return;
    this.#report.fault(
      path,
      'no_such_source',
      `there is no source ${JSON.stringify(id.slice(0, 40))} in \`sources\` of the view: "sources":[{"id":"…","name":"tracker","query":{…}}]`,
    );
  }

  filter(f: Filter | undefined, path: string): Filter | undefined {
    if (f?.control === undefined) return f;
    const control = this.block(f.control, `${path}.control`, CONTROLS, 'a control');
    return control === undefined ? f : { ...f, control };
  }

  value(v: Value | undefined, path: string): Value | undefined {
    if (!isWorked(v)) return v;
    if (v.from !== undefined) this.source(v.from.source, `${path}.from`);
    const asked = this.#sides(omit(v, 'result', 'total', 'missing'), path);
    if (v.of === undefined) return asked;
    if (v.of.source !== undefined) this.source(v.of.source, `${path}.of`);
    if (v.of.block === undefined) return asked;
    const block = this.block(v.of.block, `${path}.of`, WITH_ROWS, 'a block with rows');
    if (block === undefined) return asked;
    const field =
      v.of.field === undefined
        ? this.#onlySeries(block, v.rule, `${path}.of`)
        : this.#field(block, v.of.field, `${path}.of`);
    return { ...asked, of: { ...v.of, block, ...(field === undefined ? {} : { field }) } };
  }

  /** The two sides of `left`, `per` and `until`, and whether what a rule needs is there. */
  #sides(w: Worked, path: string): Worked {
    const { rule } = w;
    const lacks = (key: 'of' | 'a' | 'b', says: string): undefined =>
      this.#report.fault(`${path}.${key}`, 'missing', says);
    if (rule === undefined) return w;
    if (!isOfTwo(w)) {
      if (w.of === undefined) lacks('of', 'a rule needs its rows: "of":"block.field"');
      return w;
    }
    if (w.a === undefined) lacks('a', SIDES[rule] ?? '');
    if (w.b === undefined && rule !== 'until') lacks('b', SIDES[rule] ?? '');
    const side = (o: Operand | undefined, key: string): Operand | undefined => {
      if (typeof o === 'object') return this.value(o, `${path}.${key}`) as Operand;
      if (typeof o !== 'string' || amountOf(o) !== null || dayIn(o) !== null) return o;
      const dot = o.indexOf('.');
      const name = dot < 0 ? o : o.slice(0, dot);
      const id = this.#ids.includes(name) ? name : this.#sameName(name);
      if (id === undefined || id === name) return o;
      return this.#report.mended(`${path}.${key}`, 'named', id + (dot < 0 ? '' : o.slice(dot)));
    };
    const [a, b] = [side(w.a, 'a'), side(w.b, 'b')];
    return { ...w, ...(a === undefined ? {} : { a }), ...(b === undefined ? {} : { b }) };
  }

  /** A chart with one line has one thing to add up. */
  #onlySeries(id: string, rule: Rule | undefined, path: string): string | undefined {
    const block = this.#view.blocks.find((b) => b.id === id);
    if (block?.type !== 'chart' || block.series.length !== 1 || rule === undefined || rule === 'count')
      return undefined;
    return this.#report.mended(path, 'named', block.series[0]?.name);
  }

  /** The field of the rows of a block, in the letters the rows have. */
  #field(id: string, field: string, path: string): string {
    const block = this.#view.blocks.find((b) => b.id === id);
    const names = block === undefined ? [] : namesOf(block);
    if (names.includes(field)) return field;
    if (/^(values?|y)$/i.test(field) && block?.type === 'chart')
      return this.#onlySeries(id, 'sum', path) ?? field;
    const same = names.filter(
      (n) =>
        n.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') === field.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''),
    );
    return same.length === 1 && same[0] !== undefined ? this.#report.mended(path, 'named', same[0]) : field;
  }
}

function namesOf(b: Block): string[] {
  if (b.type === 'chart') return b.series.map((s) => s.name);
  if (b.type !== 'list' && b.type !== 'table') return [];
  return [...new Set(b.rows.flatMap((r) => [...Object.keys(r.cells ?? {}), ...Object.keys(r)]))];
}

/** Checks what every block and action names, and writes it as it is called. */
export function checkReferences(view: View, bad: Bad, report: Report): View {
  const j = new Joints(view, bad, report);
  const held = new Map<string, string>();
  const inLayout = (list: string[], path: string, owner: string): string[] =>
    list.flatMap((id) => {
      const found = j.block(
        id,
        path,
        [...new Set([...WITH_ROWS, ...CONTROLS, ...LAYOUTS, 'text', 'stat', 'drawing', 'button', 'timer'])],
        'a block',
      );
      if (found === undefined) return [];
      if (found === owner) return report.fault(path, 'no_such_block', 'a block cannot stand in itself') ?? [];
      // A block stands in one place: the first that names it.
      if (held.has(found)) return report.mended(path, 'lifted', []);
      held.set(found, owner);
      return [found];
    });
  const blocks = view.blocks.map((b): Block => {
    const path = `blocks.${b.id}`;
    const out: JsonObject = { ...b } as unknown as JsonObject;
    const put = (key: string, v: unknown): void => {
      if (v !== undefined) out[key] = v as never;
    };
    if (b.when !== undefined) put('when', whenOf(b.when, j, `${path}.when`));
    for (const key of ['aside', 'value', 'note', 'change', 'goal']) {
      const v = out[key] as Value | undefined;
      if (isWorked(v)) put(key, j.value(v, `${path}.${key}`));
    }
    if ('action' in b && b.action !== undefined) j.action(b.action, `${path}.action`);
    if ((b.type === 'list' || b.type === 'table') && b.where !== undefined)
      put('where', j.filter(b.where, `${path}.where`));
    if ((b.type === 'calendar' || b.type === 'chart') && b.rows !== undefined)
      put('rows', j.block(b.rows, `${path}.rows`, WITH_ROWS, 'a block with rows'));
    if (b.type === 'chart' && b.range !== undefined)
      put('range', j.block(b.range, `${path}.range`, ['choice'], 'a choice'));
    if (b.type === 'section' || b.type === 'columns' || b.type === 'strip')
      put('blocks', inLayout(b.blocks, `${path}.blocks`, b.id));
    if (b.type === 'tabs')
      put(
        'tabs',
        b.tabs.map((t) => ({ ...t, blocks: inLayout(t.blocks, `${path}.tabs`, b.id) })),
      );
    if (namesSource(b)) j.source(b.source, `${path}.source`);
    if (b.type === 'list')
      put(
        'rows',
        b.rows.map((r, i) => {
          const at = `${path}.rows[${i}]`;
          if (r.action !== undefined) j.action(r.action, `${at}.action`);
          const ends = { end: j.value(r.end, `${at}.end`), endNote: j.value(r.endNote, `${at}.endNote`) };
          return { ...r, ...Object.fromEntries(Object.entries(ends).filter(([, v]) => v !== undefined)) };
        }),
      );
    if (b.type === 'table') {
      for (const [i, r] of b.rows.entries())
        if (r.action !== undefined) j.action(r.action, `${path}.rows[${i}].action`);
      put(
        'columns',
        b.columns.map((c) => ({
          ...c,
          ...(c.parts === undefined
            ? {}
            : {
                parts: c.parts.map((p) => {
                  const control =
                    p.control === undefined
                      ? undefined
                      : j.block(p.control, `${path}.columns`, ['slider', 'stepper'], 'a slider');
                  return control === undefined ? p : { ...p, control };
                }),
              }),
        })),
      );
    }
    if (b.type === 'timeline' || b.type === 'calendar')
      for (const [i, e] of (b.events ?? []).entries())
        if (e.action !== undefined) j.action(e.action, `${path}.events[${i}].action`);
    return out as unknown as Block;
  });
  goingRound(blocks, report);
  const actions = view.actions?.map((a) => checkedAction(a, j));
  const aside = j.value(view.aside, 'aside');
  const now = {
    ...view,
    blocks,
    ...(actions === undefined ? {} : { actions }),
    ...(aside === undefined ? {} : { aside }),
  };
  return now.lead === undefined || view.blocks.some((b) => b.id === now.lead) ? now : withLead(now, report);
}

/** Stats that stand on each other never come to a number. */
function goingRound(blocks: readonly Block[], report: Report): void {
  const on = new Map(
    blocks.flatMap((b): [string, string[]][] =>
      b.type === 'stat' && isWorked(b.value) ? [[b.id, standsOn(b.value)]] : [],
    ),
  );
  const reaches = (from: string, to: string, seen: Set<string>): boolean =>
    (on.get(from) ?? []).some((next) => {
      if (next === to) return true;
      if (seen.has(next)) return false;
      seen.add(next);
      return reaches(next, to, seen);
    });
  for (const id of on.keys())
    if (reaches(id, id, new Set()))
      report.fault(
        `blocks.${id}.value`,
        'going_round',
        'it stands on itself; name another block, or the rows',
      );
}

/** `when` names a control by its field. */
function whenOf(f: Filter, j: Joints, path: string): Filter {
  const field = j.block(f.field, `${path}.field`, CONTROLS, 'a control');
  return field === undefined ? f : { ...f, field };
}

function withLead(view: View, report: Report): View {
  const { lead: asked = '', ...rest } = view;
  const found = nearest(
    asked,
    view.blocks.map((b) => b.id),
  );
  report.mended('lead', 'lead', found);
  return found === undefined ? rest : { ...rest, lead: found };
}

function checkedAction(a: Action, j: Joints): Action {
  const path = `actions.${a.id}.does`;
  const { local, record } = a.does;
  if (local !== undefined) {
    if (local.block === undefined) return a;
    const block = j.block(
      local.block,
      path,
      [...WITH_ROWS, ...CONTROLS, ...LAYOUTS, 'drawing', 'timer'],
      'a block',
    );
    return block === undefined ? a : { ...a, does: { local: { ...local, block } } };
  }
  if (record === undefined) return a;
  j.source(record.source, path);
  if (record.block !== undefined) j.block(record.block, path, WITH_ROWS, 'a block with rows');
  for (const control of Object.values(record.fields ?? {}))
    if (typeof control === 'string') j.block(control, `${path}.fields`, CONTROLS, 'a control');
  return a;
}

const NOT_THE_APP =
  'only the app asks for an approval, a finger or a code, and only the app says what it has checked. Say in your own words what the owner may ask you to do';

/**
 * Labels that could pass for the app's own acts, texts that speak as the app, and fields that ask for what belongs in
 * the vault (rules 15 and 16). An act that leaves the house may be asked for: it is then called what it is, a question.
 */
export function checkLabels(view: View, ctx: { by: 'bot' | 'engine' }, report: Report): View {
  const actions = view.actions?.map((a): Action => {
    const path = `actions.${a.id}`;
    if (ctx.by === 'engine' && isEngineStep(a)) return a;
    if (isEngineStep(a))
      report.fault(`${path}.does`, 'signed_act', 'this act is the app’s own; ask for it with a tool instead');
    const act = signedAct(a.label);
    if (act === null) return a;
    if (act === 'outward' && a.does.ask !== undefined)
      return report.mended(`${path}.label`, 'asks', { ...a, label: asAsk(a.label) });
    const says =
      act === 'approval'
        ? `${NOT_THE_APP}, such as "Find a date"`
        : 'a view cannot pay, buy, book or send. Let the tap ask you, {"ask":"Book the table"}, and the app shows the approval';
    report.fault(`${path}.label`, 'signed_act', says);
    return a;
  });
  if (ctx.by === 'bot') for (const b of view.blocks) checkWords(b, report);
  if (ctx.by === 'bot')
    for (const key of ['title', 'aside'] as const) {
      const said = view[key];
      if (typeof said === 'string' && speaksAsApp(said)) report.fault(key, 'speaks_as_app', NOT_THE_APP);
    }
  checkFields(view, report);
  return actions === undefined ? view : { ...view, actions };
}

/** Everything that a tap can choose is a label too, and no text is the app's. */
function checkWords(b: Block, report: Report): void {
  const path = `blocks.${b.id}`;
  const word = (v: unknown, at: string): void => {
    if (typeof v === 'string' && speaksAsApp(v)) report.fault(`${path}.${at}`, 'speaks_as_app', NOT_THE_APP);
  };
  const tap = (v: string | undefined, at: string): void => {
    if (v !== undefined && signedAct(v) === 'approval')
      report.fault(`${path}.${at}`, 'speaks_as_app', NOT_THE_APP);
    else word(v, at);
  };
  const own = b as unknown as Record<string, unknown>;
  for (const key of ['title', 'label', 'aside', 'note', 'means', 'strong', 'text', 'placeholder'])
    word(own[key], key);
  if (b.type === 'stat') word(b.value, 'value');
  if (b.type === 'choice' && b.kind !== 'quiz')
    for (const [i, o] of (b.options ?? []).entries()) tap(o.title, `options[${i}].title`);
  if (b.type === 'picker')
    for (const [i, o] of (b.options ?? []).entries()) tap(o.title, `options[${i}].title`);
  if (b.type === 'tabs') for (const [i, t] of b.tabs.entries()) tap(t.title, `tabs[${i}].title`);
  if (b.type === 'list')
    for (const [i, r] of b.rows.entries()) {
      (r.action === undefined ? word : tap)(r.title, `rows[${i}].title`);
      for (const key of ['detail', 'endNote', 'end', 'tag'] as const) word(r[key], `rows[${i}].${key}`);
    }
  if (b.type === 'table')
    for (const [i, r] of b.rows.entries())
      for (const [key, v] of Object.entries(r.cells))
        (r.action === undefined ? word : tap)(
          typeof v === 'string' ? v : undefined,
          `rows[${i}].cells.${key}`,
        );
  if (b.type === 'timeline' || b.type === 'calendar')
    for (const [i, e] of (b.events ?? []).entries()) {
      (e.action === undefined ? word : tap)(e.title, `events[${i}].title`);
      word(e.detail, `events[${i}].detail`);
    }
}

function checkFields(view: View, report: Report): void {
  const before = wordsBefore(view);
  for (const b of view.blocks)
    if (b.type === 'field' && (fieldAsksForSecret(b) || (before.get(b.id) ?? false)))
      report.fault(
        `blocks.${b.id}.label`,
        'asks_secret',
        'a view never asks for a password, a code, a card or a key. Leave the field out; the vault has its own form',
      );
}

/** The fields before which a text or a heading asks for a secret. */
function wordsBefore(view: View): Map<string, boolean> {
  const byId = new Map(view.blocks.map((b) => [b.id, b]));
  const out = new Map<string, boolean>();
  const walk = (ids: readonly string[], heading: string | undefined): void => {
    let asked = heading !== undefined && asksForSecret(heading);
    for (const id of ids) {
      const b = byId.get(id);
      if (b?.type === 'field' && asked) out.set(id, true);
      asked = b?.type === 'text' ? asksBefore(`${b.strong ?? ''} ${b.text}`) : false;
    }
  };
  walk([...byId.keys()], undefined);
  for (const b of view.blocks) {
    if (b.type === 'section') walk(b.blocks, b.title);
    if (b.type === 'columns' || b.type === 'strip') walk(b.blocks, undefined);
    if (b.type === 'tabs') for (const t of b.tabs) walk(t.blocks, t.title);
  }
  return out;
}

/** What the schema cannot say of a block by itself. */
export function checkShape(view: View, report: Report): void {
  let controls = 0;
  for (const b of view.blocks) {
    const path = `blocks.${b.id}`;
    if ([...CONTROLS, 'button', 'timer'].includes(b.type) && ++controls > MAX_CONTROLS)
      report.fault(path, 'too_many', `a view may have ${MAX_CONTROLS} controls`);
    if (b.type === 'chart') checkChart(b, view, path, report);
    if (b.type === 'table') checkColumns(b, path, report);
    if (b.type === 'calendar') checkDays(b, path, report);
    if (b.type === 'slider' && (b.max <= b.min || b.value < b.min || b.value > b.max))
      report.fault(`${path}.value`, 'out_of_range', '`value` must lie between `min` and `max`');
    if (b.type === 'stepper' && (b.value < (b.min ?? -Infinity) || b.value > (b.max ?? Infinity)))
      report.fault(`${path}.value`, 'out_of_range', '`value` must lie between `min` and `max`');
    if (b.type === 'choice') checkChoice(b, path, report);
    if (b.type === 'tree') {
      const ids = b.nodes.map((n) => n.id);
      for (const [i, n] of b.nodes.entries())
        if (n.to !== undefined && !ids.includes(n.to))
          report.fault(`${path}.nodes[${i}].to`, 'no_such_block', 'there is no node of that id');
    }
    if (b.type === 'timer' && b.seconds === undefined && b.until === undefined)
      report.fault(path, 'missing', 'a timer needs `seconds` or `until`');
  }
}
const MAX_CONTROLS = 8;

function checkChart(b: Extract<Block, { type: 'chart' }>, view: View, path: string, report: Report): void {
  const before = report.count;
  const { x = [] } = b;
  if (x.length === 0) {
    report.fault(
      `${path}.x`,
      'missing',
      b.rows === undefined
        ? 'a chart needs `x`: one name or date for each point'
        : 'the rows hold nothing under the field `by`',
    );
    return;
  }
  for (const s of b.series) {
    if (s.values === undefined)
      report.fault(`${path}.series`, 'missing', `the series ${JSON.stringify(s.name)} has no \`values\``);
    else if (s.values.length !== x.length)
      report.fault(
        `${path}.series`,
        'uneven',
        `the series ${JSON.stringify(s.name)} has ${s.values.length} values for ${x.length} points in \`x\`. Give each series one for each point, in the order of \`x\`, and null where it has none`,
      );
    else if (b.rows !== undefined && s.values.every((v) => v === null))
      report.fault(
        `${path}.series`,
        'no_such_field',
        `no row has a number under ${JSON.stringify(s.field ?? s.name)}`,
      );
  }
  if (report.count === before) checkAxis(b, view, path, report);
}

function checkColumns(b: Extract<Block, { type: 'table' }>, path: string, report: Report): void {
  const keys = b.columns.map((c) => c.key);
  if (new Set(keys).size < keys.length)
    report.fault(`${path}.columns`, 'same_id', 'two columns have one `key`');
  const cells = [...new Set(b.rows.flatMap((r) => Object.keys(r.cells)))];
  for (const [i, c] of b.columns.entries()) {
    const at = `${path}.columns[${i}]`;
    if (b.rows.length > 0 && b.rows.every((r) => isEmpty(r.cells[c.key])))
      report.fault(
        at,
        'no_such_field',
        `no row has a cell ${JSON.stringify(c.key)}. The cells: ${quoted(cells)}`,
      );
    const numeric = c.kind === 'money' || c.kind === 'number' || c.kind === 'percent' || c.kind === 'change';
    // A price may be told in words ("42,000 pts"), but not every one of them.
    if (
      numeric &&
      b.rows.length > 1 &&
      b.rows.every((r) => amountOf(r.cells[c.key]) === null) &&
      b.rows.some((r) => !isEmpty(r.cells[c.key]))
    )
      report.fault(at, 'no_numbers', `the column is of the kind ${c.kind ?? ''} and no cell is a number`);
  }
  for (const [i, c] of b.columns.entries()) {
    const twice = c.kind === 'sum' ? c.of?.find((k, at) => c.of?.indexOf(k) !== at) : undefined;
    if (twice !== undefined)
      report.lookAt(
        `${path}.columns[${i}].of names ${JSON.stringify(twice)} twice, and a column is added once.`,
      );
  }
  for (const key of b.total ?? [])
    if (!keys.includes(key))
      report.fault(`${path}.total`, 'no_such_field', `there is no column ${JSON.stringify(key)}`);
}

const DAY = /^\d{4}-\d\d-\d\d/;

function checkDays(b: Extract<Block, { type: 'calendar' }>, path: string, report: Report): void {
  const bare = [b.from, b.to, b.day].filter((d) => d !== undefined);
  if (bare.some((d) => !DAY.test(d))) {
    report.fault(path, 'bad_form', 'a day is written 2027-03-11');
    return;
  }
  if (b.kind === 'day' && b.day === undefined)
    report.fault(`${path}.day`, 'missing', 'a calendar of one day needs `day`');
  if (b.kind !== 'day' && (b.from === undefined || b.to === undefined))
    report.fault(path, 'missing', `a calendar of a ${b.kind} needs \`from\` and \`to\``);
  if (b.from !== undefined && b.to !== undefined && b.from > b.to)
    report.fault(`${path}.to`, 'out_of_range', '`to` lies before `from`');
  const [low, high] = b.kind === 'day' ? [b.day, b.day] : [b.from, b.to];
  for (const [i, e] of (b.events ?? []).entries()) {
    const day = DAY.exec(e.at)?.[0];
    if (day === undefined && b.kind !== 'day')
      report.fault(`${path}.events[${i}].at`, 'bad_form', 'an event needs its day: 2027-03-11T09:30');
    // It would be counted nowhere and seen by nobody.
    if (day !== undefined && low !== undefined && high !== undefined && (day < low || day > high))
      report.fault(
        `${path}.events[${i}].at`,
        'out_of_range',
        `${day} lies outside of what the calendar shows, ${low} to ${high}`,
      );
  }
}

function checkChoice(b: Extract<Block, { type: 'choice' }>, path: string, report: Report): void {
  if (b.kind === 'quiz') {
    if ((b.questions ?? []).length === 0)
      report.fault(`${path}.questions`, 'missing', 'a quiz needs `questions`');
    for (const [i, q] of (b.questions ?? []).entries())
      if (!q.options.includes(q.right))
        report.fault(
          `${path}.questions[${i}].right`,
          'not_one_of',
          'it must be one of the `options`, letter for letter',
        );
    return;
  }
  const names = (b.options ?? []).flatMap((o) => [o.id, o.title]);
  if (names.length === 0) report.fault(`${path}.options`, 'missing', 'a choice needs `options`');
  for (const v of b.value ?? [])
    if (!names.includes(v))
      report.fault(`${path}.value`, 'not_one_of', `there is no option ${JSON.stringify(v.slice(0, 40))}`);
}
