import type { WikiPageKind } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import { configOf } from '../connectors/mail/index.ts';
import { accountsOf } from '../connectors/shared/account-work.ts';
import { domainOf } from '../connectors/shared/handles.ts';
import type { IdPrefix } from '../ids.ts';
import type { People } from '../memory/people.ts';
import type { Redactor } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import { isShared, registrable } from '../trackers/domains.ts';
import { WHY_UNFIT, misshapen } from './checks.ts';
import { isOfJoin } from './joined.ts';
import { nameForm, pageOf, raise, readPage, titleKey } from './rows.ts';
import { MOST_ALIASES, MOST_TITLE, type Page, type Reader } from './types.ts';

export interface StartParts {
  people: () => Pick<People, 'all' | 'get'>;
  redactor: () => Pick<Redactor, 'redact'>;
  newId: (p: Extract<IdPrefix, 'wkp'>) => string;
  now: () => number;
  /** The next scan looks once more at the last weeks, for a page that was not there when it read them. */
  lookBack: (t: Tx, space: string) => void;
}
export interface Started {
  pageId: string;
  kind: WikiPageKind;
}

/** `undo`: takes the forget of that page back. */
const inUse = (r: Reader, page: Page): XinuError => {
  const by = r.prepare('SELECT closed_by AS id FROM wiki_pages WHERE id = ?').get([page.id])?.['id'];
  return new XinuError(
    'conflict',
    page.state === 'closed'
      ? 'this page was forgotten. Take that back, or remove it for good and start again'
      : 'there is a page of this name',
    {
      pageId: page.id,
      ...(page.state === 'closed' && typeof by === 'string' && !isOfJoin(by) ? { undo: by } : {}),
    },
  );
};
/** The page that has this name or domain already, also one that was forgotten. */
export function pageNamed(r: Reader, space: string, name: string, but = ''): Page | null {
  const form = nameForm(name);
  return (
    r
      .prepare(
        "SELECT * FROM wiki_pages WHERE space = ? AND state <> 'candidate' AND anchor IS NULL AND title <> ''",
      )
      .all([space])
      .map(pageOf)
      .find((p) => p.id !== but && [p.title, ...p.aliases].some((x) => nameForm(x) === form)) ?? null
  );
}

/** The registered names under which the owner has written to people, without those where anybody gets an address. */
function domainsWritten(r: Reader, space: string): Set<string> {
  const handles = r
    .prepare(
      `SELECT DISTINCT c.handle FROM contacts_sent c JOIN accounts a ON a.id = c.account_id
       WHERE a.space = ?1 AND instr(c.handle, '@') > 0`,
    )
    .all([space])
    .map((x) => String(x['handle']));
  return new Set(
    handles.flatMap((h) => {
      const own = registrable(domainOf(h));
      return own === null || isShared(own) || isOwn(r, space, own) ? [] : [own];
    }),
  );
}
/** Whether an address of the owner is under this name. */
export const isOwn = (r: Reader, space: string, domain: string): boolean =>
  accountsOf(r, 'mail', space).some((a) => {
    const { address, ownAddresses = [] } = configOf(a);
    return [...(address === undefined ? [] : [address]), ...ownAddresses].some(
      (x) => registrable(domainOf(x)) === domain,
    );
  });
export const labelOf = (domain: string): string => {
  const [first = domain] = domain.split('.');
  return first.slice(0, 1).toUpperCase() + first.slice(1);
};

/** What a name is of, which code decides (rule 37). */
function kindOf(
  p: StartParts,
  t: Tx,
  space: string,
  name: string,
): { kind: WikiPageKind; anchor?: string; title: string; aliases: string[] } {
  const form = nameForm(name);
  const [person, ...more] = p
    .people()
    .all(t, { space })
    .filter((x) => nameForm(x.name) === form);
  if (person !== undefined && more.length === 0)
    return { kind: 'person', anchor: person.entityId, title: person.name, aliases: [] };
  const domain = [...domainsWritten(t, space)].filter((d) => d === form || nameForm(labelOf(d)) === form);
  const [one, ...others] = domain;
  if (one !== undefined && others.length === 0)
    return { kind: 'company', title: form === one ? labelOf(one) : name, aliases: [one] };
  return { kind: 'project', title: name, aliases: [] };
}

/** A name that the owner gives. */
function fitting(p: StartParts, text: string): string {
  const name = text.replace(/\s+/g, ' ').trim();
  const why = misshapen(p.redactor(), name, MOST_TITLE);
  if (why !== null) throw new XinuError('invalid_argument', WHY_UNFIT[why], { field: 'name' });
  return name;
}

/** "Start a page", by its name alone. */
export function startPage(p: StartParts, t: Tx, space: string, given: string): Started {
  const name = fitting(p, given);
  if (accountsOf(t, 'mail', space).some((a) => nameForm(configOf(a).name ?? '') === nameForm(name)))
    throw new XinuError('invalid_argument', 'there is no page about you: that stands in your profile', {
      field: 'name',
    });
  const made = kindOf(p, t, space, name);
  if (made.anchor !== undefined) return startPerson(p, t, space, made.anchor, made.title);
  for (const x of [made.title, ...made.aliases]) {
    const there = pageNamed(t, space, x);
    if (there !== null) throw inUse(t, there);
  }
  const pageId = insertPage(p, t, space, { ...made, state: 'live' });
  p.lookBack(t, space);
  return { pageId, kind: made.kind };
}

