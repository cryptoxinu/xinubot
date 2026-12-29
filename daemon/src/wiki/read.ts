import type {
  Labels,
  WikiAnswer,
  WikiForgotten,
  WikiKind,
  WikiNight,
  WikiOffer,
  WikiPageKind,
  WikiPageView,
  WikiRow,
  WikiSourceRow,
  WikiSourceView,
} from '@xinu/proto';
import { findRow, signInOf } from '../connections/rows.ts';
import { dayOf } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import type { People } from '../memory/people.ts';
import type { Clock, Redactor } from '../ports.ts';
import type { Store } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { nameShown } from './checks.ts';
import type { WikiFeed } from './feeds/types.ts';
import { switchOf } from './guard.ts';
import { knownOf, opens } from './known.ts';
import { writerOf } from './night.ts';
import { nightOf } from './night-gate.ts';
import {
  digester,
  labelsOfPage,
  linesOf,
  nameForm,
  pagesIn,
  readPage,
  readSource,
  sourceOf,
  waitingFor,
} from './rows.ts';
import {
  HISTORY,
  type Line,
  MOST_HISTORY,
  NIGHT_CALLS,
  type Page,
  type Reader,
  SECTIONS,
  type Source,
} from './types.ts';

const MOST_RELATED = 8;
/** What the tool gives at once: 2,500 tokens. */
const MOST_CHARS = 9_000;
const MOST_ROWS = 40;
const WINS = "From the owner's own facts. These win over the lines below.";
const TAKE_FROM_SOURCE =
  'Take figures, dates and promises from the source (`wiki.source`), not from this page.';
const HIDES =
  'Lines are hidden here, because something that they may rest on was forgotten. Take that back, or remove it for good.';

export interface WikiReaderParts {
  clock: Clock;
  store: () => Store;
  people: () => Pick<People, 'get'>;
  redactor: () => Redactor;
  feeds: () => readonly WikiFeed[];
  zone: (r: Reader) => string;
  /** The stored text of a source that no account has. */
  stored: (s: Source) => string | null;
  offer: (r: Reader, space: string) => WikiOffer | null;
  /** The next event with whom or what a page is about (rule 49). */
  next: (space: string, page: Page) => Promise<string | null>;
}
export interface Told {
  text: string;
  labels: Labels;
}

/** The one way in which anybody reads the wiki: the tool, the apps, and nothing by itself (rule 17). */
export class WikiReader {
  readonly #p: WikiReaderParts;
  constructor(p: WikiReaderParts) {
    this.#p = p;
  }

