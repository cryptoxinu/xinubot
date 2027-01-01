import { statSync } from 'node:fs';
import { join } from 'node:path';
import type { CardRecord, MessageBlock } from '@xinu/proto';
import { type Finder, finderOf } from '../memory/purge/texts.ts';
import { inDoubt } from '../memory/ledger.ts';
import { tiesOf } from '../memory/rivals.ts';
import { HIDDEN } from '../memory/tombstones.ts';
import { ownerZone } from '../engine/zone.ts';
import { promptOf } from '../pictures/make/rows.ts';
import type { Reader } from '../engine/rows.ts';
import { Visibility } from '../gateway/private.ts';
import type { Row } from '../store/driver.ts';
import { linesOf, readMeeting } from '../meetings/rows.ts';
import { pageOf } from '../meetings/text.ts';
import { visibleBlocks } from '../vault/chip.ts';
import { VISIBLE } from '../wiki/rows.ts';
import { type CardWords, wordsOf } from './cards.ts';
import { type EarlierChat, earlierChatsOf } from './earlier.ts';
import { Names } from './names.ts';
import { type Note, type Works, notesOf } from './notes.ts';
import { Dates } from './pages.ts';
import { FACTS_WITH_HOME, HOME_SPACE } from './provenance.ts';
import type { LeftOut, LeftOutKind } from './what.ts';

export interface Asked {
  space: string;
  /** The device that signed. A chat that is private to another one is not in its export (R-140). */
  device: string;
}
export interface FileOut {
  sha256: string;
  /** In the archive; null: the file is damaged or gone, and only its name is known. */
  path: string | null;
  name: string;
  mediaType: string;
  size: number;
  at: number;
}
export interface Item {
  id: string;
  at: number;
  who: 'owner' | 'bot' | 'app' | 'peer';
  /** Markdown, as it was said. */
  texts: string[];
  files: FileOut[];
  cards: CardWords[];
}
export interface Chat {
  id: string;
  title: string;
  bot: string;
  at: number;
  isArchived: boolean;
  /** The chat that it goes on from. What was said there before stands on its page alone. */
  goesOnFrom: string | null;
  /** In the archive. */
  path: string;
  messages: number;
}
export interface FactOut {
  id: string;
  kind: string;
  subject: string;
  about: string;
  value: string;
  reason: string | null;
  from: number;
  /** Until when it held, and what took its place. */
  to: number | null;
  replacedBy: string | null;
  /** What else was said of the same matter and holds too: nobody has said which of them is so now. */
  unsettledWith?: string[];
  unsure?: true;
}
export interface PersonOut {
  name: string;
  kind: string;
  handles: unknown;
}
export interface Counts {
  threads: number;
  messages: number;
  files: number;
  facts: number;
  notes: number;
}

/** Whether labels name a space beside the one that is asked for. */
const elsewhere = (labels: string): string =>
  `EXISTS (SELECT 1 FROM json_each(${labels}, '$.spaces') s WHERE s.value <> $space)`;
const HIDDEN_RUNS = `SELECT h.run_id FROM messages h WHERE h.run_id IS NOT NULL AND h.id IN (${HIDDEN})`;
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const orNull = <T>(v: unknown, as: (v: unknown) => T): T | null =>
  v === null || v === undefined ? null : as(v);

/** What a chat shows after the last one of its messages, or before the first, when no message names the card. */
interface Said {
  item: Item;
  /** Cards that stand in the message. */
  named: string[];
}

/**
 * What one space holds, read from a copy of the database that nobody changes (E3 to E6). The first reading, at the
 * start, counts and gives each thing its name; what is written afterwards is read again piece by piece, so that a long
 * history needs little memory.
 */
export class Content {
  readonly zone: string;
  readonly chats: Chat[] = [];
  readonly earlierChats: EarlierChat[];
  readonly files = new Map<string, FileOut>();
  readonly notes: (Note & { out: string })[] = [];
  readonly counts: Counts;
  readonly leftOut: LeftOut[];
  readonly #r: Reader;
  readonly #seen: Visibility;
  readonly #who: { space: string; device: string };
  readonly #left = new Map<LeftOutKind, number>();
  /** What the owner has had forgotten: its words are in no text of the export. */
  readonly #forgotten: Finder;
  readonly #blobs: string;
  readonly #lost: ReadonlySet<string>;
  readonly #names = new Names();
  readonly #skipped = new Set<string>();

