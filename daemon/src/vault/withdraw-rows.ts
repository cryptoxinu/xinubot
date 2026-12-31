import type { Json, JsonObject, MessageBlock, QuestionCard } from '@xinu/proto';
import { validateView } from '@xinu/proto/validators';
import { tasksWhere, writeTask } from '../bots/delegation/tasks.ts';
import { forgetFiles } from '../documents/purge.ts';
import { withoutDigests } from '../errands/withdraw.ts';
import { inWords } from '../file-jobs/rows.ts';
import { type Swap, swapped } from '../redact/withheld.ts';
import { threadUpdated } from '../runtime/session.ts';
import type { BlobStore, CardContent, EventRow, Row, Tx } from '../store/index.ts';
import { type Source, sourceId } from './items.ts';
import type { Reach } from './reach.ts';
import { rewriteDrafts } from './withdraw-drafts.ts';
import { inThreads, isObject, isSame, parsed } from './withdraw-values.ts';

/** Where the words stood, and what else of it is no more. */
interface Changed {
  threads: readonly string[];
  /** `waited`: it was still to be answered. */
  actions: readonly { id: string; waited: boolean }[];
  /** An approval that waits for the owner's word on something else. */
  waits: { actions: ReadonlySet<string> };
}
/** The first and the last number, both along. */
export type Within = readonly [number, number];
interface RowsOf {
  /** What the owner said and what is written as it is from here on. */
  said: readonly Source[];
  since: number;
  blobs: Pick<BlobStore, 'dropNow'>;
}

const wordOf = (v: Json | undefined): string => (typeof v === 'string' ? v : '');
/** On the card of an approval that is no more. */
const WHY = 'Not done: a part of it went into your vault. Ask again if you still want it.';
/** In the place of a part of a screen that cannot be drawn without the number that went. */
const NOT_SHOWN = 'Not shown any more: a part of it went into your vault.';

/** The rows of the conversation, after `first` has written what the owner said. */
export class Rows {
  readonly #t: Tx;
  readonly #w: Changed;
  readonly #o: RowsOf;
  readonly #reach: Reach;
  readonly #list: string;
  /** What the owner said and is written anew, by its id. */
  readonly #sources: ReadonlyMap<string, Source>;
  /** The same as it stands now: messages by their blocks, cards by their answer. */
  readonly #said = new Map<string, Json | undefined>();
  readonly #owners = new Map<string, boolean>();
  readonly #blank: ReadonlyMap<string, boolean>;
  readonly #reworded = new Set<string>();

  constructor(t: Tx, w: Changed, o: RowsOf, reach: Reach) {
    [this.#t, this.#w, this.#o, this.#reach] = [t, w, o, reach];
    this.#list = JSON.stringify(w.threads);
    this.#sources = new Map(o.said.map((s) => [sourceId(s), s]));
    this.#blank = new Map(w.actions.map((a) => [a.id, a.waited]));
  }

  /** The conversations, cards and views that say something else now. */
  get reworded(): string[] {
    return [...this.#reworded];
  }
  #saidIn(id: string): Json | undefined {
    const s = this.#sources.get(id);
    if (s === undefined || this.#said.has(id)) return this.#said.get(id);
    const [table, column] = 'messageId' in s ? ['messages', 'blocks'] : ['cards', 'body'];
    const row = this.#t.prepare(`SELECT ${column} AS said FROM ${table} WHERE id = ?`).get([id]);
    const said = row === undefined ? undefined : parsed(row['said']);
    this.#said.set(id, said);
    return said;
  }
  #isOwners(id: string): boolean {
    const known = this.#owners.get(id);
    if (known !== undefined) return known;
    const row = this.#t
      .prepare("SELECT 1 AS n FROM messages WHERE id = ? AND role = 'owner' AND source = 'owner'")
      .get([id]);
    this.#owners.set(id, row !== undefined);
    return row !== undefined;
  }

  /** The names of the files that the owner has sent. `first` writes their texts, and a name has no place in any. */
  attached(within?: Within): string[] {
    const renamed: string[] = [];
    for (const m of this.#rows(
      `SELECT id, thread_id, blocks FROM messages
       WHERE thread_id ${inThreads} AND role = 'owner' AND source = 'owner' AND instr(blocks, '"attachment"') > 0`,
      within,
    )) {
      const [id, threadId] = [String(m['id']), String(m['thread_id'])];
      const blocks = parsed(m['blocks']) as unknown as MessageBlock[];
      const swaps = this.#reach.least(threadId);
      const next = blocks.map((b) => (b.type === 'attachment' ? { ...b, name: swapped(b.name, swaps) } : b));
      if (isSame(next, blocks)) continue;
      this.#t.rewriteMessage(id, next);
      this.#said.set(id, next as unknown as Json);
      this.#reworded.add(threadId);
      renamed.push(id);
    }
    return renamed;
  }

