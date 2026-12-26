import type { Actor, HomeRepo, HomeView } from '../bots/home-repo.ts';
import { botOf } from '../bots/home-paths.ts';
import { putNotice } from '../engine/health.ts';
import { XinuError } from '../errors.ts';
import type { IdPrefix } from '../ids.ts';
import type { Logger } from '../log.ts';
import type { Clock, ForgetEntry, PurgePlace, RevocationLedger } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { type Ledger, noted } from './ledger.ts';
import { LEAST } from './purge/texts.ts';
import { type Match, holds, matchOf, plain, putTombstone } from './tombstones.ts';
import type { Reader } from './types.ts';

export const FORGOTTEN = 'memory_forgotten';

export interface ForgetParts {
  clock: Clock;
  log: () => Logger;
  store: () => Store;
  ledger: Ledger;
  newId: (p: IdPrefix) => string;
  home: () => HomeRepo;
  places: () => readonly PurgePlace[];
  revocations: () => RevocationLedger | null;
}

/** The ids that memory itself keeps rows for, and where. */
const OWN: Readonly<Record<string, string>> = { fct_: 'facts', chk_: 'chunks', msg_: 'messages' };

const isMessage = (ref: string): boolean => ref.startsWith('msg_');
const keptFrom = (ledger: Ledger, r: Reader, ref: string): string[] =>
  isMessage(ref) ? ledger.fromMessage(r, ref).map((f) => f.id) : [];

function wordsFor(refs: readonly string[]): string {
  if (refs.length > 1) return `${refs.length} things forgotten.`;
  // The thread is the owner's to read, and a bot reads it too while it works in there.
  return refs.every(isMessage)
    ? 'Forgotten. No bot finds this message again. Its words still stand in this thread.'
    : 'Forgotten.';
}

/**
 * Forgetting (rules 22 and 23). At once nobody is shown the thing any more; its rows stay for an undo. Then the line for
 * older copies of the database is written, and the words leave the files that the bots begin with. What a stop cuts off
 * after the first step is done at the next start.
 */
export class Forgetter {
  readonly #p: ForgetParts;
  constructor(p: ForgetParts) {
    this.#p = p;
  }

  /** `where` the owner said it, for the line with the undo. */
  async forget(
    refs: readonly string[],
    reason: string,
    where: { threadId?: string; messageId?: string } = {},
  ): Promise<{ tombstoneId: string }> {
    const tombstoneId = this.#p.store().tx((t) => this.begin(t, refs, reason, where));
    await this.#finish(tombstoneId);
    return { tombstoneId };
  }
  /**
   * The first step, in the caller's transaction. `redo` does the rest. `said`: as `matchOf` has it. `messageId`: in which
   * the owner asked for it.
   */
  begin(
    t: Tx,
    named: readonly string[],
    reason: string,
    { threadId, messageId, said = true }: { threadId?: string; messageId?: string; said?: boolean } = {},
  ): string {
    if (named.length === 0) throw new XinuError('invalid_argument', 'nothing is named', { field: 'refs' });
    const { newId, clock, ledger, places } = this.#p;
    for (const ref of named) this.#requireOwner(t, ref);
    // What was kept from a message goes with it, as in a purge.
    const refs = [...new Set(named.flatMap((ref) => [ref, ...keptFrom(ledger, t, ref)]))];
    const tombstoneId = newId('tmb');
    const match = matchOf(t, refs, { said });
    const kind = refs.every((r) => r.startsWith('fct_')) ? 'fact' : 'item';
    putTombstone(t, { id: tombstoneId, kind, match, reason, mode: 'suppress', at: clock.now() });
    for (const p of places()) p.hide?.(t, match.refs, tombstoneId, false);
    ledger.audit(t, {
      ...{ op: 'forget', target: tombstoneId, origin: 'owner' },
      ...(messageId === undefined ? {} : { before: messageId }),
    });
    if (threadId === undefined) return tombstoneId;
    const card = putNotice(t, {
      ...{ code: FORGOTTEN, threadId, actions: ['undo', 'ack'] },
      text: wordsFor(named),
    });
    ledger.audit(t, { op: 'forget_card', target: card ?? '', after: tombstoneId, origin: 'system' });
    return tombstoneId;
  }

