import type { CardRecord } from '@xinu/proto';
import { canonicalJson, sha256Hex } from '@xinu/proto/signing';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { KeyWanted } from './failed.ts';
import type { Draft, Use } from './manifest.ts';
import { type Stored, type SystemId, findSystem, findVersion } from './rows.ts';

/** So long a key may be. */
const MOST_CHARS = 4096;
/** Keys of systems that are gone, until the helper has let go of them. */
const GONE = 'sys-keys';

const account = ({ bot, slug }: SystemId): string => `sys:${bot}/${slug}`;
/**
 * The name of the key of this line at the helper. The origin and the place are in it, so a version that moves a key to
 * another site finds none there, and the owner is asked for one (rule 19).
 */
export const keyName = (id: SystemId, { origin, credential }: Use): string =>
  `system.${sha256Hex(canonicalJson([id.bot, id.slug, origin, { ...credential }])).slice(0, 40)}`;
const mark = (name: string): string => `key:${name}`;
const GIVEN = 'given';

const putMark = (t: Tx, of: string, stream: string, position: string, at: number): void =>
  void t
    .prepare('INSERT OR REPLACE INTO cursors (account_id, stream, position, created_at) VALUES (?, ?, ?, ?)')
    .run([of, stream, position, at]);
const markOf = (r: Reader, id: SystemId, name: string): string | null => {
  const row = r
    .prepare('SELECT position FROM cursors WHERE account_id = ? AND stream = ?')
    .get([account(id), mark(name)]);
  return row === undefined ? null : String(row['position']);
};

export interface KeyParts {
  clock: Clock;
  secrets: () => {
    get(name: string): Promise<string>;
    put(name: string, value: string): Promise<void>;
    drop(name: string): Promise<void>;
  };
}
type Form = Extract<CardRecord, { kind: 'secret_form' }>;

/** The keys that the owner gave for single lines of use. Only the daemon's own request ever holds one. */
export class SystemKeys {
  readonly #p: KeyParts;
  constructor(p: KeyParts) {
    this.#p = p;
  }

  async get(id: SystemId, use: Use): Promise<string> {
    const missing = (): KeyWanted =>
      new KeyWanted(
        use.name,
        `the key for ${new URL(use.origin).hostname} is missing. Its owner has a form for it`,
        'no_key',
      );
    try {
      const key = await this.#p.secrets().get(keyName(id, use));
      if (key === '') throw missing();
      return key;
    } catch (e) {
      if (e instanceof XinuError && e.code === 'not_found') throw missing();
      throw e;
    }
  }