function startPerson(p: StartParts, t: Tx, space: string, anchor: string, title: string): Started {
  const row = t.prepare('SELECT * FROM wiki_pages WHERE space = ? AND anchor = ?').get([space, anchor]);
  if (row === undefined) {
    const pageId = insertPage(p, t, space, { kind: 'person', anchor, title, aliases: [], state: 'live' });
    p.lookBack(t, space);
    return { pageId, kind: 'person' };
  }
  const page = pageOf(row);
  // One that was purged has no title any more, and begins again as an empty one.
  if (page.state !== 'candidate' && page.title !== '') throw inUse(t, page);
  t.prepare(
    "UPDATE wiki_pages SET state = 'live', closed_by = NULL, title = ?, rev = rev + 1 WHERE id = ?",
  ).run([title, page.id]);
  p.lookBack(t, space);
  return { pageId: page.id, kind: 'person' };
}

/** A row for a page. One without an anchor that was purged under the same title is taken up again. */
export function insertPage(
  p: Pick<StartParts, 'newId' | 'now'>,
  t: Tx,
  space: string,
  o: Pick<Page, 'kind' | 'title' | 'aliases' | 'state'> & { anchor?: string },
): string {
  const key = titleKey(t, o.title);
  const again =
    o.anchor === undefined
      ? t
          .prepare('SELECT id FROM wiki_pages WHERE space = ? AND title_key = ? AND anchor IS NULL')
          .get([space, key])?.['id']
      : undefined;
  if (typeof again === 'string') {
    t.prepare(
      `UPDATE wiki_pages SET kind = ?, title = ?, aliases = ?, state = ?, closed_by = NULL, rev = rev + 1 WHERE id = ?`,
    ).run([o.kind, o.title, JSON.stringify(o.aliases), o.state, again]);
    return again;
  }
  const id = p.newId('wkp');
  const labels = { ...NONE, spaces: [space], private: true, untrusted: true, privateSources: ['wiki'] };
  t.prepare(
    `INSERT INTO wiki_pages (id, space, kind, anchor, title_key, title, aliases, rev, state, labels, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
  ).run([
    ...[id, space, o.kind, o.anchor ?? null, key, o.title, JSON.stringify(o.aliases), o.state],
    ...[JSON.stringify(labels), p.now()],
  ]);
  return id;
}

export interface PageChange {
  kind?: WikiPageKind;
  title?: string;
  alias?: string;
  domain?: string;
}
/** One thing about a page that is there: its kind while it is empty, its title, one more name, or one more domain. */
export function changePage(p: StartParts, t: Tx, space: string, pageId: string, c: PageChange): Started {
  const page = readPage(t, space, pageId);
  if (page?.state !== 'live') throw new XinuError('not_found', 'there is no such page');
  const isFree = (name: string): void => {
    const there = pageNamed(t, space, name, page.id);
    if (there !== null) throw inUse(t, there);
  };
  const aliases = (all: readonly string[]): void => {
    if (all.length > MOST_ALIASES)
      throw new XinuError('invalid_argument', `a page has at most ${MOST_ALIASES} more names`);
    t.prepare('UPDATE wiki_pages SET aliases = ? WHERE id = ?').run([JSON.stringify(all), page.id]);
    p.lookBack(t, space);
  };
  if (c.kind !== undefined && c.kind !== page.kind) {
    if (page.kind === 'person' || c.kind === 'person')
      throw new XinuError('unsupported', 'a page of a person begins by their name');
    if (t.prepare('SELECT 1 AS n FROM wiki_lines WHERE page_id = ? LIMIT 1').get([page.id]) !== undefined)
      throw new XinuError('conflict', 'something stands on this page already, so its kind stays');
    // A name is no domain, and what a company is linked by are domains.
    t.prepare("UPDATE wiki_pages SET kind = ?, aliases = '[]' WHERE id = ?").run([c.kind, page.id]);
  }
  if (c.title !== undefined) {
    if (page.kind === 'person') throw new XinuError('unsupported', 'a person is renamed in your contacts');
    const title = fitting(p, c.title);
    isFree(title);
    const key = titleKey(t, title);
    const taken = t
      .prepare(
        'SELECT 1 AS n FROM wiki_pages WHERE space = ? AND title_key = ? AND anchor IS NULL AND id <> ?',
      )
      .get([space, key, page.id]);
    if (taken !== undefined) throw new XinuError('conflict', 'a page of this name was removed for good');
    t.prepare('UPDATE wiki_pages SET title = ?, title_key = ? WHERE id = ?').run([title, key, page.id]);
  }
  if (c.alias !== undefined) {
    if (page.kind !== 'project') throw new XinuError('unsupported', 'only a project goes by more names');
    const alias = fitting(p, c.alias);
    isFree(alias);
    if (![page.title, ...page.aliases].some((x) => nameForm(x) === nameForm(alias)))
      aliases([...page.aliases, alias]);
  }
  if (c.domain !== undefined) {
    if (page.kind !== 'company') throw new XinuError('unsupported', 'only a company has a domain');
    const domain = registrable(c.domain.trim().toLowerCase());
    if (domain === null || isShared(domain) || isOwn(t, space, domain))
      throw new XinuError(
        'invalid_argument',
        'a company goes by a mail domain of its own, such as firm.example',
        { field: 'domain' },
      );
    isFree(domain);
    if (!page.aliases.includes(domain)) aliases([...page.aliases, domain]);
  }
  raise(t, page.id);
  return { pageId: page.id, kind: c.kind ?? page.kind };
}
