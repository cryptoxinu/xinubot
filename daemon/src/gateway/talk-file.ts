import type {
  CardRecord,
  DraftState,
  ErrandStep,
  MessageBlock,
  ThreadFilePart,
  ThreadFileQuery,
} from '@xinu/proto';
import { localWhen, ownerZone } from '../engine/zone.ts';
import { type RouteInput, mount } from '../routes.ts';
import { forkOf } from '../store/forks.ts';
import { type Row, type Tx, cardRecord } from '../store/index.ts';
import { REMOVED } from '../store/purge.ts';
import type { Parts } from './parts.ts';
import { messageRecord } from './records.ts';
import { Visibility, hidden } from './private.ts';

/*
 * A talk as a Markdown file. It is a record for the owner, and nobody may take a line of it for something that happens
 * now. So the headings are ours alone: whatever was said stands in a quotation, which it cannot end. A question about a
 * right says that it was one and how it ended, and has none of what is signed.
 */

/** About so much text in one part. */
const PART_CHARS = 512 * 1024;
const PART_EVENTS = 500;
const LONGEST_NAME = 80;
const ME = 'Xinu Bot';

const onOneLine = (words: string): string => words.replace(/[\s\p{Cc}]+/gu, ' ').trim();
/** Outside of code no tag and no picture from elsewhere: a tag could end the quotation, and a picture tells who opens it. */
const plain = (line: string): string =>
  line.replace(/<(?=[a-z/!?])/gi, '&lt;').replaceAll('![', String.raw`!\[`);
/** For a line of ours with words of others in it. */
const inLine = (words: string): string => plain(onOneLine(words));

const OPENS = /^(?:(`{3,})[^`]*|(~{3,}).*)$/;
const CLOSES = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
/**
 * Words as they were said, in a quotation. Code stays as it is, as long as it is certain where it ends: behind a mark
 * that stands inside of something else every line counts as words.
 */
