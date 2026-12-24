import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import type { JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { parseDocument, stringify } from 'yaml';
import { putNotice } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { idMaker } from '../ids.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import type { Bots } from './bots.ts';
import { sameJson } from './case.ts';
import type { PolicyChanges } from './changes.ts';
import {
  type FileState,
  GONE,
  RULES_FILES,
  type RulesFile,
  type Written,
  digestOf,
  keepState,
  readState,
} from './file-state.ts';
import { itemsInForce } from './signed-items.ts';
import { FILE_KINDS, mintFrom, settingItem, wholeEntry } from './staging.ts';
import type { FileLine } from './waiting.ts';

const HEAD =
  '# A copy to read. What counts is in the database: a change made here waits until you confirm it in the app.\n';
const LIST = { 'rules.yaml': 'items', 'grants.yaml': 'grants' } as const;
const MAX_BYTES = 1024 * 1024;
/** What one change shows (R-143). The rest follows when these have their answer. */
const MAX_LINES = 20;
const GRANT_ID = /^grt_[0-9A-Z]{26}$/;
const GRANT_FIELDS = [
  ...['tool', 'operation', 'subject', 'bot', 'space', 'codeSource', 'coversTainted', 'coversDisclosure'],
];

export interface RulesFileParts {
  store: () => Store;
  clock: Clock;
  log: Logger;
  changes: PolicyChanges;
  bots: Bots;
  newId: ReturnType<typeof idMaker>;
  /** `home/rules` in the data folder. */
  folder: string;
}

class Unusable extends Error {}

/** One entry of a file, or the same of the database. */
interface Entry {
  key: string;
  digest: string;
  content: JsonObject;
}

/**
 * Rule 21: `rules.yaml` and `grants.yaml` show the policy. An edit on the disk becomes a change that waits. Edits are
 * found by comparing with what the file held when it was written, so that a change made in the app meanwhile is never
 * taken for one. While an edit has no answer, and while a file cannot be read, nothing is written over it.
 */
export class RulesFiles {
  readonly #o: RulesFileParts;

  constructor(o: RulesFileParts) {
    this.#o = o;
  }

  /** Takes up what was changed on the disk, and writes each file again that has no open edit and is not up to date. */
  sync(): void {
    for (const file of RULES_FILES) {
      try {
        this.#sync(file);
      } catch (e) {
        this.#o.log.error('policy.rules_file', e, { file });
      }
    }
  }

  #sync(file: RulesFile): void {
    const path = join(this.#o.folder, file);
    const { store, clock } = this.#o;
    let text: string | null;
    try {
      text = readFile(path);
    } catch (e) {
      store().tx((t) => this.#refuse(t, file, 'no plain file', e));
      return;
    }
    const next = store().tx((t) => {
      let state = readState(t, file);
      if (text !== null && state.next?.text === sha256Hex(text)) state = { written: state.next, settled: {} };
      let lines: FileLine[];
      try {
        lines = text === null ? [] : t.savepoint(() => this.#linesOf(t, file, text, state));
        this.#o.changes.proposeFile(t, file, lines);
      } catch (e) {
        this.#refuse(t, file, sha256Hex(text ?? ''), e);
        return null;
      }
      delete state.refused;
      endNotice(t, file);
      const now = entriesOf(t, file);
      const upToDate =
        text !== null && state.written?.text === sha256Hex(text) && isSame(state.written.entries, now);
      if (lines.length > 0 || upToDate) {
        keepState(t, file, state, clock.now());
        return null;
      }
      const written = HEAD + stringify({ [LIST[file]]: now.map((e) => e.content) });
      state.next = { text: sha256Hex(written), entries: digests(now) };
      keepState(t, file, state, clock.now());
      return { written, state: state.next };
    });
    if (next === null || !this.#write(path, text, next.written)) return;
    store().tx((t) => keepState(t, file, { written: next.state, settled: {} }, clock.now()));
  }

  /** The edits without an answer. */
  #linesOf(t: Tx, file: RulesFile, text: string, state: FileState): FileLine[] {
    const base = state.written?.entries ?? {};
    const there = entriesIn(file, text);
    const now = new Map(entriesOf(t, file).map((e) => [e.key, e]));
    const isOpen = (key: string, digest: string): boolean =>
      base[key] !== digest && state.settled[key] !== digest;
    const lines: FileLine[] = [];
    for (const e of there) {
      const current = now.get(e.key);
      if (!isOpen(e.key, e.digest) || current?.digest === e.digest) continue;
      const line =
        file === 'rules.yaml' ? this.#itemLine(t, e, base, current) : this.#grantLine(t, e, base, current);
      if (line !== null) lines.push(line);
    }
    const keys = new Set(there.map((e) => e.key));
    for (const key of Object.keys(base)) {
      const current = now.get(key);
      if (keys.has(key) || current === undefined || state.settled[key] === GONE) continue;
      const { kind, key: name } = current.content;
      lines.push({
        ...{ key, digest: GONE },
        ...(file === 'rules.yaml'
          ? { item: settingItem({ kind, key: name, value: null } as JsonObject) }
          : { ends: key }),
      });
    }
    return lines.slice(0, MAX_LINES);
  }

  #itemLine(t: Tx, e: Entry, base: Written['entries'], current: Entry | undefined): FileLine | null {
    const item = settingItem(e.content);
    // The entry of a provider that changed in the app too keeps what was added there.
    const isMoved = current !== undefined && base[e.key] !== current.digest;
    const whole = isMoved ? wholeEntry(t, item) : item;
    if (sameJson(whole.value, current?.content['value'] ?? null)) return null;
    return { key: e.key, digest: e.digest, item: whole };
  }

  #grantLine(t: Tx, e: Entry, base: Written['entries'], current: Entry | undefined): FileLine | null {
    const wanted = pick(e.content, GRANT_FIELDS);
    if (current !== undefined && digestOf(pick(current.content, GRANT_FIELDS)) === digestOf(wanted)) {
      if (base[e.key] === undefined) return null;
      throw new Unusable('the state and the end of a grant are changed in the app');
    }
    const { newId, clock, bots } = this.#o;
    const { item, body } = mintFrom(t, [{ kind: 'grant', ...wanted }], {
      ...{ grantId: newId('grt'), now: clock.now(), bots },
    });
    const switches = { tainted: item.coversTainted === true, disclosure: item.coversDisclosure === true };
    return {
      ...{ key: e.key, digest: e.digest, grant: { body, switches } },
      ...(current === undefined ? {} : { ends: e.key }),
    };
  }

  /** The file stays as it is, and the owner hears of it once. */
  #refuse(t: Tx, file: RulesFile, what: string, e: unknown): void {
    const state = readState(t, file);
    if (state.refused === what) return;
    this.#o.log.error('policy.rules_file', e, { file });
    this.#o.changes.proposeFile(t, file, []);
    keepState(t, file, { ...state, refused: what }, this.#o.clock.now());
    const why = e instanceof Unusable || e instanceof XinuError ? e.message : 'it cannot be read';
    endNotice(t, file);
    putNotice(t, {
      code: CODE,
      text: `${lead(file)} was changed on the disk and cannot be used: ${why}. The rules are as they were. Correct the file, or delete it to get a new copy.`,
    });
  }

  /** False when somebody has changed the file since it was read: it is looked at again first. */
  #write(path: string, before: string | null, text: string): boolean {
    mkdirSync(this.#o.folder, { recursive: true, mode: 0o700 });
    const fresh = `${path}.new`;
    rmSync(fresh, { force: true });
    const fd = openSync(fresh, 'wx', 0o600);
    try {
      writeSync(fd, text);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    if (readFile(path) !== before) {
      rmSync(fresh, { force: true });
      return false;
    }
    renameSync(fresh, path);
    return true;
  }
}

/** Null when there is no such file. A link, a folder or a huge file is no rules file. */
function readFile(path: string): string | null {
  const s = lstatSync(path, { throwIfNoEntry: false });
  if (s === undefined) return null;
  if (!s.isFile() || s.size > MAX_BYTES) throw new Unusable('it is no plain file of a sensible size');
  return readFileSync(path, 'utf8');
}

/** Plain data only: no aliases, no tags and no key twice. */
function parse(text: string): JsonObject {
  const doc = parseDocument(text, { schema: 'core', uniqueKeys: true, version: '1.2' });
  if (doc.errors.length > 0 || doc.warnings.length > 0) throw new Unusable('it is no plain YAML');
  let v: unknown;
  try {
    v = doc.toJS({ maxAliasCount: 0 });
  } catch {
    throw new Unusable('it is no plain YAML');
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Unusable('it holds no list');
  return v as JsonObject;
}

function entriesIn(file: RulesFile, text: string): Entry[] {
  const v = parse(text);
  const list = v[LIST[file]] ?? [];
  if (Object.keys(v).some((k) => k !== LIST[file]) || !Array.isArray(list))
    throw new Unusable('it holds no list');
  const entries = list.flatMap((x) => {
    if (typeof x !== 'object' || x === null || Array.isArray(x)) throw new Unusable('an entry is no entry');
    return file === 'rules.yaml' ? itemIn(x) : [grantIn(x)];
  });
  if (new Set(entries.map((e) => e.key)).size < entries.length) throw new Unusable('an entry is there twice');
  return entries;
}

/** An item without a value is one that is gone. */
function itemIn(x: JsonObject): Entry[] {
  const { key, value = null } = x;
  const kind = FILE_KINDS.find((k) => k === x['kind']);
  if (
    kind === undefined ||
    typeof key !== 'string' ||
    Object.keys(x).some((k) => !['kind', 'key', 'value'].includes(k))
  )
    throw new Unusable('an entry is none that a file can change');
  return value === null ? [] : [entry(`${kind} ${key}`, { kind, key, value })];
}

function grantIn(x: JsonObject): Entry {
  if (Object.keys(x).some((k) => !['id', 'state', 'until', ...GRANT_FIELDS].includes(k)))
    throw new Unusable('an entry is no grant');
  if (x['id'] === undefined) return entry(`new ${digestOf(x)}`, x);
  if (typeof x['id'] !== 'string' || !GRANT_ID.test(x['id']))
    throw new Unusable('an entry has no id of a grant');
  return entry(x['id'], x);
}

const entry = (key: string, content: JsonObject): Entry => ({ key, digest: digestOf(content), content });
const digests = (all: readonly Entry[]): Written['entries'] =>
  Object.fromEntries(all.map((e) => [e.key, e.digest]));
function isSame(written: Written['entries'], now: readonly Entry[]): boolean {
  return Object.keys(written).length === now.length && now.every((e) => written[e.key] === e.digest);
}
const pick = (v: JsonObject, fields: readonly string[]): JsonObject =>
  Object.fromEntries(Object.entries(v).filter(([k]) => fields.includes(k)));

const entriesOf = (r: Reader, file: RulesFile): Entry[] =>
  file === 'rules.yaml'
    ? itemsInForce(r)
        .filter((i) => FILE_KINDS.some((k) => k === i.kind))
        .map(({ kind, key, value }) => entry(`${kind} ${key}`, { kind, key, value }))
    : grantsThere(r);

const grantsThere = (r: Reader): Entry[] =>
  r
    .prepare("SELECT id, body, state FROM grants WHERE state <> 'revoked' AND scope = 'standing' ORDER BY id")
    .all()
    .flatMap((g) => {
      const body = JSON.parse(String(g['body'])) as JsonObject;
      if ('purged' in body) return [];
      const until = new Date(Number(body['notAfter'])).toISOString().slice(0, 10);
      const id = String(g['id']);
      return [entry(id, { id, state: String(g['state']), until, ...pick(body, GRANT_FIELDS) })];
    });

const CODE = 'rules_file_unreadable';
const lead = (file: RulesFile): string => `The file rules/${file}`;
/** When the file can be used again, nothing is left to say. */
function endNotice(t: Tx, file: RulesFile): void {
  const open = t
    .prepare(
      `SELECT id FROM cards WHERE kind = 'notice' AND state = 'open' AND json_extract(body, '$.code') = ?
         AND json_extract(body, '$.text') LIKE ? || ' %'`,
    )
    .all([CODE, lead(file)]);
  for (const { id } of open) t.updateCard(String(id), { state: 'superseded' });
}
