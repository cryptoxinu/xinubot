import type {
  ImportKept,
  ImportList,
  ImportListQuery,
  ImportedBot,
  ImportedChats,
  ImportedLine,
  ImportedState,
  ImportedWork,
  Json,
  JsonObject,
} from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { ownerZone } from '../../engine/zone.ts';
import { XinuError } from '../../errors.ts';
import type { OldMemory } from '../../memory/imported.ts';
import { spoken } from '../../memory/predicates.ts';
import type { NewFact } from '../../memory/types.ts';
import { NotPlain } from '../../plain-yaml.ts';
import type { CallContext } from '../../ports.ts';
import { parseAutomation } from '../../scheduler/automation.ts';
import { whenWords } from '../../scheduler/words.ts';
import type { Tx } from '../../store/index.ts';
import { readBot } from '../bot-file.ts';
import { filesIn } from '../file-proposals.ts';
import { botOf } from '../home-paths.ts';
import type { HomeRepo } from '../home-repo.ts';
import { newFrom } from '../new-bot.ts';
import type { Proposal, ProposalQueue } from '../proposals.ts';
import { isSpace } from '../names.ts';
import { frontOf, withFront } from '../front-matter.ts';
import { skillFront } from '../skill-front.ts';
import { Beside } from './beside.ts';
import { ODD_NOTE, hasOddCharacters, selectorNotes } from './convert/memory.ts';
import { ORDER_NOTE, readsAsOrder } from './orders.ts';
import { type Imports, folderGone } from './registry.ts';
import type { ChatSum, ImportReport, ReportItem } from './types.ts';

/** So many lines on one page, and so much of one note. */
const LINES = 200;
const MOST_CHARS = 2_000;
const CUT_NOTE = 'it is longer than what stands here, so it is not ticked for you before you have opened it';

export interface ListParts {
  imports: Pick<Imports, 'read' | 'inputOf' | 'add' | 'note'>;
  queue: Pick<ProposalQueue, 'find' | 'resolve' | 'broughtWith'>;
  memory: () => OldMemory;
  home: () => HomeRepo;
}
/** The folder of an import, for the conversations in it. */
export type Folder = Awaited<ReturnType<Imports['inputOf']>>;
interface Asked {
  item: ReportItem;
  p: Proposal;
}

/** What an import asks for, as the one list that the owner ticks, and the one tap that keeps it (rules 31 and 32). */
export class ImportLists {
  readonly #o: ListParts;

  constructor(o: ListParts) {
    this.#o = o;
  }