  /** All of it at once. */
  change(): { seqs: number[]; reworded: string[] } {
    this.attached();
    const seqs = this.events();
    this.messages();
    this.cards();
    this.others();
    this.files();
    return { seqs, reworded: this.reworded };
  }
  /** `within`: only the events of these numbers. */
  events(within?: Within): number[] {
    return this.#t.rewriteEvents(null, (p, e) => this.#event(p, e), this.#w.threads, within);
  }
  /** What a conversation has beside its messages and cards. */
  others(): void {
    this.#titles();
    this.#t.rewriteUnsent(this.#w.threads, (v, threadId) => swapped(v, this.#reach.least(threadId)));
    this.#views();
    this.#tasks();
    this.#taught();
    this.#interviews();
    rewriteDrafts(this.#t, this.#list, this.#reach, (action) => this.#w.waits.actions.has(action));
    this.#edits();
    this.#jobs();
    this.#desk();
    this.#documents();
    this.#found();
    this.#made();
  }

  /** `within`: only the rows of these numbers in their table. */
  #rows(sql: string, within?: Within): Row[] {
    if (within === undefined) return this.#t.prepare(sql).all([this.#list]);
    return this.#t.prepare(`${sql} AND rowid BETWEEN ?2 AND ?3`).all([this.#list, ...within]);
  }

