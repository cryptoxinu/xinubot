import type { TestContext } from 'node:test';
import type { Json, MessageBlock } from '@xinu/proto';
import type { Reader } from '../../../src/engine/rows.ts';
import type { SqlDriver } from '../../../src/store/driver.ts';
import { openDatabase } from '../../../src/store/driver-node-sqlite.ts';
import { speaksSensitive, staysWithOne } from '../../../src/memory/files.ts';
import type { People } from '../../../src/memory/people.ts';
import { StoredPeople } from '../../../src/memory/people.ts';
import { Stems } from '../../../src/memory/retrieve/stems.ts';
import type { Given } from '../../../src/ways/block.ts';
import { type Known, knownIn, peopleIn } from '../../../src/ways/known.ts';
import { givenTo } from '../../../src/ways/run.ts';
import type { Look } from '../../../src/ways/signs.ts';
import { AREAS } from '../../../src/ways/types.ts';
import type { NameOf } from '../../../src/ways/words.ts';
import { type LedgerLab, ledgerLab } from '../../support/memory-lab.ts';
import { NO_LABELS } from '../../support/temp-store.ts';

export const PHONE = 'dev_01JZ00000000000000000000A1';
/** Enrolled, and not called theirs by the owner. */
export const STRANGE = 'dev_01JZ00000000000000000000A2';
export const DAY = 86_400_000;
type Row = Record<string, Json>;

export interface WaysLab extends LedgerLab {
  people: People;
  sql(text: string, ...values: (string | number | null)[]): void;
  /** A row as the part that owns the table would leave it; what is not said is empty. */
  put(table: string, row: Row): void;
  person(name: string, mail: string, space?: string): string;
  /** A chat with one run in it. */
  chat(o?: { space?: string; privateTo?: string; bot?: string }): { threadId: string; runId: string };
  /** An act on the calendar that the owner decided on: `at` is a local time in UTC. */
  event(o: {
    at: string;
    decision: 'once' | 'always' | 'deny';
    minutes?: number;
    daysAgo?: number;
    with?: string[];
    by?: string;
    chat?: { threadId: string; runId: string };
    space?: string;
    target?: Row;
  }): string;
  /** A question of a bot that the owner answered. */
  asked(o: {
    prompt: string;
    options?: string[];
    answer?: string;
    daysAgo?: number;
    by?: string;
    chat?: { threadId: string; runId: string };
    untrusted?: boolean;
    /** Where what it says was read. */
    sources?: string[];
    more?: Row;
  }): string;
  /** After an answer of the bot the owner writes this in the chat. */
  writes(text: string, chat: { threadId: string }): string;
  /** What a run of a bot with these words is given, made as the daemon makes it. */
  given(words: string, o?: { space?: string; bot?: string; runId?: string }): Given;
  /** The same in a transaction of the caller. */
  givenIn(r: Reader, words: string, o?: { space?: string; bot?: string; runId?: string }): Given;
  known(space?: string, bot?: string): Known;
  /** `within`: the transaction in which it is asked. */
  look<T>(fn: (r: Reader, look: Look, nameOf: NameOf) => T, space?: string, within?: Reader): T;
}

const TEXT = (v: Json): string | number | null =>
  v === null || typeof v === 'number' || typeof v === 'string'
    ? v
    : typeof v === 'boolean'
      ? Number(v)
      : JSON.stringify(v);