  #titleOf(r: Reader, page: Page): string {
    // The owner named it, or code by a domain.
    if (page.anchor === null) return page.title;
    const name = this.#p.people().get(r, { space: page.space }, page.anchor)?.name;
    return nameShown(this.#p.redactor(), name ?? page.title);
  }
  #row(r: Reader, page: Page, lines?: number): WikiRow {
    return {
      ...{ id: page.id, kind: page.kind, title: this.#titleOf(r, page) },
      lines: lines ?? linesOf(r, page.id).length,
      ...(page.writtenAt === null ? {} : { writtenAt: page.writtenAt }),
    };
  }
  rows(r: Reader, space: string, q: { kind?: WikiPageKind; query?: string } = {}): WikiRow[] {
    const asked = nameForm(q.query ?? '');
    return pagesIn(r, space)
      .filter((p) => q.kind === undefined || p.kind === q.kind)
      .filter(
        (p) =>
          asked === '' || [this.#titleOf(r, p), ...p.aliases].some((name) => nameForm(name).includes(asked)),
      )
      .map((p) => this.#row(r, p))
      .sort((a, b) => a.title.localeCompare(b.title, 'en') || a.id.localeCompare(b.id));
  }

  answer(r: Reader, space: string, q: { kind?: WikiPageKind; query?: string }): WikiAnswer {
    const on = switchOf(r, space);
    const offer = this.#p.offer(r, space);
    const unplaced = r
      .prepare(
        `SELECT s.* FROM wiki_sources s WHERE s.space = ? AND s.kind IN ('added', 'found') AND s.state IN ('present', 'fetching')
           AND NOT EXISTS (SELECT 1 FROM wiki_links k WHERE k.source_id = s.id) ORDER BY s.created_at DESC, s.id`,
      )
      .all([space])
      .map((x) => this.#sourceRow(r, sourceOf(x)));
    return {
      ...{ on: on !== null, kinds: on?.kinds ?? [], pages: this.rows(r, space, q), unplaced },
      ...(offer === null ? {} : { offer }),
      night: this.#night(r, space),
    };
  }
  #night(r: Reader, space: string): WikiNight {
    const last = r.prepare('SELECT day FROM wiki_nights ORDER BY day DESC LIMIT 1').get()?.['day'];
    const { calls, micro } = typeof last === 'string' ? nightOf(r, last) : { calls: 0, micro: 0 };
    const count = (sql: string): number =>
      Number(
        r
          .prepare(
            `SELECT count(*) AS n FROM wiki_links k JOIN wiki_pages p ON p.id = k.page_id
             JOIN wiki_sources s ON s.id = k.source_id WHERE p.space = ? AND p.state = 'live' AND ${sql}`,
          )
          .get([space])?.['n'],
      );
    const pages = waitingFor(r, space).size;
    return {
      ...(typeof last === 'string' ? { day: last } : {}),
      ...{
        calls,
        costMicro: micro,
        waiting: count("s.state = 'present' AND k.state IN ('waiting', 'claimed')"),
      },
      ...{ refused: count("s.state = 'refused'"), failed: count("k.state = 'failed'") },
      nights: Math.ceil(pages / NIGHT_CALLS),
    };
  }

  #sourceRow(r: Reader, s: Source): WikiSourceRow {
    const by = writerOf(this.#p, r, s.space, s);
    return {
      ...{ id: s.id, kind: s.kind, at: s.at, opens: opens(r, s) },
      ...(s.title === null ? {} : { title: s.title }),
      ...(by === null ? {} : { by }),
    };
  }
  /** Whose words a line is, by code alone (rule 45). */
  #said(r: Reader, sources: readonly Source[], zone: string): string | undefined {
    const others = sources.filter((s) => !s.byOwner);
    const [first] = others;
    if (first === undefined) return undefined;
    const day = dayOf(Math.max(...others.map((s) => s.at)), zone).name;
    const who = [...new Set(others.map((s) => writerOf(this.#p, r, s.space, s) ?? ''))].join(' and ');
    return others.every((s) => s.kind === 'found')
      ? `found by ${who}, ${day}`
      : `according to ${who}, ${day}`;
  }

  /** Null: there is no such page here. */
  page(r: Reader, space: string, id: string): { view: WikiPageView; labels: Labels } | null {
    const page = readPage(r, space, id);
    if (page?.state !== 'live') return null;
    const zone = this.#p.zone(r);
    const title = this.#titleOf(r, page);
    const order = (l: Line): number => SECTIONS[page.kind].indexOf(l.section);
    const lines = linesOf(r, page.id).toSorted((a, b) => order(a) - order(b) || a.n - b.n);
    const contested = new Set(lines.flatMap((l) => l.against ?? []));
    const sources = new Map(
      [...new Set(lines.flatMap((l) => l.sources))].flatMap((s) => {
        const found = readSource(r, space, s);
        return found === null ? [] : [[s, found] as const];
      }),
    );
    const known = knownOf(r, space, [title, page.title, ...page.aliases], this.#p.redactor());
    const waiting = waitingFor(r, space).get(page.id) ?? 0;
    const isHeld =
      r
        .prepare('SELECT 1 AS n FROM wiki_links WHERE page_id = ? AND blocked_rev IS NOT NULL LIMIT 1')
        .get([page.id]) !== undefined;
    const forgotten = isHeld ? forgottenOn(r, page.id) : [];
    const view: WikiPageView = {
      ...{ id: page.id, kind: page.kind, title, aliases: page.aliases, rev: page.rev },
      ...(page.writtenAt === null ? {} : { writtenAt: page.writtenAt }),
      lines: lines.map((l) => {
        const from = l.sources.flatMap((s) => sources.get(s) ?? []);
        const said = l.byOwner ? undefined : this.#said(r, from, zone);
        return {
          ...{ id: l.id, section: l.section, text: l.text, sources: l.sources, byOwner: l.byOwner },
          ...(said === undefined ? {} : { said }),
          ...(contested.has(l.id) ? { contested: true } : {}),
        };
      }),
      sources: [...sources.values()].map((s) => this.#sourceRow(r, s)),
      known: known.map((k) => k.text),
      related: this.#related(r, page),
      ...(lines.length > 0
        ? {}
        : {
            waits:
              switchOf(r, space) === null
                ? 'The wiki of this space is switched off'
                : waiting > 0
                  ? `${waiting} ${waiting === 1 ? 'source is' : 'sources are'} read in the coming nights`
                  : 'Nothing about it has come yet',
          }),
      ...(isHeld ? { held: HIDES, forgotten } : {}),
    };
    const own = unionLabels(labelsOfPage(r, page.id), wikiLabels(space));
    return { view, labels: known.reduce((l, k) => unionLabels(l, k.labels), own) };
  }
  /** The live pages that share most sources with this one (rule 21). */
  #related(r: Reader, page: Page): WikiRow[] {
    return r
      .prepare(
        `SELECT o.page_id AS id, count(*) AS n FROM wiki_links k JOIN wiki_links o ON o.source_id = k.source_id
         JOIN wiki_pages p ON p.id = o.page_id JOIN wiki_sources s ON s.id = k.source_id
         WHERE k.page_id = ?1 AND o.page_id <> ?1 AND p.state = 'live' AND s.state <> 'blocked'
         GROUP BY o.page_id ORDER BY n DESC, o.page_id LIMIT ${MOST_RELATED}`,
      )
      .all([page.id])
      .flatMap((x) => readPage(r, page.space, String(x['id'])) ?? [])
      .map((p) => this.#row(r, p));
  }

  /** A source as it reads now, asked of its service through the account that it came by and no other. */
  async source(
    space: string,
    id: string,
    signal: AbortSignal,
  ): Promise<{ view: WikiSourceView; labels: Labels } | null> {
    const { store } = this.#p;
    const start = store().readTx((r) => {
      const s = readSource(r, space, id);
      if (s === null) return null;
      const account = s.account === null ? null : findRow(r, s.account);
      const by = writerOf(this.#p, r, space, s);
      return {
        ...{
          s,
          by,
          account,
          isOpen: opens(r, s),
          signIn: account === null ? undefined : signInOf(r, account),
        },
        digest: digester(r),
        pages: r
          .prepare('SELECT page_id AS id FROM wiki_links WHERE source_id = ? ORDER BY page_id')
          .all([id])
          .flatMap((x) => readPage(r, space, String(x['id'])) ?? [])
          .filter((p) => p.state === 'live')
          .map((p) => this.#row(r, p)),
      };
    });
    if (start === null) return null;
    const { s, by, account, digest } = start;
    const view = {
      ...{ id: s.id, kind: s.kind, at: s.at, pages: start.pages, changed: false },
      ...(by === null ? {} : { by }),
      ...(s.title === null ? {} : { title: s.title }),
    };
    const labels = unionLabels(s.labels, wikiLabels(space));
    const gone = { view: { ...view, state: 'gone' as const }, labels };
    if (s.state === 'fetching') return { view: { ...view, state: 'fetching' }, labels };
    if (!start.isOpen) return gone;
    let read: { text: string; title?: string } | null;
    if (account === null) {
      const text = this.#p.stored(s);
      read = text === null ? null : { text };
    } else {
      const feed = this.#p.feeds().find((f) => f.kind === s.kind);
      if (feed === undefined) return gone;
      const { signIn } = start;
      const got = await feed.read(account, s, { signal, ...(signIn === undefined ? {} : { signIn }) });
      if (got === 'gone')
        store().tx((t) => {
          t.prepare("UPDATE wiki_sources SET state = 'gone' WHERE id = ? AND state = 'present'").run([s.id]);
        });
      read = typeof got === 'string' ? null : got;
    }
    if (read === null) return gone;
    const urls = s.ref?.urls ?? [];
    return {
      view: {
        ...{ ...view, state: 'present', text: read.text },
        ...(read.title === undefined ? {} : { title: read.title }),
        ...(account === null ? {} : { from: account.label }),
        ...(urls[0] === undefined ? {} : { from: urls[0] }),
        changed: s.textDigest !== null && digest(read.text) !== s.textDigest,
      },
      labels,
    };
  }

  /** Asked anew each time and kept nowhere. A calendar that does not answer leaves the line out. */
  nextOf(space: string, page: Page): Promise<string | null> {
    return this.#p.next(space, page);
  }

  // -- For the tool, in words

  index(space: string, q: { kind?: WikiPageKind; query?: string }): Told {
    return this.#p.store().readTx((r) => {
      const all = this.rows(r, space, q);
      const zone = this.#p.zone(r);
      const lines = all.slice(0, MOST_ROWS).map((x) => {
        const written =
          x.writtenAt === undefined ? 'nothing yet' : `written ${dayOf(x.writtenAt, zone).name}`;
        return `${x.id} | ${x.kind} | ${x.title} | ${x.lines} lines | ${written}`;
      });
      const more = all.length > MOST_ROWS ? [`${all.length - MOST_ROWS} more. Ask with a name.`] : [];
      const none = switchOf(r, space) === null ? 'This space has no wiki.' : 'There is no such page.';
      return {
        text: [...(lines.length === 0 ? [none] : lines), ...more].join('\n'),
        labels: wikiLabels(space),
      };
    });
  }
  async pageText(space: string, id: string): Promise<Told> {
    const { found, page } = this.#p
      .store()
      .readTx((r) => ({ found: this.page(r, space, id), page: readPage(r, space, id) }));
    if (found === null || page === null)
      throw new XinuError('not_found', 'there is no such page in this space');
    const { view, labels } = found;
    const next = await this.#p.next(space, page);
    const sections = SECTIONS[view.kind].flatMap((section) => {
      const lines = view.lines.filter((l) => l.section === section);
      if (lines.length === 0) return [];
      const marks = (l: (typeof lines)[number]): string[] => [
        ...(l.byOwner ? ['corrected by the owner'] : []),
        ...(l.said === undefined ? [] : [l.said]),
        ...(l.contested === true ? ['a later source says otherwise'] : []),
        l.sources.join(', '),
      ];
      const older = section === HISTORY ? Math.max(0, lines.length - MOST_HISTORY) : 0;
      return [
        `${section}:`,
        ...(older === 0 ? [] : [`- ${older} older lines stand on the page in the app`]),
        ...lines.slice(older).map((l) => `- ${l.text} (${marks(l).join('; ')})`),
      ];
    });
    const names = view.aliases.length === 0 ? '' : `, also ${view.aliases.join(', ')}`;
    const text = [
      `${view.title} (${view.kind}${names})`,
      ...(view.known.length === 0 ? [] : [WINS, ...view.known.map((k) => `- ${k}`)]),
      ...(next === null ? [] : [`Next: ${next}`]),
      ...(view.waits === undefined ? sections : [view.waits]),
      ...(view.held === undefined ? [] : ['Some lines are hidden, as the owner had something forgotten.']),
      ...(view.related.length === 0
        ? []
        : [`Related: ${view.related.map((x) => `${x.title} (${x.id})`).join(', ')}`]),
    ].join('\n');
    return { text: `${text.slice(0, MOST_CHARS)}\n${TAKE_FROM_SOURCE}`, labels };
  }
  async sourceText(space: string, id: string, offset: number, signal: AbortSignal): Promise<Told> {
    const found = await this.source(space, id, signal);
    if (found === null) throw new XinuError('not_found', 'there is no such source in this space');
    const { view, labels } = found;
    if (view.state !== 'present')
      return { text: 'This source is gone. What the page says rests on it alone.', labels };
    const whole = view.text ?? '';
    const part = whole.slice(offset, offset + MOST_CHARS);
    const end = offset + part.length;
    const text = [
      [view.kind, view.title, view.by === undefined ? 'by the owner' : `by ${view.by}`]
        .filter(Boolean)
        .join(' | '),
      ...(view.changed ? ['It has been changed since the page was written.'] : []),
      part,
      ...(end < whole.length ? [`There is more: ask with offset ${end}.`] : []),
    ].join('\n');
    return { text, labels };
  }
}

/** The forgotten sources that hide lines of a page. One that is in several forgets is there once for each. */
const forgottenOn = (r: Reader, page: string): WikiForgotten[] =>
  r
    .prepare(
      `SELECT DISTINCT t.id AS tombstone, s.id, s.kind, s.at FROM wiki_links k JOIN wiki_sources s ON s.id = k.source_id
       JOIN tombstones t ON t.mode = 'suppress' AND EXISTS (
         SELECT 1 FROM json_each(t.match, '$.refs') m JOIN json_each(s.blocked_by) b ON b.value = m.value)
       WHERE k.page_id = ? AND k.blocked_rev IS NOT NULL ORDER BY s.at DESC, s.id, t.id`,
    )
    .all([page])
    .map((x) => ({
      ...{ tombstoneId: String(x['tombstone']), sourceId: String(x['id']) },
      ...{ kind: String(x['kind']) as WikiKind, at: Number(x['at']) },
    }));

export const wikiLabels = (space: string): Labels => ({
  ...{ spaces: [space], private: true, untrusted: true, privateSources: ['wiki'] },
});
