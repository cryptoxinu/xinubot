import type { MessageBlock } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import { noticeThread, putNotice } from '../engine/health.ts';
import { HIDDEN } from '../memory/tombstones.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import type { FetchPage } from '../tools/web/fetch-tool.ts';
import { switchOf } from './guard.ts';
import { type OwnParts, addText, addWords, isOpenMessage, labelsOf, requirePages } from './own.ts';
import { digester, link, readSource } from './rows.ts';
import type { Reader } from './types.ts';

const MOST_FILE = 1024 * 1024;
const FETCH_MS = 60_000;
const TEXT_FILE = /\.(?:txt|text|md|markdown)$/i;
export const ADDED = 'wiki_added';

export interface AddParts extends OwnParts {
  clock: Clock;
  store: () => Store;
  log: () => Logger;
  fetchPage: () => FetchPage;
}
export interface Added {
  sourceId: string;
  state: 'present' | 'fetching';
}
export interface Where {
  pages: readonly string[];
  /** The message in which the owner asked for it. */
  message?: string;
}

/** What the owner adds with their own hand or in their own words. No tool, run or model comes here (rule 27). */
export class Adding {
  readonly #p: AddParts;
  readonly #under = new Map<string, AbortController>();
  #isOver = false;
  constructor(p: AddParts) {
    this.#p = p;
  }

