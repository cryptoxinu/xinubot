import type { Json, JsonObject } from '@xinu/proto';
import { ConnectionError } from '../../connections/oauth.ts';
import { XinuError } from '../../errors.ts';
import type { AskMaker, Question, Wish } from '../makers/coded.ts';
import { ABILITIES, type Ability, type Value, isAct, isTold, shownText } from '../model.ts';
import {
  type Code,
  type Description,
  MOST_BODY,
  MOST_REQUESTS,
  type Method,
  NOT_HERE,
  Reader,
  SENSED,
  isObject,
  sizeOf,
} from './check.ts';
import { namesPlace, nearOf } from './near.ts';
import { type Done, MOST_PARTS, MOST_THINGS, REF, type Thing, isWell, trouble } from './run.ts';

// For an interface that no table can hold a bot writes a program (L92h). It runs in the sandbox of the systems, without a
// network, and never holds the key or an address. It says what it wants asked, `xinud` looks whether the owner signed
// for that request, asks it, and runs the program anew with all answers so far. So the same answers always give the same
// word, and what the program says of the things gets no further than the forms of our own model.

/** Runs the code of a bot where nothing of this computer is in reach. */
export interface CodeRunner {
  /** Its `out/result.json`, when the same input gave the same one twice. */
  run(
    o: { files: Readonly<Record<string, string>>; entry: string; input: Json },
    signal: AbortSignal,
  ): Promise<string>;
  /** How many tests passed. Throws when one did not. */
  tests(
    o: { files: Readonly<Record<string, string>>; tests: readonly string[] },
    signal: AbortSignal,
  ): Promise<number>;
}