  read(r: Reader, id: string, q: ImportListQuery): ImportList {
    const { state } = this.#o.imports.read(r, id);
    const items = this.#items(r, id);
    const known = items.filter((i) => i.as === 'fact' || i.as === 'note');
    const last = this.#lastOfEach(r, known);
    const beside = new Beside(r, { queue: this.#o.queue, home: this.#o.home, bodyOf });
    const lines: ImportedLine[] = [];
    let next = Number(q.after ?? 0);
    for (; next < known.length && lines.length < LINES; next++) {
      const asked = this.#asked(r, known[next]);
      if (asked?.p.state === 'open') lines.push(this.#line(r, asked, last, beside));
    }
    const isFirst = q.after === undefined;
    const chats = isFirst ? this.#chats(r, id) : null;
    const of = <T>(as: ReportItem['as'], what: (a: Asked) => T): T[] =>
      !isFirst
        ? []
        : items.flatMap((i) => {
            const asked = i.as === as ? this.#asked(r, i) : null;
            return asked === null || asked.p.state === 'lapsed' ? [] : [what(asked)];
          });
    return {
      ...{ importId: id, state, kept: this.#kept(r, known), known: lines },
      ...(next < known.length ? { next: String(next) } : {}),
      ...(chats === null ? {} : { conversations: chats }),
      bots: of('bot', (a) => this.#bot(r, a)),
      tasks: of('task', (a) => this.#task(r, a)),
      routines: of('routine', (a) => this.#routine(r, a)),
      people: of('person', personOf),
    };
  }

  /**
   * Each of these as if it were accepted by itself. A line that needs a look of its own is in no such call, whatever the
   * app has sent: then nothing of the call is kept.
   */
  keep(t: Tx, id: string, ids: readonly string[], c: CallContext): ImportKept {
    const all = this.#items(t, id).filter((i) => i.as === 'fact' || i.as === 'note');
    const asked = new Map(
      all.flatMap((i) => {
        const a = this.#asked(t, i);
        return a === null ? [] : [[a.p.id, a] as const];
      }),
    );
    const refuse = (proposalId: string, reason: string, why: string): never => {
      throw new XinuError('conflict', why, { reason, proposalId });
    };
    let kept = 0;
    for (const one of new Set(ids)) {
      const a = asked.get(one);
      if (a === undefined) return refuse(one, 'not_in_list', 'this is no line of this import');
      // It was kept by a tap before, whose answer did not arrive.
      if (a.p.state === 'accepted') continue;
      if (a.p.state !== 'open') return refuse(one, 'answered', 'this line has its answer');
      const { sensitive, contradicts } = this.#line(t, a, new Map());
      if (sensitive === true) return refuse(one, 'sensitive', 'a sensitive line is kept by itself');
      if (contradicts !== undefined)
        return refuse(one, 'contradicts', 'a line that stands against what is known is kept by itself');
      try {
        this.#o.queue.resolve(t, one, { decision: 'accept' }, c);
      } catch (e) {
        if (!(e instanceof XinuError)) throw e;
        throw new XinuError(e.code, e.message, { ...e.details, proposalId: one });
      }
      kept++;
    }
    return { kept };
  }

  /** What names the folder, read before the transaction of the tap. */
  folderOf(id: string): Promise<Folder> {
    return this.#o.imports.inputOf(id);
  }
  /** Begins the import that keeps the conversations, once: a second tap finds it under way or done. */
  keepChats(t: Tx, id: string, folder: Folder): string {
    const { read, by, isGone } = this.#chatsBy(t, id);
    if (read === undefined) throw new XinuError('not_found', 'this import has found no conversations');
    if (isGone)
      throw new XinuError('conflict', 'these conversations were removed', {
        reason: 'conversations_removed',
      });
    if (by !== null && by.state !== 'failed') return by.id;
    if (folder === null || by?.report.chats?.needsFolder) throw folderGone();
    const input = Object.fromEntries(Object.entries(folder.input).filter(([k]) => OF_THE_FOLDER.includes(k)));
    let started: string;
    try {
      started = this.#o.imports.add(t, 'folder', { ...input, conversations: true }, folder.deviceId, {
        more: folder.more ?? {},
      });
    } catch (e) {
      // The archive was there for a day.
      if (e instanceof XinuError && e.code === 'not_found') throw folderGone();
      throw e;
    }
    // What an earlier one has kept came out of the same archive, and a purge of that finds it by this.
    const were = [...this.#before(t, id), ...(by === null ? [] : [by.id])];
    this.#o.imports.note(t, id, { chatsBy: started, ...(were.length === 0 ? {} : { chatsWere: were }) });
    return started;
  }
  #before(r: Reader, id: string): string[] {
    const { chatsWere = [] } = this.#o.imports.read(r, id).report as { chatsWere?: string[] };
    return chatsWere;
  }
  /** The conversations that an import has counted, and the later one that keeps them. */
  #chatsBy(
    r: Reader,
    id: string,
  ): {
    read?: ChatSum;
    by: { id: string; state: ImportedChats['state']; report: Partial<ImportReport> } | null;
    /** The owner has had them purged, also while they were still coming in. */
    isGone: boolean;
  } {
    const { chats, chatsBy, chatsGone, chatsClosed } = this.#o.imports.read(r, id)
      .report as Partial<ImportReport> & {
      chatsBy?: string;
      chatsGone?: boolean;
      chatsClosed?: boolean;
    };
    const isGone = chatsGone === true || chatsClosed === true;
    if (chats === undefined) return { by: null, isGone };
    if (chatsBy === undefined) return { read: chats, by: null, isGone };
    const { state, report } = this.#o.imports.read(r, chatsBy);
    const of = report as unknown as Partial<ImportReport>;
    const became =
      state === 'reading' ? 'reading' : state === 'failed' || of.partial === true ? 'failed' : 'kept';
    return { read: chats, by: { id: chatsBy, state: became, report: of }, isGone };
  }
  #chats(r: Reader, id: string): ImportedChats | null {
    const { read, by, isGone } = this.#chatsBy(r, id);
    // Of those that were purged nothing is told, and they are not offered again.
    if (read === undefined || isGone) return null;
    const { count, from, to } = read;
    const { kept = 0, leftOut = 0, since = 0, needsFolder = false } = by?.report.chats ?? {};
    const state = by?.state ?? 'open';
    const waits = state === 'open' || state === 'failed';
    return {
      ...{ count, state },
      // Before the tap, as it could only answer that.
      ...(waits && (needsFolder || !this.#hasFolder(r, id)) ? { pickAgain: true } : {}),
      ...(since === 0 ? {} : { since }),
      ...(from === undefined || to === undefined ? {} : { from, to }),
      ...(by === null ? {} : { importId: by.id, kept, leftOut }),
    };
  }

  /** Whether another import can still begin with the same folder, or with the archive that was sent. */
  #hasFolder(r: Reader, id: string): boolean {
    const row = r
      .prepare(
        `SELECT 1 FROM imports i WHERE id = ? AND source_blob IS NOT NULL
           AND (archive IS NULL OR EXISTS (SELECT 1 FROM blobs b WHERE b.sha256 = i.archive))`,
      )
      .get([id]);
    return row !== undefined;
  }

  /** The items of the report that asked for something, each proposal once. */
  #items(r: Reader, id: string): ReportItem[] {
    const { report } = this.#o.imports.read(r, id);
    const { items } = report as unknown as Partial<ImportReport>;
    const seen = new Set<string>();
    return (Array.isArray(items) ? items : []).filter(({ proposalId, as }) => {
      if (as === undefined || proposalId === undefined || seen.has(proposalId)) return false;
      seen.add(proposalId);
      return true;
    });
  }

  /** A fact that stands against another one by now goes on as a new proposal of the same digest. */
  #asked(r: Reader, item: ReportItem | undefined): Asked | null {
    if (item?.proposalId === undefined) return null;
    const p = this.#o.queue.find(r, item.proposalId);
    if (p === null || p.state !== 'lapsed') return p === null || p.target === '' ? null : { item, p };
    const again = r
      .prepare(
        `SELECT n.id FROM proposals p JOIN proposals n ON n.digest = p.digest AND n.id <> p.id AND n.state <> 'lapsed'
         WHERE p.id = ? AND p.kind = 'fact' ORDER BY n.id DESC LIMIT 1`,
      )
      .get([p.id]);
    const now = again === undefined ? null : this.#o.queue.find(r, String(again['id']));
    return now === null ? null : { item, p: now };
  }
  #kept(r: Reader, known: readonly ReportItem[]): number {
    const row = r
      .prepare(
        `SELECT count(*) AS n FROM proposals WHERE state = 'accepted' AND id IN (SELECT value FROM json_each(?))`,
      )
      .get([JSON.stringify(known.map((i) => i.proposalId))]);
    return Number(row?.['n'] ?? 0);
  }

  /** Of the lines that say something of the same thing, the last one: an old assistant wrote what is new below. */
  #lastOfEach(r: Reader, known: readonly ReportItem[]): Map<string, { last: string; n: number }> {
    const rows = r
      .prepare(
        `SELECT p.id, p.target FROM json_each(?) j JOIN proposals p ON p.id = j.value
         WHERE p.kind = 'fact' AND p.state = 'open' ORDER BY j.key`,
      )
      .all([JSON.stringify(known.map((i) => i.proposalId))]);
    const of = new Map<string, { last: string; n: number }>();
    for (const { id, target } of rows)
      of.set(String(target), { last: String(id), n: (of.get(String(target))?.n ?? 0) + 1 });
    return of;
  }

