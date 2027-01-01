import type { JsonObject, MessageBlock } from '@xinu/proto';
import { SPACE_NAMES } from '../bots/names.ts';
import { readRun } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { IN_HAND } from '../gateway/owner-act.ts';
import { openTo, workOf } from '../memory/pass/own-messages.ts';
import { HIDDEN } from '../memory/tombstones.ts';
import { isFromOwner } from '../policy/steps.ts';
import { saidIn } from '../runtime/history.ts';
import { messageParts } from '../runtime/input.ts';
import type { Tx } from '../store/index.ts';
import { isGivenByOwner, plainAddress } from '../web/address-record.ts';
import type { Adding, Where } from './add.ts';
import { switchOf } from './guard.ts';
import { type OwnParts, addWords, labelsOf, reads } from './own.ts';
import { nameForm, pagesIn, readPage } from './rows.ts';
import { type StartParts, changePage, startPage } from './start.ts';
import type { Page, Reader } from './types.ts';

/** What a bot does with the wiki when the owner has told it to. What it is given to add is never its own text. */
export type WikiOrder =
  | { do: 'start'; name: string }
  | { do: 'name'; page: string; name: string }
  | {
      do: 'add';
      what: 'file' | 'address' | 'answer' | 'words';
      file?: string;
      address?: string;
      pages: string[];
    };
export interface OrderedParts {
  own: OwnParts;
  start: StartParts;
  adding: Adding;
}
/** Where the bot works. */
export interface At {
  runId: string;
  threadId: string;
  space: string;
}
interface OwnMessage {
  id: string;
  n: number;
  at: number;
  blocks: MessageBlock[];
}
const MOST_MESSAGES = 200;
const refuse = (code: 'policy_blocked' | 'not_found' | 'invalid_argument', what: string): never => {
  throw new XinuError(code, what);
};

/** Done by code in one transaction. The answer says what is there now, so that the bot tells no more than that. */
export function ordered(p: OrderedParts, t: Tx, at: At, order: WikiOrder): JsonObject {
  const { space, threadId } = at;
  const name = SPACE_NAMES[space] ?? space;
  if (switchOf(t, space) === null)
    refuse(
      'policy_blocked',
      `the wiki of ${name} is switched off, so nothing was done. The owner switches it on in the app, on the page Wiki`,
    );
  // One place says whether the owner began this. What a mail, a page or a file asks for begins nothing (R-700).
  if (!isFromOwner(t, readRun(t, at.runId)))
    refuse('policy_blocked', 'only work that the owner began with their own words changes the wiki');
  if (t.prepare('SELECT private_to AS p FROM threads WHERE id = ?').get([threadId])?.['p'] !== null)
    refuse(
      'policy_blocked',
      'nothing of a private talk goes into the wiki. In another talk, or on the page Wiki in the app, it does',
    );
  if (order.do === 'start') {
    const { pageId, kind } = startPage(p.start, t, space, order.name);
    return { page: pageId, title: readPage(t, space, pageId)?.title ?? order.name, kind };
  }
  if (order.do === 'name') {
    const page = pageCalled(p, t, space, order.page);
    changePage(
      p.start,
      t,
      space,
      page.id,
      page.kind === 'company' ? { domain: order.name } : { alias: order.name },
    );
    return { page: page.id, names: [page.title, ...(readPage(t, space, page.id)?.aliases ?? [])] };
  }
  const pages = order.pages.map((x) => pageCalled(p, t, space, x).id);
  const added = add(p, t, at, order, pages);
  return {
    ...{ added, pages },
    note:
      order.what === 'address'
        ? 'The page is being read. A notice here says when it is in.'
        : pages.length === 0
          ? 'It is on no page yet. Name one, or the owner chooses one under Wiki.'
          : 'It is worked into the page in the next night.',
  };
}