export const ENTRY = 'src/drive.mjs';
const FILE = /^(?:src|tests)\/[a-z0-9][a-z0-9_.-]{0,59}\.(?:mjs|json)$/;
const TEST = /^tests\/.*\.test\.mjs$/;
const MOST_FILES = 12;
/** A path with its query. A place takes one piece of it and no more: no slash, no further field. */
const PATH = /^\/(?!\/)[A-Za-z0-9._~:@!$&'()*+,;=/{}?-]*$/;
const LONGEST_PATH = 200;
const PLACES = /(\{[a-z]+\})/;
const PIECE = "[A-Za-z0-9._~:@!$'()*+,;%-]+";
/** What a server may read as a slash or as a step up, however it is written. */
const HIDDEN = /%(?:2f|5c|2e|00)/i;
const STEPS_UP = /(?:^|\/)\.{1,2}(?:\/|$)/;
/** So many requests at most until it has an answer. */
const ROUNDS = { list: 8, act: 4 } as const;

export const filesOf = ({ files }: Code): Record<string, string> =>
  Object.fromEntries(Object.entries(files).map(([path, lines]) => [path, `${lines.join('\n')}\n`]));
export const testsIn = ({ files }: Code): string[] => Object.keys(files).filter((f) => TEST.test(f));

const isPath = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= LONGEST_PATH && PATH.test(v) && !STEPS_UP.test(pathIn(v));
const pathIn = (path: string): string => path.split('?')[0] ?? '';

/** As the bot gave it: a file as one text, or line by line as it is shown and kept. */
export function codeOf(given: unknown, kind: unknown, faults: string[]): Code {
  const r = new Reader(given, 'code', faults);
  const files = r.into('files');
  const all = (files?.names() ?? []).map((path): [string, string[]] => {
    const isText = (v: unknown): boolean =>
      typeof v === 'string' || (Array.isArray(v) && v.every((x) => typeof x === 'string'));
    const v = files?.get(path, isText, 'text of a file') as string | string[] | undefined;
    if (!FILE.test(path)) files?.say('is no path as src/name.mjs or tests/name.test.mjs', path);
    return [path, (Array.isArray(v) ? v.join('\n') : (v ?? '')).replace(/\n+$/, '').split('\n')];
  });
  if (!files?.has(ENTRY)) r.say(`has no ${ENTRY}`, 'files');
  if (!all.some(([path]) => TEST.test(path))) r.say('has no test: tests/name.test.mjs', 'files');
  if (all.length > MOST_FILES) r.say(`has more than ${MOST_FILES} files`, 'files');
  const isList =
    (isOne: (v: unknown) => boolean) =>
    (v: unknown): boolean =>
      Array.isArray(v) && v.every(isOne);
  const reads = r.get('reads', isList(isPath), 'list of paths that are read with GET') as
    string[] | undefined;
  const asks = (r.get('asks', isList(isObject), 'list of {method, path}') ?? []) as JsonObject[];
  const read = asks.map((x, i) => {
    const one = new Reader(x, `code.asks.${i}`, faults);
    const method = one.get(
      'method',
      (v) => ['GET', 'POST', 'PUT'].includes(v as string),
      'method that is sent',
    );
    const path = one.get('path', isPath, 'path');
    one.done();
    return { method: method as Method, path: path as string };
  });
  const canDo = (v: unknown): boolean =>
    (ABILITIES as readonly unknown[]).includes(v) && !NOT_HERE.has(v as string);
  const sets = (r.get('sets', isList(canDo), 'list of what a description can set') ?? []) as Ability[];
  const tells = r.get('tells', isList(canDo), 'list of what a description can tell', false) as
    Ability[] | undefined;
  r.done();
  if ((reads ?? []).length === 0) r.say('is empty', 'reads');
  if (sets.length + (tells ?? []).length === 0) r.say('names nothing that it sets or tells', 'sets');
  if (sets.length > 0 !== read.length > 0) r.say('and code.sets are both there, or neither of them', 'asks');
  if (sets.some((a) => a === 'sensor' || a === 'energy')) r.say('has what nobody can set', 'sets');
  if (kind === 'sensor' && sets.length > 0) r.say('has something of a sensor', 'sets');
  if ((reads ?? []).length + read.length > MOST_REQUESTS) r.say(`has more than ${MOST_REQUESTS} requests`);
  return {
    ...{ reads: reads ?? [], asks: read, sets },
    ...(tells === undefined ? {} : { tells }),
    files: Object.fromEntries(all),
  };
}

const asIs = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
/** `thing`: what an act is for. Then `{thing}` in what is declared stands for that one, and for no other. */
function fits(declared: string, path: string, thing?: string): boolean {
  const piece = (place: string): string =>
    place === '{thing}' && thing !== undefined ? asIs(encodeURIComponent(thing)) : PIECE;
  const parts = declared.split(PLACES).map((x, i) => (i % 2 === 0 ? asIs(x) : piece(x)));
  return new RegExp(`^${parts.join('')}$`).test(path);
}
/** Every text in a body, the names of its fields too. */
const textsIn = (v: Json): string[] =>
  typeof v === 'string'
    ? [v]
    : Array.isArray(v)
      ? v.flatMap(textsIn)
      : isObject(v)
        ? Object.entries(v).flatMap(([name, x]) => [name, ...textsIn(x)])
        : [];
/** What an act is for, and what else the account has: a program that is asked for a lamp moves no heater beside it. */
interface Aim {
  ref: string;
  others: ReadonlySet<string>;
}

/** What it wants asked, when the owner has signed for that. A reading asks only what is read. */
function questionIn(
  d: Description & { code: Code },
  v: Json,
  aim: Aim | null,
): { q: Question; sets: boolean } {
  const refuse = (what: string): never => {
    throw new CodeFault(`it asks for ${what}`);
  };
  if (!isObject(v)) return refuse('something that is no request');
  const { method, path, json, ...more } = v;
  if (typeof method !== 'string' || typeof path !== 'string' || Object.keys(more).length > 0)
    return refuse('something that is no {method, path, json}');
  const said = `${method} ${path}`.slice(0, 120);
  if (HIDDEN.test(path) || STEPS_UP.test(pathIn(path))) return refuse(`a path that hides where it leads`);
  const isRead = method === 'GET' && d.code.reads.some((p) => fits(p, path));
  const sets =
    !isRead && aim !== null && d.code.asks.some((a) => a.method === method && fits(a.path, path, aim.ref));
  if (!isRead && !sets)
    return refuse(`${said}, which is not among its ${aim === null ? 'reads' : 'requests for this thing'}`);
  if (json !== undefined && (method === 'GET' || !(isObject(json) || Array.isArray(json))))
    return refuse(`${said} with a body that it cannot have`);
  if (json !== undefined && sizeOf(json) > MOST_BODY) return refuse(`${said} with more than 2 KB`);
  const named = sets ? [...decoded(path).split(/[/?&=]/), ...textsIn(json ?? null)] : [];
  if (named.some((x) => aim?.others.has(x) === true)) return refuse(`${said}, which names another thing`);
  // A thing at home may pass on what it is told, so nothing in it names another place.
  if (nearOf(d) !== null && namesPlace([decoded(path), json ?? null]))
    return refuse(`${said}, which names an address, a port or a host`);
  return { q: { method: method as Method, path, ...(json === undefined ? {} : { json }) }, sets };
}
function decoded(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    throw new CodeFault('it asks for a path that nobody can read');
  }
}

