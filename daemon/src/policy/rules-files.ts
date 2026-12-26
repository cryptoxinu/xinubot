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
import { stringify } from 'yaml';
import { putNotice } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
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
import { type Entry, GRANT_FIELDS, LIST, Unusable, entriesIn, entry, onLine } from './rules-text.ts';
import { itemsInForce } from './signed-items.ts';
import { FILE_KINDS, settingItem, wholeEntry } from './staging.ts';
import type { FileLine } from './waiting.ts';

const HEAD =
  '# A copy to read. What counts is in the database: a change made here waits until you confirm it in the app.\n';
const MAX_BYTES = 1024 * 1024;
/** What one change shows (R-143). The rest follows when these have their answer. */
const MAX_LINES = 20;
export interface RulesFileParts {
  store: () => Store;
  clock: Clock;
  log: Logger;
  changes: PolicyChanges;
  /** `home/rules` in the data folder. */
  folder: string;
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
      const isItem = file === 'rules.yaml';
      const line = onLine(isItem ? e.valueLine : e.line, () =>
        isItem ? this.#itemLine(t, e, base, current) : this.#grantLine(e, base, current),
      );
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

  #grantLine(e: Entry, base: Written['entries'], current: Entry | undefined): null {
    const wanted = pick(e.content, GRANT_FIELDS);
    const isSame =
      current !== undefined && digestOf(pick(current.content, GRANT_FIELDS)) === digestOf(wanted);
    if (isSame && base[e.key] === undefined) return null;
    throw new Unusable(
      'what a bot may do without asking is a term of a mandate, which is changed in the app',
    );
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

/** The files of `home/rules/` with something of the owner's that has no answer yet, or that cannot be used. */
export interface RulesEdits {
  /** Made on the same rules as the older data has. So a way back brings the file along, and it asks again. */
  edits: RulesFile[];
  /** Made on others, or nobody can say so. A file holds all rules, and some of these are not in force there. */
  lies: RulesFile[];
}
/** `r`: the data that was in force with this `home/`, `older` the data that comes back. Null: it cannot be read. */
export function rulesEdits(r: Reader | null, older: Reader | null, home: string): RulesEdits {
  const found: RulesEdits = { edits: [], lies: [] };
  for (const file of RULES_FILES) {
    try {
      const text = readFile(join(home, 'rules', file));
      if (text === null) continue;
      const base = baseOf(r, file, sha256Hex(text));
      if (base === 'untouched') continue;
      const then = older === null ? null : (readState(older, file).written?.entries ?? null);
      const isSameBase = base !== null && then !== null && sameJson(base, then);
      found[isSameBase ? 'edits' : 'lies'].push(file);
    } catch {
      // What is no plain file was told, and is not brought along.
      found.lies.push(file);
    }
  }
  return found;
}
/** What a file with this text was made from. Null: the data says it in another way. */
function baseOf(r: Reader | null, file: RulesFile, text: string): Written['entries'] | 'untouched' | null {
  try {
    const { written, next } = r === null ? { written: null } : readState(r, file);
    return [written?.text, next?.text].includes(text) ? 'untouched' : (written?.entries ?? null);
  } catch {
    return null;
  }
}

/** Null when there is no such file. A link, a folder or a huge file is no rules file. */
function readFile(path: string): string | null {
  const s = lstatSync(path, { throwIfNoEntry: false });
  if (s === undefined) return null;
  if (!s.isFile() || s.size > MAX_BYTES) throw new Unusable('it is no plain file of a sensible size');
  return readFileSync(path, 'utf8');
}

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