function add(
  p: OrderedParts,
  t: Tx,
  { space, threadId, runId }: At,
  order: Extract<WikiOrder, { do: 'add' }>,
  pages: string[],
): JsonObject[] {
  const said = ownMessages(t, threadId, runId);
  const newest = said[0] ?? refuse('not_found', 'the owner has written nothing here');
  const where: Where = { pages, message: newest.id };
  if (order.what === 'address') {
    const url = plainAddress(order.address ?? '')?.href;
    if (url === undefined || !isGivenByOwner(t, threadId, url))
      return refuse('policy_blocked', 'the owner has not written this address here');
    return [{ source: p.adding.address(t, space, url, where).sourceId, address: url }];
  }
  if (order.what === 'words') {
    if (!reads(t, space, 'said'))
      return refuse('policy_blocked', 'the wiki of this space is not kept from what the owner says');
    const text = saidIn(messageParts(newest.blocks))
      .flatMap((x) => (x.by === 'owner' ? [x.text] : []))
      .join('\n');
    const told = { title: null, text, labels: labelsOf(space), message: newest.id, at: newest.at };
    const source = addWords(p.own, t, space, told, pages);
    return source === null
      ? refuse('invalid_argument', 'the message of the owner has no text of theirs')
      : [{ source, words: 'the last message of the owner' }];
  }
  if (order.what === 'answer') {
    const answer = t
      .prepare(
        `SELECT id FROM messages WHERE thread_id = ? AND role = 'bot' AND n < ? AND id NOT IN (${HIDDEN})
         ORDER BY n DESC LIMIT 1`,
      )
      .get([threadId, newest.n])?.['id'];
    return typeof answer === 'string'
      ? [{ source: p.adding.message(t, space, answer, where).sourceId, answer: 'your last one' }]
      : refuse('not_found', 'there is no earlier answer of yours here');
  }
  // One that is named may lie further back. Without a name it is all that came last.
  const files = said.map((m) => ({
    id: m.id,
    files: m.blocks.flatMap((b) =>
      b.type === 'attachment' && (order.file === undefined || b.name === order.file) ? [b] : [],
    ),
  }));
  const from = files.find((m) => m.files.length > 0);
  if (from === undefined) return refuse('not_found', 'the owner has put no such file into this talk');
  return from.files.map((f) => {
    const file = { sha256: f.blob, name: f.name };
    return { source: p.adding.file(t, space, file, { pages, message: from.id }).sourceId, file: f.name };
  });
}

/**
 * What the owner wrote in this talk on a device that is theirs, the newest first. What was for one model alone that never
 * answered is not this run's to put anywhere (R-736).
 */
function ownMessages(r: Reader, threadId: string, runId: string): OwnMessage[] {
  const found = r
    .prepare(
      `SELECT id, n, created_at, blocks FROM messages WHERE thread_id = ? AND role = 'owner' AND source = 'owner'
         AND device_id IN (SELECT id FROM devices WHERE ${IN_HAND}) AND id NOT IN (${HIDDEN})
       ORDER BY n DESC LIMIT ${MOST_MESSAGES}`,
    )
    .all([threadId])
    .map((m) => ({
      ...{ id: String(m['id']), n: Number(m['n']), at: Number(m['created_at']) },
      blocks: JSON.parse(String(m['blocks'])) as MessageBlock[],
    }));
  const open = openTo(
    r,
    workOf(r, runId),
    found.map((m) => m.id),
  );
  return found.filter((m) => open.has(m.id));
}

/** By its id, or by a name of it that no other page has. */
function pageCalled({ own }: Pick<OrderedParts, 'own'>, r: Reader, space: string, given: string): Page {
  const byId = readPage(r, space, given);
  if (byId?.state === 'live') return byId;
  const form = nameForm(given);
  const all = pagesIn(r, space).filter((page) => {
    const person = page.anchor === null ? null : own.people().get(r, { space }, page.anchor);
    return [person?.name ?? page.title, ...page.aliases].some((x) => nameForm(x) === form);
  });
  const [one] = all;
  if (one !== undefined && all.length === 1) return one;
  return refuse(
    'not_found',
    one === undefined
      ? `there is no page called ${given}. \`index\` lists them, and \`start\` begins one`
      : `several pages are called ${given}. Name one by its id: ${all.map((x) => x.id).join(', ')}`,
  );
}