  /** `beside`: only for the list. What the owner has ticked in it is kept. */
  #line(
    r: Reader,
    { item, p }: Asked,
    last: ReadonlyMap<string, { last: string; n: number }>,
    beside?: Beside,
  ): ImportedLine {
    const bot = /^(?:bots|profiles|agents)\/([^/]+)\//i.exec(item.source)?.[1];
    // The one tap keeps nothing that the owner could not have seen in the list.
    const why = (text: string, isCut: boolean): string[] => [
      ...(hasOddCharacters(text) || item.notes.includes(ODD_NOTE) ? [ODD_NOTE] : []),
      ...selectorNotes(text),
      ...(isCut ? [CUT_NOTE] : []),
      ...(readsAsOrder(text) ? [ORDER_NOTE] : []),
    ];
    const about = (more: readonly string[]) => ({
      ...{ proposalId: p.id, source: item.source, notes: [...new Set([...item.notes, ...more])] },
      ...(item.part === undefined ? {} : { part: item.part }),
      ...(bot === undefined ? {} : { bot }),
    });
    if (p.kind !== 'fact') {
      const sensitive = (p.source as JsonObject | null)?.['sensitive'] === true;
      const text = bodyOf(filesIn(p)[0]?.text ?? '');
      const isCut = text.length > MOST_CHARS;
      const other = beside?.of(p) ?? null;
      const against = [
        ...why(text, isCut),
        // Its name stands above the note, where a bot reads it too.
        ...(namesIn(item.source).some(readsAsOrder) ? [ORDER_NOTE] : []),
        ...(other === null ? [] : [other]),
      ];
      return {
        ...{ ...about(against), kind: 'note', text: cut(text), ticked: !sensitive && against.length === 0 },
        ...(isCut ? { isCut: true } : {}),
        ...(sensitive ? { sensitive } : {}),
      };
    }
    const fact = p.change as unknown as NewFact;
    const against = this.#o.memory().against(r, fact);
    const same = last.get(p.target);
    const isOneOfMore = same !== undefined && same.n > 1;
    const odd = [...new Set([fact.value, said(fact)].flatMap((text) => why(text, false)))];
    return {
      ...{ ...about(odd), kind: 'fact', text: said(fact) },
      ticked: !fact.sensitive && odd.length === 0 && against === null && (!isOneOfMore || same.last === p.id),
      ...(fact.sensitive ? { sensitive: true } : {}),
      ...(isOneOfMore ? { about: same.last } : {}),
      ...(against === null ? {} : { contradicts: { factId: against.id, text: said(against) } }),
    };
  }

  #bot(r: Reader, { item, p }: Asked): ImportedBot {
    const slug = botOf(p.target) ?? /^bots\/([^/]+)$/.exec(p.target)?.[1] ?? '';
    const of = { proposalId: p.id, state: p.state as ImportedState, slug, notes: item.notes };
    const brings = this.#o.queue.broughtWith(r, p).length;
    if (p.kind !== 'bot') return { ...of, brings, name: this.#nameOf(r, slug), into: true };
    const { text = p.diff } = (p.change ?? {}) as { text?: string };
    const file = newFrom(text).files.find((f) => f.path.endsWith('/BOT.yaml'))?.text ?? '';
    return { ...of, brings, name: readBot(file).file.name };
  }
  #nameOf(r: Reader, slug: string): string {
    const text = this.#o.home().view(r)?.read(`bots/${slug}/BOT.yaml`) ?? null;
    return text === null ? slug : readBot(text).file.name;
  }

  #work(r: Reader, { item, p }: Asked): Omit<ImportedWork, 'name' | 'text'> {
    const bot = botOf(p.target);
    const isThere = bot === null || (this.#o.home().view(r)?.read(`bots/${bot}/BOT.yaml`) ?? null) !== null;
    return {
      ...{ proposalId: p.id, state: p.state as ImportedState, notes: item.notes },
      ...(bot === null ? {} : { bot }),
      ...(bot === null || isThere ? {} : { waitsFor: bot }),
    };
  }
  #task(r: Reader, a: Asked): ImportedWork {
    const main = filesIn(a.p).find((f) => f.path.endsWith('/SKILL.md'))?.text ?? '';
    const { name, description } = frontIn(main);
    return {
      ...this.#work(r, a),
      ...{ name: textOr(name, a.item.target ?? ''), text: cut(textOr(description, '')) },
    };
  }
  #routine(r: Reader, a: Asked): ImportedWork {
    const { name, prompt, trigger } = parseAutomation(filesIn(a.p)[0]?.text ?? '');
    return { ...this.#work(r, a), name, text: cut(prompt ?? ''), when: whenWords(trigger, ownerZone(r)) };
  }
}