  /** A file that an app has uploaded, or that came with a message. */
  file(t: Tx, space: string, f: { sha256: string; name: string | null }, w: Where): Added {
    this.#requireSigned(t, space, 'added');
    const pages = requirePages(t, space, w.pages);
    const row = t
      .prepare('SELECT size, media_type, labels, origin FROM blobs WHERE sha256 = ?')
      .get([f.sha256]);
    const labels = row === undefined ? null : (JSON.parse(String(row['labels'])) as { spaces: string[] });
    if (row?.['origin'] !== 'owner' || labels === null || labels.spaces.some((s) => s !== space))
      throw new XinuError('not_found', 'there is no such file');
    const type = String(row['media_type']);
    const isText =
      /^text\/(?:plain|markdown)\b/.test(type) ||
      (type === 'application/octet-stream' && (f.name === null || TEXT_FILE.test(f.name)));
    if (!isText || Number(row['size']) > MOST_FILE)
      throw new XinuError('unsupported', 'only a text or Markdown file of up to 1 MB can be added so far');
    const bytes = this.#p.blobs().readNow(f.sha256);
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes ?? new Uint8Array());
    } catch {
      throw new XinuError('unsupported', 'this file is no text');
    }
    const told = {
      ...{ title: f.name, text, labels: labelsOf(space, { untrusted: true }) },
      ...(w.message === undefined ? {} : { from: [w.message] }),
    };
    return { sourceId: addText(this.#p, t, space, told, pages), state: 'present' };
  }

  /** One that was added before, on more pages. */
  again(t: Tx, space: string, source: string, pages: readonly string[]): Added {
    const ids = requirePages(t, space, pages);
    const s = readSource(t, space, source);
    if (s?.state !== 'present' || (s.kind !== 'added' && s.kind !== 'found'))
      throw new XinuError('not_found', 'there is no such source');
    for (const page of ids) link(t, page, source, this.#p.now());
    return { sourceId: source, state: 'present' };
  }

  /** One answer of a bot, as it stands (rule 46). */
  message(t: Tx, space: string, id: string, w: Where): Added {
    this.#requireSigned(t, space, 'found');
    const pages = requirePages(t, space, w.pages);
    const row = t
      .prepare(
        `SELECT m.role, m.blocks, m.created_at, h.bot, h.labels FROM messages m JOIN threads h ON h.id = m.thread_id
         WHERE m.id = ?`,
      )
      .get([id]);
    if (row === undefined || !isOpenMessage(t, id, space))
      throw new XinuError('not_found', 'there is no such message here');
    if (row['role'] !== 'bot')
      throw new XinuError('invalid_argument', 'only an answer of a bot can be added');
    const text = (JSON.parse(String(row['blocks'])) as MessageBlock[])
      .flatMap((b) => (b.type === 'text' ? [b.text] : []))
      .join('\n\n');
    const labels = labelsOf(space, { ...(JSON.parse(String(row['labels'])) as object), untrusted: true });
    const source = addWords(
      this.#p,
      t,
      space,
      {
        ...{ message: id, bot: String(row['bot']), at: Number(row['created_at']), title: null, text },
        labels: { ...labels, spaces: [space] },
      },
      pages,
    );
    if (source === null) throw new XinuError('invalid_argument', 'there is no text in this message');
    return { sourceId: source, state: 'present' };
  }

  /** An address is asked for once (rule 28), after this transaction. */
  address(t: Tx, space: string, given: string, w: Where): Added {
    this.#requireSigned(t, space, 'added');
    const pages = requirePages(t, space, w.pages);
    const url = given.trim();
    if (!/^https?:\/\/[^\s]+$/i.test(url)) throw new XinuError('invalid_argument', 'this is no web address');
    if (this.#p.redactor().redact(url, 'store', { thread: null }).text !== url)
      throw new XinuError(
        'invalid_argument',
        'this address holds what looks like a key, so it is not opened',
      );
    const id = this.#p.newId('wks');
    const now = this.#p.now();
    const ref = { urls: [url], ...(w.message === undefined ? {} : { from: [w.message] }) };
    t.prepare(
      `INSERT INTO wiki_sources (id, space, kind, item_digest, ref, at, by_owner, labels, state, created_at)
       VALUES (?, ?, 'added', ?, ?, ?, 0, ?, 'fetching', ?)`,
    ).run([
      ...[id, space, digester(t)(id), JSON.stringify(ref), now],
      ...[JSON.stringify(labelsOf(space, { untrusted: true })), now],
    ]);
    for (const page of pages) link(t, page, id, now);
    this.#p.clock.setTimer(0, () => void this.#fetch(id));
    return { sourceId: id, state: 'fetching' };
  }

  /** At a start: what a stop cut off is not asked for a second time without the owner. */
  interrupted(t: Tx): void {
    for (const x of t.prepare("SELECT id, space FROM wiki_sources WHERE state = 'fetching'").all())
      this.#over(t, String(x['id']), 'I was stopped while I read it. Add it once more if you still want it.');
  }
  stop(): void {
    this.#isOver = true;
    for (const c of this.#under.values()) c.abort();
  }

  #requireSigned(r: Reader, space: string, kind: 'added' | 'found'): void {
    if (switchOf(r, space)?.kinds.includes(kind) !== true)
      throw new XinuError(
        'policy_blocked',
        'the wiki of this space is switched off, so nothing comes into it',
      );
  }
  /** The row as it stands while it may still be asked for, with the signature that counts. */
  #open(r: Reader, id: string): { space: string; url: string; signing: string } | null {
    const row = r
      .prepare(
        `SELECT s.space, s.ref FROM wiki_sources s WHERE s.id = ? AND s.state = 'fetching'
           AND NOT EXISTS (SELECT 1 FROM json_each(s.ref, '$.from') f WHERE f.value IN (${HIDDEN}))`,
      )
      .get([id]);
    if (row === undefined) return null;
    const space = String(row['space']);
    const on = switchOf(r, space);
    const [url] = (JSON.parse(String(row['ref'])) as { urls: string[] }).urls;
    return on?.kinds.includes('added') !== true || url === undefined ? null : { space, url, signing: on.id };
  }

  async #fetch(id: string): Promise<void> {
    const { store, clock, log } = this.#p;
    if (this.#isOver) return;
    const before = store().readTx((r) => this.#open(r, id));
    const stop = new AbortController();
    const timer = clock.setTimer(FETCH_MS, () => stop.abort());
    this.#under.set(id, stop);
    try {
      const page =
        before === null
          ? null
          : await this.#p.fetchPage()(before.space, before.url, 'owner', stop.signal, 0, { whole: true });
      // With the daemon it ends, and the next start says that it was interrupted.
      if (this.#isOver) return;
      store().tx((t) => {
        const now = this.#open(t, id);
        if (now === null || before === null || now.signing !== before.signing)
          this.#over(t, id, 'It was not kept, as the wiki was switched off or your message was forgotten.');
        else if (page?.status === 'ok') this.#keep(t, id, now, page);
        else
          this.#over(
            t,
            id,
            page?.status === 'error'
              ? page.error.message
              : 'The page could not be read without a sign-in or a browser.',
          );
      });
    } catch (e) {
      if (this.#isOver) return;
      log().error('wiki.fetch', e, { source: id });
      store().tx((t) => {
        this.#over(t, id, 'The page did not answer.');
      });
    } finally {
      timer.cancel();
      this.#under.delete(id);
    }
  }
  #keep(
    t: Tx,
    id: string,
    { space, url }: { space: string; url: string },
    page: { title: string; text: string },
  ): void {
    const pages = t
      .prepare(
        "SELECT p.id FROM wiki_links k JOIN wiki_pages p ON p.id = k.page_id WHERE k.source_id = ? AND p.state = 'live'",
      )
      .all([id])
      .map((x) => String(x['id']));
    const from = readSource(t, space, id)?.ref?.from;
    const thread = this.#threadOf(t, id);
    this.#drop(t, id);
    const told = {
      ...{ title: page.title, text: page.text, urls: [url], labels: labelsOf(space, { untrusted: true }) },
      ...(from === undefined ? {} : { from }),
    };
    let text = `"${page.title.slice(0, 120)}" is in the wiki now${pages.length === 0 ? ', and on no page yet' : ''}.`;
    try {
      t.savepoint(() => addText(this.#p, t, space, told, pages));
    } catch (e) {
      if (!(e instanceof XinuError)) throw e;
      text = `The page was not added: ${e.message}.`;
    }
    this.#tell(t, space, thread, text);
  }
  #over(t: Tx, id: string, why: string): void {
    const space = t.prepare('SELECT space FROM wiki_sources WHERE id = ?').get([id])?.['space'];
    if (space === undefined) return;
    const thread = this.#threadOf(t, id);
    this.#drop(t, id);
    this.#tell(t, String(space), thread, `The page was not added to the wiki. ${why}`);
  }
  #drop(t: Tx, id: string): void {
    t.prepare('DELETE FROM wiki_links WHERE source_id = ?').run([id]);
    t.prepare("DELETE FROM wiki_sources WHERE id = ? AND state = 'fetching'").run([id]);
  }
  /** Where the owner asked for it, when it was in a talk. */
  #threadOf(r: Reader, id: string): string | null {
    const row = r
      .prepare(
        `SELECT m.thread_id AS id FROM wiki_sources s, json_each(s.ref, '$.from') f JOIN messages m ON m.id = f.value
         WHERE s.id = ? LIMIT 1`,
      )
      .get([id]);
    return row === undefined ? null : String(row['id']);
  }
  #tell(t: Tx, space: string, thread: string | null, text: string): void {
    const threadId = thread ?? noticeThread(t, [space]);
    if (threadId !== null) putNotice(t, { code: ADDED, text, threadId, labels: labelsOf(space) });
  }
}