  /** An id of memory must be there; one of another part must have a part that can hide it. */
  #requireOwner(r: Reader, ref: string): void {
    const table = OWN[ref.slice(0, 4)];
    if (table !== undefined) {
      if (r.prepare(`SELECT 1 AS n FROM ${table} WHERE id = ?`).get([ref]) === undefined)
        throw new XinuError('not_found', 'no such item', { ref });
      return;
    }
    const place = this.#p.places().find((p) => p.ids?.some((start) => ref.startsWith(start)));
    if (place === undefined) throw new XinuError('not_found', 'no such item', { ref });
    if (place.hide === undefined)
      throw new XinuError('unsupported', 'this is not forgotten one by one', { ref });
  }

  async unforget(tombstoneId: string): Promise<void> {
    this.#p.store().tx((t) => this.undoIn(t, tombstoneId));
    await this.#finishUndo(tombstoneId);
  }
  /** The first step of an undo, in the caller's transaction. `redo` does the rest. */
  undoIn(t: Tx, tombstoneId: string): void {
    const mode = t.prepare('SELECT mode FROM tombstones WHERE id = ?').get([tombstoneId])?.['mode'];
    if (mode === undefined) throw new XinuError('not_found', 'nothing was forgotten under this id');
    if (mode !== 'suppress') throw new XinuError('unsupported', 'what was purged does not come back');
    if (!noted(t, 'forget_undone', tombstoneId))
      this.#p.ledger.audit(t, { op: 'forget_undone', target: tombstoneId, origin: 'owner' });
  }
  /** The undo of the notice that said so. */
  undoCard(t: Tx, cardId: string): void {
    const row = t
      .prepare("SELECT after FROM memory_audit WHERE op = 'forget_card' AND target = ?")
      .get([cardId]);
    if (row === undefined) throw new XinuError('not_found', 'this card takes nothing back');
    this.undoIn(t, String(row['after']));
  }

  /** What a line of the ledger says, in a copy of the database that may be older. Ids it does not have are no error. */
  async again(e: ForgetEntry): Promise<string> {
    const { store, ledger, places } = this.#p;
    const id = e.tombstoneId;
    const there = store().readTx((r) => r.prepare('SELECT 1 AS n FROM tombstones WHERE id = ?').get([id]));
    if (e.kind === 'forget_undone') {
      if (there !== undefined) await this.unforget(id);
      return id;
    }
    if (there === undefined)
      store().tx((t) => {
        // The same words may have been said by the owner too, as `takeBackMemory` has it.
        const match = matchOf(t, e.refs, { said: e.notMe !== true });
        putTombstone(t, {
          ...{ id, kind: 'item', match, reason: e.notMe === true ? NOT_ME : '', mode: 'suppress', at: e.at },
        });
        for (const p of places()) p.hide?.(t, match.refs, id, false);
        ledger.audit(t, { op: 'forget', target: id, origin: 'owner' });
      });
    await this.#finish(id);
    return id;
  }

  /** What a stop left half done. */
  async redo(): Promise<void> {
    const of = (op: string, unless: string): string[] =>
      this.#p.store().readTx((r) =>
        r
          .prepare(
            `SELECT a.target AS id FROM memory_audit a JOIN tombstones t ON t.id = a.target WHERE a.op = ?
               AND NOT EXISTS (SELECT 1 FROM memory_audit b WHERE b.op = ? AND b.target = a.target) ORDER BY a.rowid`,
          )
          .all([op, unless])
          .map((x) => String(x['id'])),
      );
    for (const id of of('forget', 'forget_done')) await this.#finish(id);
    for (const id of of('forget_undone', 'forget_undone_done')) await this.#finishUndo(id);
  }

  async #finish(tombstoneId: string): Promise<void> {
    const { store, ledger, home } = this.#p;
    await this.#p.revocations()?.append(this.#entry(tombstoneId, 'forget'));
    store().tx((t) => {
      if (noted(t, 'forget_done', tombstoneId)) return;
      // Of what a stranger's device had said, the same words may stand in a line of the owner. Those stay, and are named.
      const isTheirs = reasonIn(t, tombstoneId) === NOT_ME;
      const view = isTheirs ? null : home().view(t);
      const files = view === null ? [] : linesGone(t, view, matchIn(t, tombstoneId).refs);
      const change =
        files.length === 0
          ? null
          : home().commitIn(t, { verb: 'forget', files, actor: ACTOR, origin: 'owner' }).changeId;
      ledger.audit(t, {
        ...{ op: 'forget_done', target: tombstoneId, origin: 'system' },
        ...(change === null ? {} : { after: change }),
      });
    });
  }

  async #finishUndo(tombstoneId: string): Promise<void> {
    const { store, ledger, log, places } = this.#p;
    await this.#p.revocations()?.append(this.#entry(tombstoneId, 'forget_undone'));
    store().tx((t) => {
      if (noted(t, 'forget_undone_done', tombstoneId)) return;
      const { refs } = matchIn(t, tombstoneId);
      const change = t
        .prepare("SELECT after FROM memory_audit WHERE op = 'forget_done' AND target = ?")
        .get([tombstoneId])?.['after'];
      t.prepare('DELETE FROM tombstones WHERE id = ?').run([tombstoneId]);
      const free = refs.filter((ref) => !this.#p.ledger.isHidden(t, ref));
      if (free.length > 0) for (const p of places()) p.hide?.(t, free, tombstoneId, true);
      ledger.audit(t, { op: 'forget_undone_done', target: tombstoneId, origin: 'owner' });
      if (typeof change !== 'string') return;
      try {
        t.savepoint(() => this.#linesBack(t, change));
      } catch (e) {
        // The file has changed at that place since: the row is back, and the file stays as the owner left it.
        log().error('memory.unforget_lines', e, { change });
      }
    });
  }
  #linesBack(t: Tx, changeId: string): void {
    const { change, files } = this.#p.home().inverse(t, changeId);
    this.#p.home().commitIn(t, {
      ...{ verb: 'revert', files, actor: ACTOR, origin: 'owner', reverts: change.changeId },
    });
  }

  #entry(tombstoneId: string, kind: ForgetEntry['kind']): ForgetEntry {
    const row = this.#p
      .store()
      .readTx((r) =>
        r.prepare('SELECT match, reason, created_at FROM tombstones WHERE id = ?').get([tombstoneId]),
      );
    const { refs } = JSON.parse(String(row?.['match'])) as Match;
    const notMe = row?.['reason'] === NOT_ME ? { notMe: true as const } : {};
    return { v: 1, kind, tombstoneId, at: Number(row?.['created_at']), refs, ...notMe };
  }
}
const ACTOR: Actor = { kind: 'system', job: 'forget' };
/** The reason of a forget that "This was not me" begins. */
export const NOT_ME = 'not_me';

