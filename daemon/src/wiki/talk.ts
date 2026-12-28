import type { MessageBlock, NoticeAction } from '@xinu/proto';
import { SPACES, SPACE_NAMES } from '../bots/names.ts';
import { XinuError } from '../errors.ts';
import { putNotice } from '../engine/health.ts';
import { isInTheirHand } from '../gateway/owner-act.ts';
import type { FirstMessage, HandlerAnswer, HandlerContext } from '../runtime/turn-handlers.ts';
import type { BlobStore, Tx } from '../store/index.ts';
import type { Adding } from './add.ts';
import { ADDED } from './add.ts';
import { switchOf } from './guard.ts';
import { type OwnParts, labelsOf, pagesNamed } from './own.ts';
import { phraseLists } from './recipes.ts';
import { nameForm, readPage, readSource } from './rows.ts';
import { type StartParts, changePage, startPage } from './start.ts';
import { MOST_TITLE, type Reader } from './types.ts';

export const STARTED = 'wiki_started';
export const NAMED = 'wiki_named';

/** What the owner can say to the wiki in words of their own. */
export type Said =
  | { do: 'add'; rest: string }
  | { do: 'start'; name: string }
  | { do: 'name'; page: string; name: string }
  | { do: 'keep'; space: string | null };

const POLITE = /^(?:(?:please|and|also|ok|okay|hey|now|can you|could you|would you|will you)[,\s]+)+/i;
const END = /[\s.!?"'”’]+$/u;
const START = /^["'“‘\s]+/u;
const bare = (text: string): string => text.replace(START, '').replace(END, '');
const spaced = (phrase: string): string => phrase.replace(/ /g, '\\s+');
const PHRASES = phraseLists('triggers.yaml');
const beginsWith = (name: string): RegExp =>
  new RegExp(`^(?:${(PHRASES[name] ?? []).map(spaced).join('|')})(?![\\p{L}\\p{N}])\\s*`, 'iu');
const [ADD, PAGE, KEEP] = ['wiki_add', 'wiki_page', 'wiki_keep'].map(beginsWith);
const ALSO = /^(.{2,120}?)\s+(?:is|are)\s+also\s+(?:called|known\s+as)\s+(.{2,120})$/iu;
const LINK = /https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/giu;
const PLEASE = /[,\s]+(?:please|thanks|thank you)$/i;

/** Null: this is nothing for the wiki, or it says more than one thing, and then the bot answers. */
export function saidToWiki(words: string): Said | null {
  const text = words.trim().replace(POLITE, '');
  if (ADD?.test(text) === true) return { do: 'add', rest: text.replace(ADD, '') };
  const one = bare(text).replace(PLEASE, '');
  if (one.includes('\n') || /[.!?]\s/.test(one)) return null;
  if (PAGE?.test(one) === true) {
    const name = bare(one.replace(PAGE, ''));
    return name === '' || name.length > MOST_TITLE ? null : { do: 'start', name };
  }
  if (KEEP?.test(one) === true) {
    const name = nameForm(bare(one.replace(KEEP, '')).replace(/^(?:my|the)\s+/i, ''));
    return {
      do: 'keep',
      space: SPACES.find((s) => s === name || nameForm(SPACE_NAMES[s] ?? '') === name) ?? null,
    };
  }
  const also = ALSO.exec(one);
  return also === null ? null : { do: 'name', page: bare(also[1] ?? ''), name: bare(also[2] ?? '') };
}

export interface TalkParts {
  own: OwnParts;
  start: StartParts;
  adding: Adding;
}
interface Reply {
  text: string;
  code?: string;
  pageId?: string;
  /** The app opens the wiki of the space, or the page. */
  opens?: boolean;
  /** What "Undo" takes back. */
  undo?: Record<string, string>;
}
const KIND = { person: 'a person', company: 'a company', project: 'a project' } as const;

/** What the owner says to the wiki is done by code, and the answer says what was done (rules 27, 37 and 39). */
export class WikiTalk {
  readonly #p: TalkParts;
  constructor(p: TalkParts) {
    this.#p = p;
  }

  answer = (m: FirstMessage, ctx: HandlerContext): HandlerAnswer => {
    const said = saidToWiki(m.words);
    if (said === null) return 'pass';
    const isFor = ctx.read(
      (r) =>
        isInTheirHand(r, m.id) &&
        // A sentence about a name that no page has is no word to the wiki.
        (said.do !== 'name' || this.#pageCalled(r, m.space, said.page) !== null),
    );
    if (!isFor) return 'pass';
    return {
      handled: (t) => {
        let reply: Reply;
        try {
          reply = t.savepoint(() => this.#do(t, m, said));
        } catch (e) {
          if (!(e instanceof XinuError)) throw e;
          reply = { text: `${e.message.slice(0, 1).toUpperCase()}${e.message.slice(1)}.`, opens: true };
        }
        const { code = ADDED, text, pageId, opens = false, undo } = reply;
        const actions: NoticeAction[] = [
          ...(opens ? (['open'] as const) : []),
          ...(undo === undefined ? [] : (['undo'] as const)),
          'ack',
        ];
        putNotice(t, {
          ...{ code, text, actions, threadId: m.threadId, runId: m.runId, labels: labelsOf(m.space) },
          opens: {
            place: 'wiki',
            values: { ...undo, space: m.space, ...(pageId === undefined ? {} : { page: pageId }) },
          },
        });
        return undefined;
      },
    };
  };

  #pageCalled(r: Reader, space: string, name: string): string | null {
    // A person is called what the owner's contacts say, and what else is said of a name is for the memory.
    const all = pagesNamed(this.#p.own, r, space, name).filter(
      (page) =>
        page.kind !== 'person' && [page.title, ...page.aliases].some((x) => nameForm(x) === nameForm(name)),
    );
    const [one] = all;
    return all.length === 1 && one !== undefined ? one.id : null;
  }

  #do(t: Tx, m: FirstMessage, said: Said): Reply {
    const { space } = m;
    const name = SPACE_NAMES[space] ?? space;
    if (t.prepare('SELECT private_to AS p FROM threads WHERE id = ?').get([m.threadId])?.['p'] !== null)
      return {
        text: 'Nothing of a private talk goes into the wiki. Say it in another talk, or do it under Wiki.',
      };
    if (said.do === 'keep') {
      const other = said.space !== null && said.space !== space ? SPACE_NAMES[said.space] : undefined;
      return {
        text:
          other === undefined
            ? `Open this and sign, and I keep pages on the people and companies of ${name}.`
            : `This talk is in ${name}. Ask me in a talk of ${other}, or switch it on there under Wiki.`,
        opens: other === undefined,
      };
    }
    const isOff = switchOf(t, space) === null;
    const later = isOff
      ? ` The wiki of ${name} is switched off, so nothing is written on it before you switch it on.`
      : '';
    if (said.do === 'start') {
      const { pageId, kind } = startPage(this.#p.start, t, space, said.name);
      const text = `There is a page on ${readPage(t, space, pageId)?.title ?? said.name} now, as ${KIND[kind]}.`;
      return { code: STARTED, text: `${text}${later}`, pageId, opens: true, undo: { page: pageId } };
    }
    if (said.do === 'name') {
      const page = this.#pageCalled(t, space, said.page) ?? '';
      const isDomain = readPage(t, space, page)?.kind === 'company';
      changePage(this.#p.start, t, space, page, isDomain ? { domain: said.name } : { alias: said.name });
      const text = `The page on ${said.page} is found under ${said.name} too.`;
      return {
        code: NAMED,
        text: `${text}${later}`,
        pageId: page,
        opens: true,
        undo: { page, name: said.name },
      };
    }
    return isOff
      ? {
          text: `The wiki of ${name} is switched off, so nothing comes into it. Open this to switch it on.`,
          opens: true,
        }
      : this.#add(t, m, said.rest);
  }

  /** The one thing that came with these words, or else the last answer of the bot. */
  #add(t: Tx, m: FirstMessage, rest: string): Reply {
    const { space } = m;
    const { adding, own } = this.#p;
    const blocks = JSON.parse(
      String(t.prepare('SELECT blocks FROM messages WHERE id = ?').get([m.id])?.['blocks'] ?? '[]'),
    ) as MessageBlock[];
    const files = blocks.flatMap((b) => (b.type === 'attachment' ? [{ sha256: b.blob, name: b.name }] : []));
    const links = [...new Set(m.words.match(LINK) ?? [])];
    if (files.length + links.length > 1)
      return {
        text: `There are ${files.length + links.length} things here. Give me one at a time for the wiki.`,
      };
    const pages = pagesNamed(own, t, space, rest.replace(LINK, ' '));
    const where = { pages: pages.map((p) => p.id), message: m.id };
    const [first] = pages;
    const place =
      pages.length === 0
        ? 'It is on no page yet: open this to choose one'
        : `It goes on the page${pages.length === 1 ? '' : 's'} ${pages.map((p) => readableTitle(p.title)).join(' and ')} in the next night`;
    const open = { opens: true, ...(first === undefined ? {} : { pageId: first.id }) };
    const [file] = files;
    const [link] = links;
    if (link !== undefined) {
      adding.address(t, space, link, where);
      return { ...open, text: 'I am reading the page for the wiki, and tell you here when it is in.' };
    }
    if (file !== undefined) {
      const { sourceId } = adding.file(t, space, file, where);
      return { ...open, text: `The file is in the wiki. ${place}.`, undo: { source: sourceId } };
    }
    const answer = t
      .prepare(
        `SELECT id FROM messages WHERE thread_id = ?1 AND role = 'bot'
           AND rowid < (SELECT rowid FROM messages WHERE id = ?2) ORDER BY rowid DESC LIMIT 1`,
      )
      .get([m.threadId, m.id])?.['id'];
    if (typeof answer !== 'string')
      return {
        text: 'There is nothing here to add. Send a text file or an address with it, or say it after an answer.',
      };
    const { sourceId } = adding.message(t, space, answer, where);
    return { ...open, text: `My last answer is in the wiki. ${place}.`, undo: { source: sourceId } };
  }
}
const readableTitle = (title: string): string => (title === '' ? 'without a name' : title);

/** "Undo" at such an answer: nothing was written from it yet, or it is forgotten at the page itself. */
export function takeBack(t: Tx, blobs: Pick<BlobStore, 'dropNow'>, values: Record<string, unknown>): void {
  const text = (k: string): string | null => (typeof values[k] === 'string' ? values[k] : null);
  const [space, page, source, name] = [text('space') ?? '', text('page'), text('source'), text('name')];
  const refuse = (): never => {
    throw new XinuError('conflict', 'something was written from it by now. Open the page to take that out');
  };
  if (source !== null) {
    if (
      t
        .prepare('SELECT 1 AS n FROM wiki_links WHERE source_id = ? AND done_rev IS NOT NULL')
        .get([source]) !== undefined
    )
      refuse();
    t.prepare('DELETE FROM wiki_links WHERE source_id = ?').run([source]);
    const row = readSource(t, space, source);
    // One that was there before from elsewhere only leaves the pages.
    if (row === null || (row.ref?.from ?? []).length + (row.ref?.urls ?? []).length > 1) return;
    t.prepare('DELETE FROM wiki_sources WHERE id = ?').run([source]);
    if (row.blob !== null) blobs.dropNow(t, row.blob);
    return;
  }
  const there = page === null ? null : readPage(t, space, page);
  if (there === null) return;
  if (name !== null) {
    const aliases = there.aliases.filter((a) => nameForm(a) !== nameForm(name));
    t.prepare('UPDATE wiki_pages SET aliases = ?, rev = rev + 1 WHERE id = ?').run([
      JSON.stringify(aliases),
      there.id,
    ]);
    return;
  }
  if (t.prepare('SELECT 1 AS n FROM wiki_lines WHERE page_id = ? LIMIT 1').get([there.id]) !== undefined)
    refuse();
  if (there.anchor !== null) {
    // What the owner wrote to them still counts, so it begins by itself when it would have.
    t.prepare("UPDATE wiki_pages SET state = 'candidate', rev = rev + 1 WHERE id = ?").run([there.id]);
    return;
  }
  t.prepare('DELETE FROM wiki_links WHERE page_id = ?').run([there.id]);
  t.prepare('DELETE FROM wiki_pages WHERE id = ?').run([there.id]);
}