  constructor(
    r: Reader,
    o: Asked & {
      blobs: string;
      git: string;
      commit: string | null;
      works: Works;
      /** Files that were read and are not as their names say. */
      lost?: ReadonlySet<string>;
    },
  ) {
    this.#r = r;
    this.#seen = new Visibility(r, o.device);
    this.#who = { space: o.space, device: o.device };
    this.#blobs = o.blobs;
    this.#lost = o.lost ?? new Set();
    this.zone = ownerZone(r);
    this.#forgotten = finderOf(
      r
        .prepare(`SELECT DISTINCT value FROM facts WHERE id IN (${HIDDEN}) AND value <> '(none)'`)
        .all()
        .map((f) => text(f['value'])),
    );
    for (const path of ['Start Here.html', 'What I Know.html', 'data.json', 'inventory.json'])
      this.#names.take('', path);
    const earlier = earlierChatsOf(r, o.space, this.#names, this.#forgotten);
    this.earlierChats = earlier.chats;
    this.#left.set('forgotten', earlier.skipped);
    const here = this.#survey();
    const threads = this.chats.length + this.earlierChats.length;
    const messages = this.earlierChats.reduce((n, c) => n + c.messages, here);
    if (o.commit !== null) this.#readNotes({ git: o.git, commit: o.commit, works: o.works });
    this.#readMeetings();
    this.#picturesOfBots(o.works);
    const facts = this.#facts(true).length;
    this.#countMixed();
    this.counts = {
      ...{ threads, messages, files: this.#whole().length, facts },
      notes: this.notes.length,
    };
    this.leftOut = this.#missing();
  }

  #skip(kind: LeftOutKind, id: string): void {
    if (this.#skipped.has(`${kind} ${id}`)) return;
    this.#skipped.add(`${kind} ${id}`);
    this.#left.set(kind, (this.#left.get(kind) ?? 0) + 1);
  }
  #count(sql: string): number {
    return Number(this.#r.prepare(sql).get({ space: this.#who.space })?.['n'] ?? 0);
  }
  #isForgotten(words: string): boolean {
    return this.#forgotten(words) !== null;
  }

  // -- Chats

  #survey(): number {
    let messages = 0;
    const rows = this.#r
      .prepare(
        `SELECT id, bot, title, archived_at, created_at, forked_from, ${elsewhere('t.labels')} AS mixed,
           private_to IS NOT NULL AND private_to <> $device AS closed
         FROM threads t WHERE space = $space ORDER BY created_at, id`,
      )
      .all(this.#who);
    for (const t of rows) {
      const id = text(t['id']);
      if (Number(t['closed']) === 1) this.#skip('private_chats', id);
      else if (Number(t['mixed']) === 1) this.#skip('other_spaces', id);
      else {
        const items = this.#read(id);
        if (items.length === 0) continue;
        messages += items.length;
        const title = this.#isForgotten(text(t['title'])) ? '' : text(t['title']);
        this.chats.push({
          ...{
            id,
            title,
            bot: text(t['bot']),
            at: Number(t['created_at']),
            isArchived: t['archived_at'] !== null,
            goesOnFrom: t['forked_from'] === null ? null : text(t['forked_from']),
          },
          path: this.#names.take('Chats/', title === '' ? 'Chat' : title, '.html'),
          messages: items.length,
        });
      }
    }
    return messages;
  }

  /** The messages of a chat in their order, with every card in its place. */
  items(chat: Pick<Chat, 'id'>): Item[] {
    return this.#read(chat.id);
  }