/** Each line goes that holds one of the values word for word. */
export function withoutLines(text: string, values: readonly string[]): string {
  const old = values.map(plain).filter((v) => v.length >= LEAST);
  return text
    .split('\n')
    .filter((line) => !old.some((v) => holds(plain(line), v)))
    .join('\n');
}

/** The files that bots and the owner's sheets begin with, without the lines that hold what these rows say. */
export function linesGone(
  r: Reader,
  view: HomeView,
  refs: readonly string[],
): { path: string; text: string }[] {
  const said = textsOf(r, refs);
  if (said.length === 0) return [];
  return view.list('').flatMap((path) => {
    const values = said.filter((s) => reaches(path, s.scope)).map((s) => s.text);
    const text = values.length === 0 ? null : view.read(path);
    if (text === null) return [];
    const left = withoutLines(text, values);
    return left === text ? [] : [{ path, text: left }];
  });
}

/** The words of the named rows, each with the scope where files may repeat them. */
function textsOf(r: Reader, refs: readonly string[]): { scope: string; text: string }[] {
  const ids = JSON.stringify(refs);
  const facts = r
    .prepare('SELECT scope, value FROM facts WHERE id IN (SELECT value FROM json_each(?))')
    .all([ids])
    .map((f) => ({ scope: String(f['scope']), text: String(f['value']) }));
  const chunks = r
    .prepare(
      `SELECT scope, text FROM chunks WHERE kind IN ('note', 'journal') AND id IN (SELECT value FROM json_each(?))`,
    )
    .all([ids])
    .flatMap((c) =>
      String(c['text'])
        .split('\n')
        .map((text) => ({ scope: String(c['scope']), text })),
    );
  return [...facts, ...chunks].filter((s) => plain(s.text).length >= LEAST);
}

const KEPT =
  /^(?:owner\/(?:PROFILE|STANDING)\.md|bots\/[^/]+\/(?:corrections\.md|notes\/.*|journal\/.*|memory\/.*)|spaces\/[^/]+\/notes\/.*)$/;
/** Whether a file of `home/` can hold in words what a scope holds in rows. */
export function reaches(path: string, scope: string): boolean {
  if (!KEPT.test(path)) return false;
  if (scope === 'owner') return true;
  const [, bot, space] = /^(?:bot:([^@]+)@|space:)(.+)$/.exec(scope) ?? [];
  const inSpace = /^bots\/[^/]+\/memory\/([^/]+)\//.exec(path)?.[1] ?? /^spaces\/([^/]+)\//.exec(path)?.[1];
  if (inSpace !== undefined && space !== undefined && inSpace !== space) return false;
  return bot === undefined || botOf(path) === bot;
}

const reasonIn = (r: Reader, id: string): string =>
  String(r.prepare('SELECT reason FROM tombstones WHERE id = ?').get([id])?.['reason']);
const matchIn = (r: Reader, id: string): Match =>
  JSON.parse(String(r.prepare('SELECT match FROM tombstones WHERE id = ?').get([id])?.['match'])) as Match;