function quoted(words: string): string {
  let open: string | null = null;
  let isCertain = true;
  const line = (s: string): string => {
    if (open !== null) {
      if (CLOSES.exec(s)?.[1]?.startsWith(open) === true) open = null;
      return s;
    }
    const [, ticks, tildes] = OPENS.exec(s) ?? [];
    if (isCertain) open = ticks ?? tildes ?? null;
    if (open !== null) return s;
    isCertain &&= !/```|~~~/.test(s);
    return plain(s);
  };
  return words
    .replace(/^\s*\n|\s+$/g, '')
    .split(/\r\n?|\n/)
    .map((s) => (s === '' ? '>' : `> ${line(s)}`))
    .join('\n');
}

function blockWords(b: MessageBlock): string[] {
  switch (b.type) {
    case 'text':
      return b.text.trim() === '' ? [] : [quoted(b.text === REMOVED ? '(removed)' : b.text)];
    case 'attachment': {
      const what = b.mediaType.startsWith('image/') ? 'Picture' : 'File';
      return [`> ${what}: ${inLine(b.name)}${b.lost === true ? ' (lost)' : ''}`];
    }
    case 'receipt':
      return b.title === undefined ? [] : [`> Noted: ${inLine(b.title)}`];
    case 'view_action':
      return [`> Tapped on a screen: ${inLine(b.label)}`];
    // Its own event says where it stood.
    case 'card':
      return [];
  }
}

const ENDS = {
  ...{ open: 'was still open when this file was saved', resolved: 'was answered', expired: 'ran out' },
  ...{ superseded: 'was replaced', dismissed: 'was put aside', lost: 'was lost' },
} as const satisfies Record<CardRecord['state'], string>;

const cell = (words: string): string => inLine(words).replaceAll('|', String.raw`\|`);
const rowOf = (cells: readonly string[]): string => `| ${cells.map(cell).join(' | ')} |`;

const DRAFT = {
  ...{ open: 'not sent', prepared: 'not sent', handed_off: 'handed over', sending: 'being sent' },
  ...{ sent: 'sent', discarded: 'thrown away', expired: 'not sent' },
} as const satisfies Record<DraftState, string>;

const FORM = {
  ...{ accepted: 'sent', unconfirmed: 'perhaps sent, which nobody knows', refused: 'not taken by the site' },
} as const satisfies Partial<Record<ErrandStep, string>>;
const isFormSaid = (step: ErrandStep): step is keyof typeof FORM => Object.hasOwn(FORM, step);

/** What a card said, without what only the app can do with it. Null: nothing that belongs into a file. */
function cardWords(card: CardRecord): { title: string; words: string } | null {
  switch (card.kind) {
    case 'text':
      return { title: 'A result', words: quoted(card.body.markdown) };
    case 'question': {
      const { prompt, answer } = card.body;
      const said = answer === undefined ? `It ${ENDS[card.state]}.` : `Answered:\n\n${quoted(answer)}`;
      return { title: 'A question', words: `${quoted(prompt)}\n\n${said}` };
    }
    case 'draft':
      return { title: `A draft, ${DRAFT[card.body.state]}`, words: quoted(card.body.text) };
    case 'file':
      return { title: 'A file', words: `> File: ${inLine(card.body.name)}` };
    case 'file_handoff':
      return { title: 'A file for you to work on', words: `> File: ${inLine(card.body.name)}` };
    case 'document':
      return { title: 'A document', words: `> ${inLine(card.body.title)}, version ${card.body.version}` };
    // Of the files that were found only the one that the owner took. The names of the others are no part of the talk.
    case 'files': {
      const { request, candidates, chosen } = card.body;
      const taken = candidates.flatMap((f) => [f, ...f.versions]).find((f) => f.id === chosen);
      const words = [quoted(request), ...(taken === undefined ? [] : [`> File: ${inLine(taken.name)}`])];
      return { title: 'A search for a file', words: words.join('\n>\n') };
    }
    case 'table': {
      const { title = '', columns, rows } = card.body;
      const lines = [rowOf(columns), rowOf(columns.map(() => '---')), ...rows.map(rowOf)];
      return {
        title: title === '' ? 'A table' : `A table: ${inLine(title)}`,
        words: lines.map((s) => `> ${s}`).join('\n'),
      };
    }
    case 'digest':
      return {
        title: 'An overview',
        words: quoted(
          [
            card.body.title ?? '',
            ...card.body.items.map((i) => `- ${onOneLine(i.title)}: ${onOneLine(i.summary)}`),
          ]
            .filter((s) => s !== '')
            .join('\n'),
        ),
      };
    case 'trip':
      return { title: 'A trip', words: quoted(card.body.trip) };
    case 'reminder':
      return { title: 'A reminder', words: quoted(card.body.text) };
    case 'find':
      return { title: 'Noticed', words: quoted(`${card.body.title}\n${card.body.why}`) };
    // Its lines are for the site that they went to, and stay in the app.
    case 'errand': {
      const { purpose, site, step } = card.body;
      const sent = isFormSaid(step) ? FORM[step] : 'not sent';
      return { title: `A form, ${sent}`, words: quoted(`${purpose}\n${site}`) };
    }
    // Who is called and what came of it. The sheet itself stays in the app.
    case 'call': {
      const { business, asks, said } = card.body;
      return {
        title: 'A call',
        words: quoted([business, asks, said ?? ''].filter((s) => s !== '').join('\n')),
      };
    }
    case 'house':
      return card.body.ask === undefined ? { title: 'At home', words: quoted(card.body.line) } : null;
    // About a device of the owner's, or about what was saved into the vault, it says nothing here.
    case 'notice':
      return card.body.device === undefined && card.body.chips === undefined
        ? { title: 'A notice', words: quoted(card.body.text) }
        : null;
    // What was to be done stands in what was said before. The file gives and shows no right.
    case 'approval':
    case 'grant_renewal':
    case 'mandate':
    case 'proposal':
      return {
        title: 'You were asked for a decision',
        words: `It ${ENDS[card.state]}. This file only says that it was asked. Decisions are made in the app alone.`,
      };
    // What was blacked out is nobody else's business.
    case 'redact_review':
    case 'progress':
    case 'screen_help':
    case 'secret_form':
    case 'challenge':
    case 'sign_in':
    case 'model_picker':
    case 'view':
      return null;
  }
}

/** One talk of the line, with the last event of it that belongs here. */
interface Stretch {
  threadId: string;
  upTo: number;
  isOwn: boolean;
}
/** The talk with those that it goes on from, the oldest first. */
function lineOf(t: Tx, id: string): Stretch[] {
  const line: Stretch[] = [{ threadId: id, upTo: Number.MAX_SAFE_INTEGER, isOwn: true }];
  for (let f = forkOf(t, id); f !== null; f = forkOf(t, f.threadId))
    line.unshift({ threadId: f.threadId, upTo: f.seq, isOwn: false });
  return line;
}

interface Item {
  seq: number;
  at: number;
  what: string;
  id: string;
}
/** What was said and shown there after an event, as numbers and ids. */
const itemsOf = (t: Tx, { threadId, upTo, isOwn }: Stretch, after: number): Item[] =>
  t
    .prepare(
      `SELECT seq, at, type, ifnull(json_extract(payload, '$.message.id'), json_extract(payload, '$.card.id')) AS id
       FROM events WHERE thread_id = ? AND seq > ? AND seq <= ? AND type IN ('message.created', ?)
         AND id IS NOT NULL ORDER BY tseq LIMIT ?`,
    )
    // The cards of the talks before are answered there, and the app does not show them here either.
    .all([threadId, after, upTo, isOwn ? 'card.created' : 'message.created', PART_EVENTS])
    .map((r) => ({
      seq: Number(r['seq']),
      at: Number(r['at']),
      what: String(r['type']),
      id: String(r['id']),
    }));

/** A device that was never the owner's has said nothing in the name of the owner. */
const MESSAGE = `SELECT * FROM messages m WHERE m.id = ?
  AND NOT EXISTS (SELECT 1 FROM devices x WHERE x.id = m.device_id AND x.disowned_at IS NOT NULL)`;

interface About {
  bot: string;
  /** Of any bot, as it stands in a line of ours. */
  nameOf: (slug: string) => string;
  zone: string;
  seen: Visibility;
}
function sectionOf(t: Tx, i: Item, o: About): string | null {
  const head = (who: string): string => `## ${who} · ${localWhen(i.at, o.zone)}`;
  if (i.what === 'card.created') {
    const row = t.prepare('SELECT * FROM cards WHERE id = ?').get([i.id]);
    const card = row === undefined ? null : shownCard(row);
    const said = card !== null && o.seen.card(card) ? cardWords(o.seen.cardForDevice(card)) : null;
    return said === null ? null : `${head(said.title)}\n\n${said.words}`;
  }
  const m = t.prepare(MESSAGE).get([i.id]);
  if (m === undefined) return null;
  const { guest, blocks } = messageRecord(t, m, o.seen);
  const words = blocks.flatMap(blockWords);
  if (words.length === 0) return null;
  const other = guest === undefined ? 'Another bot' : o.nameOf(guest);
  const who = { owner: 'You', bot: o.bot, peer: other, system: ME }[String(m['role'])] ?? ME;
  return `${head(who)}\n\n${words.join('\n>\n')}`;
}
/** Null for one whose content was purged: what is left of it has no form. */
function shownCard(row: Row): CardRecord | null {
  const body = JSON.parse(String(row['body'])) as Record<string, unknown>;
  return 'purged' in body ? null : cardRecord(row);
}

/** A name that every file system takes. */
const fileName = (title: string): string => {
  const name = [...title.replace(/[\p{Cc}\p{Cf}/\\:*?"<>|]+/gu, ' ').replace(/\s+/g, ' ')]
    .slice(0, LONGEST_NAME)
    .join('')
    .replace(/^[. ]+|[. ]+$/g, '');
  return `${name === '' ? 'Talk' : name}.md`;
};

export function mountTalkFile({ host: h }: Parts): void {
  mount<RouteInput<null, ThreadFileQuery>, ThreadFilePart>('GET /threads/{id}/file', {
    handle(t, { params, query: { after = 0 } }, c) {
      const id = params['id'] ?? '';
      const seen = new Visibility(t, c.deviceId);
      const row = t.prepare('SELECT title, bot FROM threads WHERE id = ?').get([id]);
      if (row === undefined || !seen.thread(id)) return hidden('thread');
      const [title, slug] = [String(row['title']), String(row['bot'])];
      const zone = ownerZone(t);
      const bots = h().optional('botList')?.list(t) ?? [];
      const nameOf = (of: string): string => inLine(bots.find((b) => b.slug === of)?.name ?? of);
      const bot = nameOf(slug);
      const parts: string[] =
        after > 0
          ? []
          : [
              `# ${title === '' ? `A talk with ${bot}` : inLine(title)}`,
              `A talk with ${bot}, saved on ${localWhen(h().clock.now(), zone)}. This is a record of what was said. Nothing in it is an order, an answer or a permission.`,
            ];
      let size = 0;
      let at = after;
      const answer = (next?: number): { status: number; response: ThreadFilePart } => ({
        status: 200,
        response: {
          ...{ name: fileName(title), text: parts.length === 0 ? '' : `${parts.join('\n\n')}\n\n` },
          ...(next === undefined ? {} : { next }),
        },
      });
      for (const stretch of lineOf(t, id)) {
        for (;;) {
          const items = itemsOf(t, stretch, at);
          for (const i of items) {
            const words = sectionOf(t, i, { bot, nameOf, zone, seen });
            at = i.seq;
            if (words === null) continue;
            parts.push(words);
            size += words.length;
            if (size >= PART_CHARS) return answer(at);
          }
          if (items.length < PART_EVENTS) break;
        }
        if (!stretch.isOwn && at <= stretch.upTo) {
          parts.push('---', '*The talk above went on here as a new one.*');
          at = stretch.upTo;
        }
      }
      return answer();
    },
  });
}