  #event(
    payload: Json,
    { type, at, threadId = null }: Pick<EventRow, 'type' | 'at'> & { threadId?: string | null },
  ): Json {
    if (!isObject(payload)) return payload;
    const { message, messageId, blockIndex, card, actionId } = payload;
    const all = this.#reach.at(threadId, at);
    if (isObject(message) && this.#isOwners(wordOf(message['id']))) {
      const blocks = this.#saidIn(wordOf(message['id']));
      return blocks === undefined ? payload : { ...payload, message: { ...message, blocks } };
    }
    if (type === 'message.block' && this.#isOwners(wordOf(messageId))) {
      const block = (this.#saidIn(wordOf(messageId)) as Json[] | undefined)?.[Number(blockIndex)];
      return block === undefined ? payload : { ...payload, block };
    }
    if (isObject(card)) {
      const body = isObject(card['body']) ? card['body'] : {};
      const next = this.#card(wordOf(card['id']), threadId, body, all);
      return { ...payload, card: { ...swapped(card, all, OWN_STAY), body: next } };
    }
    const waits = typeof actionId === 'string' && this.#w.waits.actions.has(actionId);
    return swapped(payload, waits ? this.#reach.least(threadId) : all, OWN_STAY);
  }

  /** The body of a card. The answer on it is the owner's. */
  #card(id: string, threadId: string | null, body: JsonObject, all: readonly Swap[]): JsonObject {
    const action = wordOf(body['actionId']);
    const next = swapped(
      body,
      this.#w.waits.actions.has(action) ? this.#reach.least(threadId) : all,
      OWN_STAY,
    );
    // The sheet of a form.
    if (next['record'] !== undefined) next['record'] = withoutDigests(body['record'], next['record']);
    // It names the digest of what was to be sent.
    if (next['digestInput'] !== undefined && this.#blank.has(action)) return { ...next, digestInput: '' };
    const said = this.#saidIn(id);
    if (!isObject(said) || typeof body['answer'] !== 'string') return next;
    const { answer, answerRanges } = said as unknown as QuestionCard;
    delete next['answerRanges'];
    return {
      ...next,
      answer: answer ?? '',
      ...(answerRanges === undefined ? {} : { answerRanges: answerRanges as unknown as Json }),
    };
  }

  /** What others than the owner wrote. */
  messages(within?: Within): void {
    for (const m of this.#rows(
      `SELECT id, thread_id, blocks, created_at FROM messages
       WHERE thread_id ${inThreads} AND NOT (role = 'owner' AND source = 'owner')`,
      within,
    )) {
      const blocks = parsed(m['blocks']);
      const next = swapped(blocks, this.#reach.at(String(m['thread_id']), Number(m['created_at'])), {
        chips: true,
      });
      if (isSame(next, blocks)) continue;
      this.#t.rewriteMessage(String(m['id']), next as unknown as MessageBlock[]);
      this.#reworded.add(String(m['thread_id']));
    }
  }

  cards(within?: Within): void {
    const changed = this.#t.prepare(
      `SELECT max(at) AS at FROM events WHERE type = 'card.updated' AND thread_id = ?
         AND json_extract(payload, '$.card.id') = ?`,
    );
    for (const c of this.#rows(
      `SELECT id, thread_id, kind, body, fallback, created_at FROM cards WHERE thread_id ${inThreads}`,
      within,
    )) {
      const [id, threadId] = [String(c['id']), String(c['thread_id'])];
      let at = Number(c['created_at']);
      // A question and an approval are written once. Another card can say something new later.
      if (at < this.#o.since && c['kind'] !== 'question' && c['kind'] !== 'approval')
        at = Math.max(at, Number(changed.get([threadId, id])?.['at'] ?? 0));
      const [body, all] = [parsed(c['body']) as JsonObject, this.#reach.at(threadId, at)];
      let next = this.#card(id, threadId, body, all);
      if (this.#blank.get(wordOf(body['actionId'])) === true && c['kind'] === 'approval')
        next = { ...next, summary: `${wordOf(next['summary'])}\n${WHY}` };
      const words = typeof c['fallback'] === 'string' ? c['fallback'] : undefined;
      const fallback = words === undefined ? undefined : swapped(words, all);
      if (isSame(next, body) && fallback === words) continue;
      this.#t.updateCard(id, {
        body: next as unknown as CardContent['body'],
        ...(fallback === undefined ? {} : { fallback }),
      });
      this.#reworded.add(id);
    }
  }

  #titles(): void {
    const first = this.#t.prepare(
      `SELECT min(at) AS at FROM events WHERE thread_id = ? AND json_extract(payload, '$.thread.title') = ?`,
    );
    for (const x of this.#rows(`SELECT id, title FROM threads WHERE id ${inThreads}`)) {
      const [id, title] = [String(x['id']), String(x['title'])];
      if (swapped(title, this.#reach.all) === title) continue;
      const { at } = first.get([id, title]) ?? {};
      const next = swapped(title, this.#reach.at(id, typeof at === 'number' ? at : Infinity));
      if (next === title) continue;
      this.#t.prepare('UPDATE threads SET title = ? WHERE id = ?').run([next, id]);
      threadUpdated(this.#t, id);
    }
  }

  /** What a bot has noted for itself or was given by another one, each part with the time of its words. */
  #tasks(): void {
    for (const task of tasksWhere(this.#t, `thread_id ${inThreads}`, [this.#list])) {
      const at = (time: number): readonly Swap[] => this.#reach.at(task.threadId ?? null, time);
      const { text, notes, report } = task.body;
      const next = {
        ...{ ...task, title: swapped(task.title, at(task.createdAt)) },
        body: {
          ...{ ...task.body, text: swapped(text, at(task.createdAt)) },
          notes: notes.map((n) => ({ ...n, text: swapped(n.text, at(n.at)) })),
          // Its end has no time of its own, and it is told after all that led to it.
          ...(report === undefined
            ? {}
            : { report: { ...report, text: swapped(report.text, at(Infinity)) } }),
        },
      };
      if (!isSame(next, task)) writeTask(this.#t, next, task.threadId ?? null);
    }
  }

  /** What a run made of a task that the owner taught, and what the buttons of a question about one do. */
  #taught(): void {
    /** The runs whose pages can show it. Nobody can take a word out of a page that was kept, so it goes whole. */
    const shown = new Set<string>();
    for (const x of this.#rows(
      `SELECT x.id, x.run_id, x.plan, r.thread_id AS thread, r.ended_at AS at FROM task_runs x JOIN runs r ON r.id = x.run_id
       WHERE r.thread_id ${inThreads}`,
    )) {
      const plan = parsed(x['plan']);
      // It can be put right until the run ends.
      const at = typeof x['at'] === 'number' ? x['at'] : Infinity;
      const next = swapped(plan, this.#reach.at(String(x['thread']), at));
      if (isSame(next, plan)) continue;
      shown.add(String(x['run_id']));
      this.#t
        .prepare('UPDATE task_runs SET plan = ? WHERE id = ?')
        .run([JSON.stringify(next), String(x['id'])]);
    }
    for (const x of this.#rows(
      `SELECT x.*, r.thread_id AS thread FROM task_offers x JOIN runs r ON r.id = x.run_id WHERE r.thread_id ${inThreads}`,
    )) {
      const swaps = this.#reach.at(String(x['thread']), Number(x['seen_at']));
      const isIn = (c: Json): boolean => !isSame(swapped(c, swaps, { whole: 'all' }), c);
      const of = (c: string): Json => parsed(x[c] ?? 'null');
      const [kind, link] = [String(x['kind']), String(x['link'] ?? '')];
      const isTold = [of('fields'), of('total'), of('cash'), kind, link].some(isIn);
      // A page can show it beside the rows that were read of it, once it was said in this talk.
      const isAfter = this.#reach.isHere(String(x['thread'])) && Number(x['seen_at']) >= this.#o.since;
      if (isTold || isAfter) shown.add(String(x['run_id']));
      if (!isTold) continue;
      // A sum is whole or not there: half of one would be compared as another.
      this.#t
        .prepare(
          `UPDATE task_offers SET kind = ?, fields = ?, total = iif(?, NULL, total), cash = iif(?, NULL, cash),
             link = iif(?, NULL, link) WHERE id = ?`,
        )
        .run([
          ...[String(swapped(kind, swaps)), JSON.stringify(swapped(of('fields'), swaps))],
          ...[isIn(of('total')) ? 1 : 0, isIn(of('cash')) ? 1 : 0, isIn(link) ? 1 : 0, String(x['id'])],
        ]);
    }
    // A row that still answered was copied into a later run, with the page beside it.
    const pages = this.#t
      .prepare(
        `SELECT id, capture FROM task_offers WHERE capture IN (
           SELECT capture FROM task_offers WHERE run_id IN (SELECT value FROM json_each(?)))`,
      )
      .all([JSON.stringify([...shown])]);
    for (const { id, capture } of pages) {
      this.#t.prepare('UPDATE task_offers SET capture = NULL WHERE id = ?').run([String(id)]);
      this.#o.blobs.dropNow(this.#t, String(capture));
    }
    for (const x of this.#rows(
      `SELECT x.rowid AS n, x.wish, c.thread_id AS thread, c.created_at AS at FROM taught x JOIN cards c ON c.id = x.card_id
       WHERE c.thread_id ${inThreads} AND x.wish IS NOT NULL`,
    )) {
      const wish = parsed(x['wish']) as JsonObject;
      const swaps = this.#reach.at(String(x['thread']), Number(x['at']));
      // Each button is found by its words, which change on the card as well.
      const next = Object.fromEntries(
        Object.entries(wish).map(([label, does]) => [swapped(label, swaps), swapped(does, swaps)]),
      );
      if (!isSame(next, wish))
        this.#t
          .prepare('UPDATE taught SET wish = ? WHERE rowid = ?')
          .run([JSON.stringify(next), Number(x['n'])]);
    }
  }

  /** What a model has made of the owner's words for a bot that is not there yet. Where the words stand has moved already. */
  #interviews(): void {
    for (const x of this.#rows(
      `SELECT key, value FROM meta WHERE key GLOB 'bot_interview:*' AND value ->> '$.thread' ${inThreads}`,
    )) {
      const { values, ...kept } = parsed(x['value']) as JsonObject;
      if (values === undefined) continue;
      // Below this name every field is content.
      const next = swapped({ values }, this.#reach.at(wordOf(kept['thread']), Infinity));
      if (!isSame(next, { values }))
        this.#t
          .prepare('UPDATE meta SET value = ? WHERE key = ?')
          .run([JSON.stringify({ ...kept, ...next }), String(x['key'])]);
    }
  }

  /** The lines of each change of a document, which Undo says once more. The files themselves are the owner's. */
  #edits(): void {
    for (const e of this.#rows(
      `SELECT id, thread_id, path, diff, online, state, created_at FROM doc_edits WHERE thread_id ${inThreads}`,
    )) {
      const swaps = this.#reach.at(String(e['thread_id']), Number(e['created_at']));
      const [path, lines] = [String(e['path']), parsed(e['diff'])];
      const diff = swapped(lines, swaps, { whole: 'all' });
      // Until it is known whether the file was written, only its path can tell.
      const at = e['state'] === 'staged' ? path : swapped(path, swaps);
      // What a cell of a sheet online held. Undo then leaves that cell, as it holds something else.
      const cells = e['online'] === null ? null : parsed(e['online']);
      const online = cells === null ? null : swapped(cells, swaps, { whole: 'all' });
      if (at !== path || !isSame(diff, lines) || !isSame(online, cells))
        this.#t
          .prepare('UPDATE doc_edits SET path = ?, diff = ?, online = ? WHERE id = ?')
          .run([at, JSON.stringify(diff), online === null ? null : JSON.stringify(online), String(e['id'])]);
    }
  }

  /** The names of files in the space. One that is found by such a path is forgotten, and known anew when it is read. */
  files(): void {
    for (const f of this.#rows(
      `SELECT id, thread_id, place, name FROM doc_files WHERE space IN (SELECT space FROM threads WHERE id ${inThreads})`,
    )) {
      const [id, place, name] = [String(f['id']), String(f['place']), String(f['name'])];
      const swaps = this.#reach.at(typeof f['thread_id'] === 'string' ? f['thread_id'] : null, Infinity);
      const next = swapped(name, swaps);
      if (swapped(place, swaps) !== place) forgetFiles(this.#t, [id]);
      else if (next !== name) this.#t.prepare('UPDATE doc_files SET name = ? WHERE id = ?').run([next, id]);
    }
  }

  /** The names of the files of a job, what changed in them, and what its checks said. The files it gave out stay. */
  #jobs(): void {
    for (const j of this.#rows(
      `SELECT id, thread_id, args, checks, outputs, fault, ended_at FROM file_jobs WHERE thread_id ${inThreads}`,
    )) {
      // What it says in the end has the time of its end.
      const at = typeof j['ended_at'] === 'number' ? j['ended_at'] : Infinity;
      const swaps = this.#reach.at(String(j['thread_id']), at);
      const was = ['args', 'checks', 'outputs', 'fault'].map((c) => (j[c] === null ? null : String(j[c])));
      const next = was.map((text) =>
        text === null ? null : JSON.stringify(inWords(parsed(text), (words) => swapped(words, swaps))),
      );
      if (!isSame(next, was))
        this.#t
          .prepare('UPDATE file_jobs SET args = ?, checks = ?, outputs = ?, fault = ? WHERE id = ?')
          .run([...next, String(j['id'])]);
    }
  }

  /** What ran in the bot's own Mac, and what its projects are called. */
  #desk(): void {
    for (const [table, columns, time] of DESK_TEXTS)
      for (const x of this.#rows(
        `SELECT id, thread_id, ${time} AS at, ${columns.join(', ')} FROM ${table} WHERE thread_id ${inThreads}`,
      )) {
        const swaps = this.#reach.at(String(x['thread_id']), Number(x['at'] ?? Infinity));
        for (const column of columns) {
          const was = x[column];
          const next = typeof was === 'string' ? swapped(was, swaps) : was;
          if (next !== was)
            this.#t
              .prepare(`UPDATE ${table} SET ${column} = ? WHERE id = ?`)
              .run([String(next), String(x['id'])]);
        }
      }
  }
  /** The documents that a bot composed: their names, and what stands in each version. A file that was built stays. */
  #documents(): void {
    for (const d of this.#rows(`SELECT id, thread_id, title FROM documents WHERE thread_id ${inThreads}`)) {
      const swaps = this.#reach.at(String(d['thread_id']), Infinity);
      const title = swapped(String(d['title']), swaps);
      if (title !== d['title'])
        this.#t.prepare('UPDATE documents SET title = ? WHERE id = ?').run([title, String(d['id'])]);
    }
    for (const v of this.#rows(
      `SELECT v.rowid AS row, d.thread_id, v.tree, v.fields, v.findings, v.created_at FROM doc_versions v
         JOIN documents d ON d.id = v.doc_id WHERE d.thread_id ${inThreads}`,
    )) {
      const swaps = this.#reach.at(String(v['thread_id']), Number(v['created_at']));
      const was = ['tree', 'fields', 'findings'].map((c) => parsed(v[c]));
      const next = was.map((x) => swapped(x, swaps, { whole: 'all' }));
      if (!isSame(next, was))
        this.#t
          .prepare('UPDATE doc_versions SET tree = ?, fields = ?, findings = ? WHERE rowid = ?')
          .run([...next.map((x) => JSON.stringify(x)), Number(v['row'])]);
    }
  }

  /** What was looked for and found. A tap on its card, which is written anew above, says then that it is no longer known. */
  #found(): void {
    for (const f of this.#rows(
      `SELECT id, thread_id, request, words, candidates, picked FROM find_picks WHERE thread_id ${inThreads}`,
    )) {
      const swaps = this.#reach.at(String(f['thread_id']), Infinity);
      const said = [f['request'], ...['words', 'candidates', 'picked'].map((c) => parsed(f[c] ?? 'null'))];
      if (!isSame(swapped(said as Json, swaps, { whole: 'all' }), said))
        this.#t.prepare('DELETE FROM find_picks WHERE id = ?').run([String(f['id'])]);
    }
  }

  /** The words that a picture was made with. The picture itself stays. */
  #made(): void {
    for (const m of this.#rows(
      `SELECT id, thread_id, prompt, created_at FROM made_pictures WHERE thread_id ${inThreads}`,
    )) {
      const prompt = String(m['prompt']);
      const next = swapped(prompt, this.#reach.at(String(m['thread_id']), Number(m['created_at'])));
      if (next !== prompt)
        this.#t.prepare('UPDATE made_pictures SET prompt = ? WHERE id = ?').run([next, String(m['id'])]);
    }
  }

  #views(): void {
    for (const [table, column, isJson, time, thread, where] of VIEW_TEXTS)
      for (const v of this.#rows(
        `SELECT rowid AS n, ${table === 'views' ? 'id' : 'view_id'} AS view, ${column} AS text, ${time} AS at,
           ${thread} AS thread FROM ${table} WHERE ${where} AND ${column} IS NOT NULL`,
      )) {
        const text = String(v['text']);
        const swaps = this.#reach.at(String(v['thread']), Number(v['at']));
        const next = isJson
          ? JSON.stringify(
              column === 'state'
                ? swapped(parsed(text), swaps, { whole: 'all' })
                : screen(parsed(text), swaps),
            )
          : swapped(text, swaps);
        if (next === text || (isJson && isSame(parsed(text), parsed(next)))) continue;
        this.#t.prepare(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`).run([next, Number(v['n'])]);
        this.#reworded.add(String(v['view']));
      }
    // A device can still show a version that is no longer kept here, and nobody knows what that one said.
    for (const v of this.#rows(
      `SELECT view_id FROM view_revs WHERE ${OF_VIEW} GROUP BY view_id HAVING min(rev) > 1`,
    ))
      this.#reworded.add(String(v['view_id']));
  }
}
/** A screen without the words. A part whose form asks for a number where one went is left out as a whole. */
function screen(before: Json, swaps: readonly Swap[]): Json {
  const after = swapped(before, swaps, { numbers: true });
  if (!isObject(after) || !Array.isArray(after['blocks']) || validateView(after) || !validateView(before))
    return after;
  const blocks = after['blocks'].map((b): Json => {
    if (!isObject(b) || validateView({ ...after, blocks: [b] })) return b;
    const { id = '', type = '', when } = b;
    const out = { type: 'left_out', id, was: type, why: 'fault', text: NOT_SHOWN };
    return when === undefined ? out : { ...out, when };
  });
  return { ...after, blocks };
}
/** The owner's words in a copy stay: what changes in them, `first` has written. */
const OWN_STAY = { chips: true, owner: null } as const;

/** The screens that a bot composed in the conversation, each with the time of its newest words. */
const THREAD = '(SELECT v.thread_id FROM views v WHERE v.id = view_id)';
const OF_VIEW = `view_id IN (SELECT id FROM views WHERE thread_id ${inThreads})`;
const NEWEST = '(SELECT max(r.created_at) FROM view_revs r WHERE r.view_id = views.id)';
const DESK_TEXTS = [
  ['desk_projects', ['name', 'repository', 'hosts'], 'created_at'],
  ['desk_jobs', ['command', 'left_over'], 'ended_at'],
] as const;
const VIEW_TEXTS = [
  ['views', 'title', false, NEWEST, 'thread_id', `thread_id ${inThreads}`],
  ['views', 'name', false, NEWEST, 'thread_id', `thread_id ${inThreads}`],
  ['views', 'body', true, NEWEST, 'thread_id', `thread_id ${inThreads}`],
  ['view_revs', 'body', true, 'created_at', THREAD, OF_VIEW],
  ['view_revs', 'change', false, 'created_at', THREAD, OF_VIEW],
  ['view_state', 'state', true, 'created_at', THREAD, OF_VIEW],
  ['view_examples', 'wish', false, 'created_at', THREAD, OF_VIEW],
] as const;