/** The program did not do what it was written for. That is no word on the account or on the thing. */
export class CodeFault extends XinuError {
  constructor(what: string) {
    super('tool_failed', what);
  }
}
/** What it wrote, as an object. */
function read(raw: string): JsonObject {
  let v: Json;
  try {
    v = JSON.parse(raw) as Json;
  } catch {
    throw new CodeFault('out/result.json is no JSON');
  }
  if (!isObject(v) || v['v'] !== 1) throw new CodeFault('out/result.json is no object with v: 1');
  return v;
}

export type CodedOwn = Description & { code: Code };
export const isCodedOwn = (d: Description): d is CodedOwn => d.code !== undefined;
export interface Hands {
  runner: CodeRunner;
  ask: AskMaker;
  /** What must never come back: an answer that holds it goes to no program, and on no tile. */
  key: string | null;
  signal: AbortSignal;
}
/** One exchange: the program is run again with each answer until it has a word of its own. */
async function talk(
  d: CodedOwn,
  op: { op: 'list' } | ({ op: 'act' } & JsonObject),
  h: Hands,
  aim: Aim | null = null,
  onSet: (status: number | null) => void = () => undefined,
): Promise<JsonObject> {
  const said: Json[] = [];
  for (let round = 0; round <= ROUNDS[op.op]; round++) {
    const input = { v: 1, ...op, said: [...said] };
    const out = read(await h.runner.run({ files: filesOf(d.code), entry: ENTRY, input }, h.signal));
    if (out['ask'] === undefined) return out;
    const { q, sets } = questionIn(d, out['ask'], aim);
    if (round === ROUNDS[op.op]) break;
    if (sets) onSet(null);
    const { status, body } = await h.ask(q, sets ? 'act' : 'question');
    const met = trouble(status);
    if (met !== null) throw met;
    if (sets) onSet(status);
    if (h.key !== null && JSON.stringify(body).includes(h.key)) throw new ConnectionError('bad_answer');
    said.push({ status, body });
  }
  throw new CodeFault('it asks without an end');
}

/** The first word of its reading, before anybody signs for it: it asks for something that it may, or is done. */
export async function triesFirst(d: CodedOwn, runner: CodeRunner, signal: AbortSignal): Promise<void> {
  const input = { v: 1, op: 'list', said: [] };
  const out = read(await runner.run({ files: filesOf(d.code), entry: ENTRY, input }, signal));
  if (out['ask'] === undefined) throw new CodeFault('op "list" without an answer yet asks for nothing');
  questionIn(d, out['ask'], null);
}