/** What of an import names the folder. The rest of it was for what is on the list. */
const OF_THE_FOLDER = ['root', 'archive', 'space', 'defaultZone'];

function personOf({ item, p }: Asked): ImportedWork {
  const { name, handle, audience } = p.change as { name: string; handle: string; audience: string };
  return {
    ...{ proposalId: p.id, state: p.state as ImportedState, name: textOr(name, handle) },
    ...{ text: audience, notes: item.notes },
  };
}
const textOr = (v: unknown, or: string): string => (typeof v === 'string' && v.trim() !== '' ? v.trim() : or);
const cut = (text: string): string =>
  text.length <= MOST_CHARS ? text : text.slice(0, MOST_CHARS).replace(/[\uD800-\uDBFF]$/, '');
/** The names in a path, as somebody reads them. */
const namesIn = (path: string): string[] =>
  path.split('/').map((name) => name.replace(/\.[a-z]+$/i, '').replaceAll(/[-_]+/g, ' '));

/** What an import writes above a note, and what may stand there. Whatever else stands there is of the old assistant. */
const OURS: Readonly<Record<string, (said: unknown) => boolean>> = {
  space: (said) => typeof said === 'string' && isSpace(said),
  imported_from: (said) => typeof said === 'string',
  date: (said) => typeof said === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(said),
};
/**
 * Without the lines above it, if they are to the letter what code writes there. Where the old assistant had some of its
 * own, as a date that is none or a remark beside one, all of them are shown.
 */
const bodyOf = (text: string): string => {
  try {
    const front = Object.entries(frontOf(text));
    if (front.length === 0 || !front.every(([key, said]) => Object.hasOwn(OURS, key) && OURS[key]?.(said)))
      return text.trim();
    const above = front.reduce((all, [key, said]) => withFront(all, [key], String(said)), '');
    return (text.startsWith(above) ? text.slice(above.length) : text).trim();
  } catch (e) {
    if (e instanceof NotPlain) return text.trim();
    throw e;
  }
};
function frontIn(text: string): Record<string, Json | undefined> {
  try {
    return (skillFront(text)?.front ?? {}) as Record<string, Json | undefined>;
  } catch (e) {
    if (e instanceof NotPlain) return {};
    throw e;
  }
}

/** A fact as one line: a sentence of which nobody knows the kind stands as it was written. */
function said({ subject, predicate, value }: Pick<NewFact, 'subject' | 'predicate' | 'value'>): string {
  if (predicate.startsWith('known/')) return value;
  const what = spoken(predicate);
  return subject === 'owner' ? `Your ${what}: ${value}` : `${subject}, ${what}: ${value}`;
}