/** The real store with people, and the acts of an invented owner. */
export function waysLab(t: TestContext): WaysLab {
  // Rows of tables that the store alone writes, past its guard. It holds its file for itself, so on its own connection.
  let db: SqlDriver | undefined;
  const s = ledgerLab(t, { openDriver: (path, o) => (db = openDatabase(path, o)) }) as WaysLab;
  const driver = db as SqlDriver;
  driver.exec('PRAGMA synchronous = OFF');
  const { store, clock, newId } = s;
  s.people = new StoredPeople({ clock, newId, own: () => [], divided: () => undefined });
  s.sql = (text, ...values) => void driver.prepare(text).run(values);
  s.put = (table, row) => {
    const columns = driver
      .prepare('SELECT name, type, "notnull", dflt_value FROM pragma_table_info(?)')
      .all([table]);
    const full: Row = { ...row };
    for (const c of columns) {
      const name = String(c['name']);
      if (name in full || c['notnull'] !== 1 || c['dflt_value'] !== null) continue;
      full[name] = c['type'] === 'TEXT' ? '{}' : name === 'created_at' ? clock.now() : 0;
    }
    const names = Object.keys(full);
    s.sql(
      `INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`,
      ...names.map((n) => TEXT(full[n] ?? null)),
    );
  };
  for (const [id, mine] of [
    [PHONE, 1],
    [STRANGE, 0],
  ] as const)
    s.put('devices', {
      ...{
        id,
        name: 'A phone',
        kind: 'phone',
        state: 'enrolled',
        let_in_by: mine === 1 ? null : PHONE,
        time_zone: 'UTC',
      },
      ...{ namespaces: [], capabilities: [], sign_key_id: id, sign_pub: id, last_seen_at: clock.now() },
    });
  s.person = (name, mail, space = 'work') => {
    const id = newId('ent');
    s.put('entities', {
      ...{ id, space, kind: 'person', name, origin: 'owner', labels: { ...NO_LABELS } },
      ...{ handles: [{ kind: 'email', value: mail }], card_names: {} },
    });
    return id;
  };
  s.chat = ({ space = 'work', privateTo, bot = 'main' } = {}) => {
    const threadId = s.thread({ space });
    if (bot !== 'main') s.sql('UPDATE threads SET bot = ? WHERE id = ?', bot, threadId);
    if (privateTo !== undefined) s.sql('UPDATE threads SET private_to = ? WHERE id = ?', privateTo, threadId);
    const runId = newId('run');
    s.put('runs', {
      ...{ id: runId, root_id: runId, thread_id: threadId, bot, space, source: 'chat', origin: 'owner' },
      ...{ mode: 'ask', attended: 1, state: 'succeeded', model: 'm', lane: 'native', inputs: [] },
      ...{ deadline_at: null },
    });
    return { threadId, runId };
  };
  const mine = new Map<string, { threadId: string; runId: string }>();
  const usual = (space: string): { threadId: string; runId: string } => {
    const there = mine.get(space) ?? s.chat({ space });
    mine.set(space, there);
    return there;
  };
  s.event = (o) => {
    const { space = 'work', minutes = 30, daysAgo = 1 } = o;
    const { runId } = o.chat ?? usual(space);
    const id = newId('act');
    const end = Temporal.PlainDateTime.from(o.at).add({ minutes }).toString({ smallestUnit: 'minute' });
    const at = clock.now() - daysAgo * DAY;
    const time = (local: string): Json => ({ kind: 'timed', at: local, timeZone: 'UTC' });
    s.put('actions', {
      ...{
        id,
        run_id: runId,
        step_id: newId('stp'),
        bot: 'main',
        space,
        tool: 'calendar',
        operation: 'create',
      },
      target: o.target ?? {
        ...{ act: 'create', title: 'Something', before: null, attendees: o.with ?? [] },
        after: { start: time(o.at), end: time(end) },
      },
      ...{ machine: 'here', state: o.decision === 'deny' ? 'refused' : 'confirmed', created_at: at },
      ...{ expires_at: at + DAY, offer: { choices: ['once', 'always', 'deny'] }, digest: id },
    });
    s.put('approvals', {
      ...{ id: newId('apr'), action_id: id, decision: o.decision, device_id: o.by ?? PHONE },
      ...(o.decision === 'deny' ? {} : { body: { nonce: id }, key_id: 'k', signature: 's' }),
      ...{ expires_at: at + DAY, created_at: at },
    });
    return id;
  };
  s.asked = (o) => {
    const { threadId, runId } = o.chat ?? usual('work');
    const id = newId('crd');
    const at = clock.now() - (o.daysAgo ?? 1) * DAY;
    s.put('cards', {
      ...{ id, thread_id: threadId, run_id: runId, kind: 'question', created_by: 'bot', created_at: at },
      ...{ state: o.answer === undefined ? 'open' : 'resolved' },
      body: {
        ...{ prompt: o.prompt, options: o.options ?? [], allowFreeText: true },
        ...(o.answer === undefined ? {} : { answer: o.answer }),
        ...o.more,
      },
      labels: {
        ...{ ...NO_LABELS, untrusted: o.untrusted === true },
        ...{ private: o.sources !== undefined, privateSources: o.sources ?? [] },
      },
      ...(o.answer === undefined ? {} : { resolved_by: o.by ?? PHONE, resolved_at: at }),
    });
    return id;
  };
  s.look = (fn, space = 'work', within) => {
    const work = (r: Reader) => {
      const { personOf, whom, nameOf } = peopleIn(r, s.people, space);
      return fn(r, { r, space, personOf, whom, now: clock.now(), zone: 'UTC' }, nameOf);
    };
    return within === undefined ? store.readTx(work) : work(within);
  };
  s.known = (space, bot) =>
    s.look(
      (_, look) =>
        knownIn(look, bot === undefined ? undefined : { bot, areas: AREAS, wanted: { areas: AREAS } }),
      space,
    );
  let written = 0;
  s.writes = (words, { threadId }) =>
    store.tx((tx) => {
      const block: MessageBlock = { type: 'text', text: words, inputKind: 'typed' };
      tx.putMessage({
        ...{ id: newId('msg'), threadId, role: 'bot', source: 'bot', origin: 'agent' },
        blocks: [{ type: 'text', text: 'Done.' }],
      });
      written += 1;
      return tx.acceptOwnerMessage({
        ...{ deviceId: PHONE, threadId, clientOpId: `written-${String(written)}`, blocks: [block] },
      }).messageId;
    });
  const stems = new Stems();
  t.after(() => {
    stems.close();
  });
  s.givenIn = (r, words, { space = 'work', bot = 'main', runId = '' } = {}) =>
    givenTo(r, {
      ...{ runId, bot, space, words, now: clock.now(), zone: 'UTC', people: s.people },
      isSensitive: (x, text) => speaksSensitive(x, stems, text),
      staysWithOne,
    });
  s.given = (words, o) => store.readTx((r) => s.givenIn(r, words, o));
  return s;
}