  /**
   * One form for each key that this version needs and that nobody has given, in the talk of the system. After "Not now" its
   * steps ask no more by themselves: see `askAnew`.
   */
  askFor(t: Tx, s: Stored, { system }: Draft, threadId: string | null): void {
    if (threadId === null) return;
    const asked = new Set<string>();
    for (const use of system.uses ?? []) {
      const name = keyName(s, use);
      if (use.credential === undefined || asked.has(name)) continue;
      asked.add(name);
      const was = markOf(t, s, name);
      if (was === GIVEN || (was !== null && isAsked(t, was))) continue;
      const host = new URL(use.origin).hostname;
      const why = `“${system.name}” asks ${host} for data and needs: ${use.credential.label}.`;
      const card = t.putCard({
        ...{ kind: 'secret_form', threadId, createdBy: 'bot', labels: s.labels },
        body: {
          ...{ itemKind: 'code', bot: s.bot, once: host.slice(-40), keeps: true, why },
          fields: [{ name: 'code', secret: true }],
        },
        fallback: `${why} Update the Xinu app to give it, or do it on another device.`,
      });
      putMark(t, account(s), mark(name), card, this.#p.clock.now());
    }
  }

  /** The owner does something with it, or there is another version: "Not now" was said of what was before. */
  askAnew(t: Tx, id: SystemId): void {
    t.prepare(
      `DELETE FROM cursors WHERE account_id = ? AND stream GLOB 'key:*' AND position <> '${GIVEN}'
         AND position NOT IN (SELECT id FROM cards WHERE state = 'open')`,
    ).run([account(id)]);
  }

  /** The key of this line is not there, or its site does not take it: whatever was given before counts no more. */
  askAgain(t: Tx, s: Stored, draft: Draft, use: string): void {
    const line = draft.system.uses?.find((u) => u.name === use);
    if (line === undefined) return;
    t.prepare('DELETE FROM cursors WHERE account_id = ? AND stream = ? AND position = ?').run([
      ...[account(s), mark(keyName(s, line)), GIVEN],
    ]);
    this.askFor(t, s, draft, s.threadId);
  }

  /** Which key this form is for. Null: its system has gone, or asks for it no more. */
  behind(r: Reader, cardId: string): { id: SystemId; name: string } | null {
    const row = r
      .prepare(
        "SELECT account_id, stream FROM cursors WHERE position = ? AND account_id GLOB 'sys:*' AND stream GLOB 'key:*'",
      )
      .get([cardId]);
    const [, bot, slug] = /^sys:([^/]+)\/(.+)$/.exec(String(row?.['account_id'] ?? '')) ?? [];
    if (row === undefined || bot === undefined || slug === undefined) return null;
    const id = { bot, slug };
    const name = String(row['stream']).slice(mark('').length);
    const s = findSystem(r, id);
    const v = s === null || s.state === 'removed' ? null : findVersion(r, s, s.digest);
    const isWanted = v?.draft.system.uses?.some((u) => u.credential !== undefined && keyName(id, u) === name);
    return isWanted === true ? { id, name } : null;
  }

  /** The value goes to the helper and nowhere else. Then the form says that it is there. */
  async give(name: string, value: string): Promise<void> {
    const key = value.trim();
    if (key === '' || key.length > MOST_CHARS || /[^\x21-\x7e]/.test(key))
      throw new XinuError(
        'invalid_argument',
        'a key is one line of letters, digits and signs, with no space',
      );
    await this.#p.secrets().put(name, key);
  }
  given(t: Tx, card: Form): SystemId {
    const of = this.behind(t, card.id);
    if (of === null) throw tooLate();
    putMark(t, account(of.id), mark(of.name), GIVEN, this.#p.clock.now());
    return of.id;
  }

  /** In the transaction that forgets systems: the keys of those that are not there any more are owed to the helper. */
  leave(t: Tx): void {
    const lost = `FROM cursors WHERE account_id GLOB 'sys:*' AND stream GLOB 'key:*' AND NOT EXISTS (
      SELECT 1 FROM system_versions v WHERE cursors.account_id = 'sys:' || v.bot || '/' || v.slug)`;
    t.prepare(
      `INSERT OR REPLACE INTO cursors (account_id, stream, position, created_at)
       SELECT '${GONE}', substr(stream, 5), '', ? ${lost}`,
    ).run([this.#p.clock.now()]);
    t.prepare(`DELETE ${lost}`).run();
  }
  /** Those that are owed. One that fails is tried again the next night. */
  async drop(read: <T>(fn: (r: Reader) => T) => T, write: (fn: (t: Tx) => void) => void): Promise<void> {
    const names = read((r) => r.prepare('SELECT stream FROM cursors WHERE account_id = ?').all([GONE]));
    for (const { stream } of names) {
      await this.#p.secrets().drop(String(stream));
      write(
        (t) =>
          void t
            .prepare('DELETE FROM cursors WHERE account_id = ? AND stream = ?')
            .run([GONE, stream ?? null]),
      );
    }
  }
}
export const tooLate = (): XinuError =>
  new XinuError('conflict', 'This system does not ask for that key any more.', { reason: 'too_late' });
/** The form is there, or the owner has said "Not now" to it. One that was closed in any other way was never answered. */
const isAsked = (r: Reader, cardId: string): boolean =>
  r.prepare("SELECT 1 AS n FROM cards WHERE id = ? AND state IN ('open', 'resolved')").get([cardId]) !==
  undefined;
