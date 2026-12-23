import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import type { Json, JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { parseDocument, stringify } from 'yaml';
import { putNotice } from '../engine/health.ts';
import { type Reader, meta } from '../engine/rows.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { sameJson } from './case.ts';
import type { PolicyChanges } from './changes.ts';

const HEAD =
  '# A copy to read. What counts is in the database: a change made here waits until you confirm it in the app.\n';
const FILES = ['rules.yaml', 'grants.yaml'] as const;
type File = (typeof FILES)[number];
const MAX_BYTES = 1024 * 1024;
const MAX_ITEMS = 20;
const KINDS = ['thing_setting', 'bot_permission', 'provider_entry'] as const;
const GRANT_FIELDS = [
  ...['tool', 'operation', 'subject', 'bot', 'space', 'codeSource', 'coversTainted', 'coversDisclosure'],
];

export interface RulesFileParts {
  store: () => Store;
  clock: Clock;
  log: Logger;
  changes: PolicyChanges;
  /** `home/rules` in the data folder. */
  folder: string;
}

class Unreadable extends Error {}

/** Rule 21: `rules.yaml` and `grants.yaml` show the policy. An edit on the disk becomes a change that waits. */
export class RulesFiles {
  readonly #o: RulesFileParts;

  constructor(o: RulesFileParts) {
    this.#o = o;
  }

  /** After a confirmed change. An edit that nobody has read yet is read first, so that it is not written over. */
  write(): void {
    this.read();
    const text = this.#o.store().readTx((r) => ({
      'rules.yaml': HEAD + stringify({ items: itemsOf(r) }),
      'grants.yaml': HEAD + stringify({ grants: grantsOf(r) }),
    }));
    mkdirSync(this.#o.folder, { recursive: true, mode: 0o700 });
    for (const file of FILES) {
      // First what is expected, then the file: after a crash between the two it is only looked at once more.
      this.#o.store().tx((t) => this.#note(t, file, text[file]));
      const path = join(this.#o.folder, file);
      const fd = openSync(`${path}.new`, 'w', 0o600);
      try {
        writeSync(fd, text[file]);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(`${path}.new`, path);
    }
  }

  /** Stages whatever was changed on the disk since it was last written or read. */
  read(): void {
    for (const file of FILES) {
      let text: string | null;
      try {
        text = readFile(join(this.#o.folder, file));
      } catch (e) {
        text = '';
        this.#o.log.error('policy.rules_file', e, { file });
      }
      if (text === null) continue;
      const found = text;
      this.#o.store().tx((t) => {
        if (meta(t, noteKey(file)) === sha256Hex(found)) return;
        this.#note(t, file, found);
        try {
          t.savepoint(() => this.#stage(t, file, found));
        } catch (e) {
          this.#o.log.error('policy.rules_file', e, { file });
          tellUnreadable(t, file);
        }
      });
    }
  }

  #stage(t: Tx, file: File, text: string): void {
    const content = parse(text);
    const from = { file: `rules/${file}` };
    if (file === 'grants.yaml') {
      const there = grantsOf(t);
      for (const g of listIn(content, 'grants')) {
        // One that is there already, or was made narrower or taken out here, is changed in the app.
        const wanted = pick(g, GRANT_FIELDS);
        if (there.some((x) => sameJson(pick(x, GRANT_FIELDS), wanted))) continue;
        this.#o.changes.stage(t, [{ kind: 'grant', ...wanted }], from);
      }
      return;
    }
    const before = itemsOf(t);
    const after = listIn(content, 'items').map((i) => pick(i, ['kind', 'key', 'value']));
    const isSame = (a: JsonObject, b: JsonObject): boolean =>
      a['kind'] === b['kind'] && a['key'] === b['key'];
    const changed: JsonObject[] = [
      ...after.filter((a) => !before.some((b) => sameJson(a, b))),
      ...before.filter((b) => !after.some((a) => isSame(a, b))).map((b) => ({ ...b, value: null })),
    ];
    if (changed.some((c) => !KINDS.some((k) => k === c['kind']))) throw new Unreadable('an unknown kind');
    for (const kind of KINDS) {
      const items: Json[] = changed.filter((c) => c['kind'] === kind);
      for (let i = 0; i < items.length; i += MAX_ITEMS)
        this.#o.changes.stage(t, items.slice(i, i + MAX_ITEMS), from);
    }
  }

  #note(t: Tx, file: File, text: string): void {
    t.prepare(
      `INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    ).run([noteKey(file), sha256Hex(text), this.#o.clock.now()]);
  }
}

const noteKey = (file: File): string => `rules_file:${file}`;

/** Null when there is no such file. A link, a folder or a huge file is no rules file. */
function readFile(path: string): string | null {
  const s = lstatSync(path, { throwIfNoEntry: false });
  if (s === undefined) return null;
  if (!s.isFile() || s.size > MAX_BYTES) throw new Unreadable('no plain file of a sensible size');
  return readFileSync(path, 'utf8');
}

/** Plain data only: no aliases, no tags and no key twice. */
function parse(text: string): JsonObject {
  const doc = parseDocument(text, { schema: 'core', uniqueKeys: true, version: '1.2' });
  if (doc.errors.length > 0 || doc.warnings.length > 0) throw new Unreadable('no plain YAML');
  const v = doc.toJS({ maxAliasCount: 0 }) as unknown;
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Unreadable('no list of rules');
  return v as JsonObject;
}

function listIn(v: JsonObject, name: string): JsonObject[] {
  const list = v[name] ?? [];
  if (Object.keys(v).some((k) => k !== name) || !Array.isArray(list))
    throw new Unreadable('no list of rules');
  return list.map((x) => {
    if (typeof x !== 'object' || x === null || Array.isArray(x)) throw new Unreadable('no list of rules');
    return x;
  });
}

const pick = (v: JsonObject, fields: readonly string[]): JsonObject =>
  Object.fromEntries(Object.entries(v).filter(([k]) => fields.includes(k)));

const itemsOf = (r: Reader): JsonObject[] =>
  r
    .prepare(
      `SELECT kind, key, value FROM policy_items WHERE state = 'in_force' AND kind IN (${KINDS.map(() => '?').join()})
       ORDER BY kind, key`,
    )
    .all(KINDS)
    .map((i) => ({
      ...{ kind: String(i['kind']), key: String(i['key']) },
      value: JSON.parse(String(i['value'])) as Json,
    }));

const grantsOf = (r: Reader): JsonObject[] =>
  r
    .prepare("SELECT id, body, state FROM grants WHERE state <> 'revoked' AND scope = 'standing' ORDER BY id")
    .all()
    .flatMap((g) => {
      const body = JSON.parse(String(g['body'])) as JsonObject;
      if ('purged' in body) return [];
      const id = String(g['id']);
      const until = new Date(Number(body['notAfter'])).toISOString().slice(0, 10);
      return [{ id, state: String(g['state']), until, ...pick(body, GRANT_FIELDS) }];
    });

function tellUnreadable(t: Tx, file: File): void {
  const there = t
    .prepare(
      `SELECT 1 AS n FROM cards WHERE kind = 'notice' AND state = 'open'
         AND json_extract(body, '$.code') = 'rules_file_unreadable'`,
    )
    .get();
  if (there !== undefined) return;
  putNotice(t, {
    code: 'rules_file_unreadable',
    text: `The file rules/${file} was changed on the disk and cannot be read. The rules are as they were.`,
  });
}