  #read(thread: string): Item[] {
    const cards = new Map(this.#cards(thread).map((c) => [c.id, c]));
    const said = this.#r
      .prepare(
        `SELECT id, role, blocks, created_at,
           id IN (${HIDDEN}) OR ifnull(run_id IN (${HIDDEN_RUNS}), 0) AS hidden
         FROM messages WHERE thread_id = $thread ORDER BY n`,
      )
      .all({ thread })
      .flatMap((m) => this.#message(m) ?? []);
    const named = new Set(said.flatMap((s) => s.named));
    const alone = [...cards.values()].flatMap((c): Item[] =>
      named.has(c.id)
        ? []
        : [{ ...{ id: c.id, at: c.at, who: 'bot', texts: [] }, files: c.files, cards: c.words }],
    );
    // Messages and cards have no common number. Use the time only to interleave the two orders.
    const all: Item[] = [];
    let next = 0;
    for (const { item, named: ids } of said) {
      for (const id of ids) {
        const card = cards.get(id);
        item.files.push(...(card?.files ?? []));
        item.cards.push(...(card?.words ?? []));
      }
      let card = alone[next];
      while (card !== undefined && card.at < item.at) {
        all.push(card);
        card = alone[++next];
      }
      all.push(item);
    }
    return all.concat(alone.slice(next)).filter((i) => i.texts.length + i.files.length + i.cards.length > 0);
  }

  #message(m: Row): Said | null {
    const id = text(m['id']);
    const item: Item = {
      ...{ id, at: Number(m['created_at']), texts: [], files: [], cards: [] },
      who: WHO[text(m['role'])] ?? 'app',
    };
    const named: string[] = [];
    if (Number(m['hidden']) === 1) return this.#gone(id);
    const stored = JSON.parse(text(m['blocks'])) as MessageBlock[];
    const blocks = visibleBlocks(stored, (item, source = id) => this.#seen.standIn(item, source));
    const attached = blocks.flatMap((b) => (b.type === 'attachment' ? [b] : []));
    for (const b of blocks) {
      if (b.type === 'attachment') continue;
      if (b.type === 'text') item.texts.push(b.text);
      else if (b.type === 'card') named.push(b.cardId);
      else if (b.type === 'receipt')
        item.texts.push([b.title ?? '', ...b.lines.map((l) => l.text)].filter((s) => s !== '').join('\n'));
      else item.texts.push(b.rowTitle === undefined ? b.label : `${b.label}: ${b.rowTitle}`);
    }
    item.texts = item.texts.filter((s) => s.trim() !== '');
    // Before a file of it is taken in: what is left out leaves nothing behind.
    if (this.#isForgotten([...item.texts, ...attached.map((b) => b.name)].join('\n'))) return this.#gone(id);
    item.files = attached.flatMap((b) => this.#file(b.blob, b.name, item.at, b.lost === true));
    return { item, named };
  }
  #gone(id: string): null {
    this.#skip('forgotten', id);
    return null;
  }

  #cards(thread: string): { id: string; at: number; words: CardWords[]; files: FileOut[] }[] {
    return this.#r
      .prepare(
        `SELECT id, kind, state, body, fallback, created_at, ${elsewhere('c.labels')} AS mixed,
           id IN (${HIDDEN}) AS hidden
         FROM cards c WHERE thread_id = $thread ORDER BY c.rowid`,
      )
      .all({ thread, space: this.#who.space })
      .flatMap((c) => {
        const id = text(c['id']);
        const at = Number(c['created_at']);
        const card = {
          id,
          ...{ kind: c['kind'], state: c['state'], body: JSON.parse(text(c['body'])) as unknown },
          ...(c['fallback'] === null ? {} : { fallback: c['fallback'] }),
        } as CardRecord;
        const words = wordsOf(this.#seen.cardForDevice(card));
        if (words === null) return [];
        if (Number(c['mixed']) === 1) {
          this.#skip('other_spaces', id);
          return [];
        }
        // Where the owner had the text of a call kept, it stands under its card.
        if (card.kind === 'call') words.lines.push(...this.#callText(card.body.callId));
        // A picture that a model has made says with what words, beside its file.
        const prompt = card.kind === 'file' ? promptOf(this.#r, id) : null;
        if (prompt !== null) words.lines.push(`Made by a model: ${prompt}`);
        const { title, lines, table } = words;
        const name = card.kind === 'file' ? card.body.name : '';
        const all = [title, name, ...lines, ...(table?.columns ?? []), ...(table?.rows.flat() ?? [])].join(
          '\n',
        );
        if (Number(c['hidden']) === 1 || this.#isForgotten(all)) {
          this.#skip('forgotten', id);
          return [];
        }
        const files =
          card.kind === 'file' ? this.#file(card.body.blob, card.body.name, at, card.body.lost === true) : [];
        const isEmpty = words.title === '' && words.lines.length === 0 && words.table === undefined;
        return [{ id, at, words: isEmpty ? [] : [words], files }];
      });
  }

  #callText(callId: string): string[] {
    const WHO: Readonly<Record<string, string>> = { bot: 'Bot', them: 'They', owner: 'You', note: 'Note' };
    return this.#r
      .prepare('SELECT who, text FROM call_lines WHERE call_id = $callId ORDER BY n')
      .all({ callId })
      .map((l) => `${WHO[text(l['who'])] ?? ''}: ${text(l['text'])}`);
  }

  // -- Files

  /** Nothing when the file belongs to another space too. */
  #file(sha256: string, name: string, at: number, isLost: boolean): FileOut[] {
    const known = this.files.get(sha256);
    if (known !== undefined) return [{ ...known, name }];
    const row = this.#r
      .prepare(
        `SELECT size, media_type, ${elsewhere('b.labels')} AS mixed FROM blobs b WHERE sha256 = $sha256`,
      )
      .get({ sha256, space: this.#who.space });
    if (Number(row?.['mixed'] ?? 0) === 1) {
      this.#skip('other_spaces', sha256);
      return [];
    }
    const size = Number(row?.['size'] ?? 0);
    const there = statSync(join(this.#blobs, sha256), { throwIfNoEntry: false })?.size;
    const isWhole = row !== undefined && !isLost && there === size && !this.#lost.has(sha256);
    if (!isWhole) this.#skip('lost_files', sha256);
    const file: FileOut = {
      ...{ sha256, name, size, at, mediaType: text(row?.['media_type']) },
      path: isWhole ? this.#names.take('Files/', `${this.day(at)} ${name}`) : null,
    };
    this.files.set(sha256, file);
    return [file];
  }
  /** The pictures that the owner gave the bots of this space. No message names one that was chosen on the page of a bot. */
  #picturesOfBots(works: Works): void {
    const rows = this.#r
      .prepare(
        `SELECT substr(key, length('bot_picture:') + 1) AS bot, value, created_at FROM meta
         WHERE key GLOB 'bot_picture:*' ORDER BY key`,
      )
      .all();
    for (const row of rows) {
      const bot = text(row['bot']);
      if (works[bot]?.includes(this.#who.space) !== true) continue;
      this.#file(text(row['value']), `Picture of ${bot}.jpg`, Number(row['created_at']), false);
    }
  }
  #whole(): FileOut[] {
    return [...this.files.values()].filter((f) => f.path !== null);
  }

  /** `2026-12-25`, so that the files stand in the order of their days. */
  day(at: number): string {
    return Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(this.zone).toPlainDate().toString();
  }

  // -- What is known

  /**
   * A fact goes along with the space that it is in, and one about the owner with the space where it was learnt. Where
   * that was is known from its message or the proposal the owner accepted, even after an edit (R-533).
   */
  #facts(count: boolean): FactOut[] {
    const { space } = this.#who;
    return this.#r
      .prepare(
        `SELECT f.id, f.kind, f.subject, f.predicate, f.value, f.reason, f.valid_from, f.valid_to, f.superseded_by,
           f.home, ${elsewhere('f.labels')} AS mixed, f.id IN (${HIDDEN}) AS hidden
         FROM (${FACTS_WITH_HOME}) f
         WHERE f.value <> '(none)' ORDER BY f.subject COLLATE NOCASE, f.predicate COLLATE NOCASE, f.valid_from, f.n`,
      )
      .all({ space })
      .flatMap((f): FactOut[] => {
        const id = text(f['id']);
        const of = orNull(f['home'], text);
        const skip = (kind: LeftOutKind): FactOut[] => {
          if (count) this.#skip(kind, id);
          return [];
        };
        if (of === null && space !== HOME_SPACE)
          return Number(f['hidden']) === 1 ? [] : skip('not_known_of_which');
        if (of !== null && of !== space) return [];
        const words = [f['subject'], f['value'], f['reason']].map(text).join('\n');
        if (Number(f['hidden']) === 1 || this.#isForgotten(words)) return skip('forgotten');
        if (Number(f['mixed']) === 1) return skip('other_spaces');
        return [
          {
            ...{ id, kind: text(f['kind']), subject: text(f['subject']) },
            ...{ about: text(f['predicate']).replaceAll('_', ' '), value: text(f['value']) },
            ...{ reason: orNull(f['reason'], text), from: Number(f['valid_from']) },
            ...{ to: orNull(f['valid_to'], Number), replacedBy: orNull(f['superseded_by'], text) },
          },
        ];
      });
  }
  facts(): FactOut[] {
    const facts = this.#facts(false);
    const there = new Set(facts.map((f) => f.id));
    const open = new Set(facts.filter((f) => f.to === null).map((f) => f.id));
    const back = inDoubt(this.#r, [...open]);
    const ties = tiesOf(this.#r, [...open]).filter((x) => open.has(x.older) && open.has(x.newer));
    // What is not in the export is not named in it either.
    return facts.map((f) => {
      const beside = ties.flatMap((x) => (x.older === f.id ? [x.newer] : x.newer === f.id ? [x.older] : []));
      const replacedBy = f.replacedBy !== null && there.has(f.replacedBy) ? f.replacedBy : null;
      return {
        ...f,
        replacedBy,
        ...(back.has(f.id) ? { unsure: true } : {}),
        ...(beside.length === 0 ? {} : { unsettledWith: beside }),
      };
    });
  }

  people(): PersonOut[] {
    return this.#r
      .prepare(
        `SELECT name, kind, handles FROM entities e WHERE space = $space AND merged_into IS NULL
           AND NOT ${elsewhere('e.labels')} AND id NOT IN (${HIDDEN}) ORDER BY name COLLATE NOCASE, id`,
      )
      .all({ space: this.#who.space })
      .filter((e) => !this.#isForgotten(`${text(e['name'])}\n${text(e['handles'])}`))
      .map((e) => ({
        ...{ name: text(e['name']), kind: text(e['kind']) },
        handles: JSON.parse(text(e['handles'])) as unknown,
      }));
  }

  /** The rows of each tracker, as its bots and the owner wrote them. */
  lists(): { name: string; rows: unknown[] }[] {
    const rows = this.#r
      .prepare(
        `SELECT collection, data FROM records r WHERE space = $space AND deleted_at IS NULL
           AND NOT ${elsewhere('r.labels')} AND id NOT IN (${HIDDEN}) ORDER BY collection, created_at, id`,
      )
      .all({ space: this.#who.space })
      .filter((r) => !this.#isForgotten(text(r['data'])));
    const by = Map.groupBy(rows, (r) => text(r['collection']));
    return [...by].map(([name, all]) => ({
      name,
      rows: all.map((r) => JSON.parse(text(r['data'])) as unknown),
    }));
  }

  /** The pages that a wiki of the space has, line by line. */
  pages(): { title: string; lines: string[] }[] {
    const lines = this.#r.prepare(
      `SELECT l.text FROM wiki_lines l WHERE l.page_id = ? AND ${VISIBLE} ORDER BY l.section, l.n, l.id`,
    );
    return this.#r
      .prepare(
        `SELECT id, title FROM wiki_pages w WHERE space = $space AND state = 'live'
           AND NOT ${elsewhere('w.labels')} AND id NOT IN (${HIDDEN}) ORDER BY title, id`,
      )
      .all({ space: this.#who.space })
      .filter((p) => !this.#isForgotten(text(p['title'])))
      .map((p) => ({
        title: text(p['title']),
        lines: lines
          .all([text(p['id'])])
          .map((l) => text(l['text']))
          .filter((l) => !this.#isForgotten(l)),
      }));
  }

  // -- Notes

  #readNotes(o: { git: string; commit: string; works: Works }): void {
    const { notes, unknown } = notesOf(this.#r, { ...o, space: this.#who.space });
    for (const { path, text: whole } of notes) {
      if (this.#isForgotten(path)) {
        this.#skip('forgotten', path);
        continue;
      }
      const lines = whole.split('\n');
      const kept = lines.filter((l) => !this.#isForgotten(l));
      if (kept.length < lines.length) this.#skip('forgotten', path);
      const last = path.split('/').at(-1) ?? path;
      const folders = path.split('/').slice(0, -1).join('/');
      this.notes.push({ path, text: kept.join('\n'), out: this.#names.take(`Notes/${folders}/`, last) });
    }
    if (unknown > 0) this.#left.set('not_known_of_which', unknown);
  }

  // -- Meetings

  /** Each is a page beside the notes: what a bot made of it, and all that was said. */
  #readMeetings(): void {
    const rows = this.#r
      .prepare(
        `SELECT m.id, m.thread_id, ${elsewhere('t.labels')} AS mixed,
           t.private_to IS NOT NULL AND t.private_to <> $device AS closed
         FROM meetings m JOIN threads t ON t.id = m.thread_id WHERE m.space = $space ORDER BY m.id`,
      )
      .all(this.#who);
    const dates = new Dates(this.zone);
    for (const row of rows) {
      const meeting = readMeeting(this.#r, text(row['id']));
      if (meeting === null) continue;
      // Named once, as its chat is.
      if (Number(row['closed']) === 1) this.#skip('private_chats', meeting.threadId);
      else if (Number(row['mixed']) === 1) this.#skip('other_spaces', meeting.threadId);
      else {
        const { title, sound, notes } = meeting;
        const whole = pageOf({
          ...{ title, sound, lines: linesOf(this.#r, meeting.id), began: dates.time(meeting.startedAt) },
          ...(notes === undefined ? {} : { notes }),
        });
        const lines = whole.split('\n');
        const kept = lines.filter((l) => !this.#isForgotten(l));
        if (kept.length < lines.length) this.#skip('forgotten', meeting.id);
        const name = title === '' || this.#isForgotten(title) ? 'Meeting' : title;
        this.notes.push({
          ...{ path: `meetings/${meeting.id}.md`, text: kept.join('\n') },
          out: this.#names.take('Notes/Meetings/', name, '.md'),
        });
      }
    }
  }

  // -- What is missing

  #countMixed(): void {
    for (const table of ['entities', 'records', 'wiki_pages'])
      for (const { id } of this.#r
        .prepare(`SELECT id FROM ${table} x WHERE space = $space AND ${elsewhere('x.labels')}`)
        .all({ space: this.#who.space }))
        this.#skip('other_spaces', text(id));
  }

  #missing(): LeftOut[] {
    const counted: [LeftOutKind, number][] = [
      [
        'vault_values',
        this.#count("SELECT count(*) AS n FROM vault_items WHERE space = $space AND state <> 'removed'"),
      ],
      ['other_spaces', this.#left.get('other_spaces') ?? 0],
      ['not_known_of_which', this.#left.get('not_known_of_which') ?? 0],
      ['private_chats', this.#left.get('private_chats') ?? 0],
      ['forgotten', this.#left.get('forgotten') ?? 0],
      ['lost_files', this.#left.get('lost_files') ?? 0],
      [
        'sign_ins',
        this.#count("SELECT count(*) AS n FROM accounts WHERE space = $space AND state <> 'removing'"),
      ],
    ];
    const always: LeftOutKind[] = ['permissions', 'log', 'working_copies'];
    return [
      ...counted.flatMap(([what, n]) => (n === 0 ? [] : [{ what, n }])),
      ...always.map((what) => ({ what })),
    ];
  }
}

const WHO: Readonly<Record<string, Item['who']>> = {
  owner: 'owner',
  bot: 'bot',
  system: 'app',
  peer: 'peer',
};