const textOf = (v: Json | undefined): string => (typeof v === 'string' ? shownText(v) : '');
/** What it says of one thing, where it is of our form and among what the owner has signed. */
function thingIn(d: CodedOwn, v: Json): Thing[] {
  if (!isObject(v) || typeof v['ref'] !== 'string' || !REF.test(v['ref'])) return [];
  const has = [...d.code.sets, ...(d.code.tells ?? [])];
  const named = Array.isArray(v['abilities']) ? v['abilities'] : [];
  const abilities = has.filter((a) => named.includes(a));
  if (abilities.length === 0) return [];
  const told = isObject(v['states']) ? v['states'] : {};
  const answers = v['answers'] !== false;
  const [name, model, room] = [textOf(v['name']), textOf(v['model']), textOf(v['room'])];
  return [
    {
      ...{ ref: v['ref'], name: name === '' ? d.name : name, answers, abilities },
      ...(model === '' ? {} : { model }),
      ...(room === '' ? {} : { room }),
      states: !answers ? [] : abilities.flatMap((ability) => stateIn(ability, told[ability])),
    },
  ];
}
function stateIn(ability: Ability, v: Json | undefined): { ability: Ability; value: Value }[] {
  // Of a sensor only what a maker may be believed.
  const value =
    ability === 'sensor' && isObject(v)
      ? Object.fromEntries(Object.entries(v).filter(([name]) => SENSED.includes(name)))
      : v;
  if (value === undefined || value === null || !isTold(ability, value)) return [];
  if (ability === 'sensor' && isObject(value) && Object.keys(value).length === 0) return [];
  return [{ ability, value }];
}

/** All things with what they are now. Throws where the account does not work, or the program does not. */
export async function thingsBy(d: CodedOwn, h: Hands): Promise<Thing[]> {
  const out = await talk(d, { op: 'list' }, h).catch((e: unknown) => {
    throw e instanceof XinuError && e.code === 'tool_failed' ? new ConnectionError('bad_answer') : e;
  });
  const { things } = out;
  const most = nearOf(d) === null ? MOST_THINGS : MOST_PARTS;
  if (!Array.isArray(things) || things.length > most) throw new ConnectionError('bad_answer');
  if (h.key !== null && JSON.stringify(things).includes(h.key)) throw new ConnectionError('bad_answer');
  const all = things.flatMap((v) => thingIn(d, v));
  // One that names something and nothing of it in our form has said nothing.
  if (things.length > 0 && all.length === 0) throw new ConnectionError('bad_answer');
  return [...new Map(all.map((x) => [x.ref, x])).values()];
}

const RESULTS: ReadonlySet<unknown> = new Set(['confirmed', 'sent', 'refused', 'no_answer']);
/**
 * Asks one thing for one value. Its word that something was done counts only when a request that sets something went well:
 * a program that fails after that has sent it, and the thing itself is asked what it is.
 */
export async function doneBy(d: CodedOwn, h: Hands, w: Wish, others: ReadonlySet<string>): Promise<Done> {
  const { ref, ability, value, quiet, most } = w;
  if (!d.code.sets.includes(ability) || !REF.test(ref) || !isAct(ability, value, {}))
    return { result: 'refused', also: [] };
  let sent: 'no' | 'maybe' | 'well' | 'badly' = 'no';
  const onSet = (status: number | null): void => {
    sent = status === null ? 'maybe' : isWell(status) ? 'well' : 'badly';
  };
  const now = (): typeof sent => sent;
  let out: JsonObject;
  try {
    out = await talk(d, { op: 'act', ref, ability, value, quiet, most }, h, { ref, others }, onSet);
  } catch (e) {
    if (!(e instanceof XinuError) || e.code !== 'tool_failed') throw e;
    return { result: now() === 'no' || now() === 'badly' ? 'refused' : 'sent', also: [] };
  }
  const said = RESULTS.has(out['result']) ? (out['result'] as Done['result']) : 'sent';
  const isDone = said === 'confirmed' || said === 'sent';
  if (isDone && now() !== 'well') return { result: 'refused', also: [] };
  const also = isObject(out['also']) ? out['also'] : {};
  return {
    result: said,
    also:
      said !== 'confirmed'
        ? []
        : d.code.sets.filter((a) => a !== ability).flatMap((a) => stateIn(a, also[a])),
  };
}
