import type { FileCard, Labels } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { noticeThread, putNotice } from '../../engine/health.ts';
import type { BlobStore, Tx } from '../../store/index.ts';
import { IMPORT_OFFER } from './offer-tool.ts';
import type { FoundCounts, ImportReport, ReportItem, SkipReason } from './types.ts';

/** The card that leads back to the list. */
export const IMPORT_LIST = 'import_list';

const WHY: Readonly<Record<SkipReason, string>> = {
  sensitive_path: 'Its name says that it holds a key or a sign-in, so it was not opened',
  secret_only: 'It is a secret, and no memory',
  unsupported_format: 'A kind of file that cannot be read here',
  unsupported_schedule: 'A time that has no equal here',
  too_large: 'Too large',
  link: 'A link, which is not followed',
  binary: 'No text',
  unreadable: 'It could not be read',
  invalid: 'It is not whole, or has no place here',
  duplicate: 'It is there already',
  over_limit: 'Beyond what one import takes',
  empty: 'Nothing stands in it',
  other_space: 'It belongs to the other space',
  previously_rejected: 'You did not want it before',
  forgotten: 'You had it forgotten',
  not_converted: 'Nothing here takes this over',
  changed: 'It is not what was counted, or came after it',
  not_reached: 'The import ended before it',
};
const AS: Readonly<Record<NonNullable<ReportItem['as']>, string>> = {
  ...{ bot: 'a bot', fact: 'something it knew', note: 'a note', task: 'a task', routine: 'a routine' },
  ...{ person: 'who somebody is to you', conversation: 'history to search' },
};
const several = (n: number, one: string, more = `${one}s`): string => `${n} ${n === 1 ? one : more}`;

/** "2 bots, 41 things it knew about you, 3 tasks, 6 routines. 14 files not read." */
export function foundWords(f: FoundCounts): string {
  const all = [
    f.bots > 0 ? several(f.bots, 'bot') : '',
    f.known > 0 ? several(f.known, 'thing it knew about you', 'things it knew about you') : '',
    f.tasks > 0 ? several(f.tasks, 'task') : '',
    f.routines > 0 ? several(f.routines, 'routine') : '',
    f.conversations > 0 ? several(f.conversations, 'old conversation') : '',
  ].filter((x) => x !== '');
  const found = all.length === 0 ? 'Nothing to bring over' : all.join(', ');
  return `${found}.${f.notRead === 0 ? '' : ` ${several(f.notRead, 'file')} not read.`}`;
}

/** Text of somebody else as one line of Markdown that shows its signs and follows none. */
const plain = (text: string): string =>
  text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\\`*_[\]<>#|!]/g, String.raw`\$&`);

const SPACES: Readonly<Record<string, string>> = { ' ': '␣', '\t': '⇥', '\n': '⏎', '\r': '␍', '\u00a0': '⍽' };
/**
 * The name of a file in one line, in which two names never look the same because Markdown shows no difference between
 * their spaces: every space that is more than one between two words has a sign.
 */
const plainName = (name: string): string =>
  plain(
    name.replace(
      /^ | $| (?= )|[^\S ]/g,
      (s) => SPACES[s] ?? `U+${s.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`,
    ),
  );

/** The report as the owner reads it: every file, with what became of it. */
export function reportText(r: ImportReport): string {
  const lineOf = (i: ReportItem): string => {
    const what =
      i.outcome === 'skipped' ? WHY[i.reason ?? 'invalid'] : i.as === undefined ? '' : `As ${AS[i.as]}`;
    const again = i.outcome === 'unchanged' ? 'asked for before' : '';
    // One line for many files has their names as its notes.
    const notes = i.files === undefined ? i.notes.map(plain) : i.notes.map(plainName);
    const said = [...[what, again].filter((x) => x !== '').map(plain), ...notes.filter((x) => x !== '')];
    return `- **${plainName(i.source)}**${i.part === undefined ? '' : `, ${plain(i.part)}`}: ${said.join('; ')}`;
  };
  const part = (title: string, items: readonly ReportItem[]): string[] =>
    items.length === 0 ? [] : [`## ${title}`, '', ...items.map(lineOf), ''];
  return [
    ...['# What came over from your earlier assistant', '', foundWords(r.found), ''],
    ...(r.partial ? ['It ended before the last file. Import it again to go on.', ''] : []),
    'Nothing of it holds before you say so. What you do not keep waits: it comes up when it is wanted, and goes after 30 days. Bots, tasks and routines stay in the list until you answer them.',
    '',
    ...part(
      'Waits for you',
      r.items.filter((i) => i.outcome !== 'skipped'),
    ),
    ...part(
      'Not taken over',
      r.items.filter((i) => i.outcome === 'skipped'),
    ),
  ].join('\n');
}

const LABELS = (space: string): Labels => ({
  ...{ spaces: [space], private: true, untrusted: true, privateSources: [] },
});
const NAME = 'Your earlier assistant.md';
/** The old writer used the same Markdown but recorded no card id. Only claim an exact file in this space. */
export function earlierCard(t: Tx, r: ImportReport): string | undefined {
  const blob = sha256Hex(t.clean(reportText(r), null));
  const card = t
    .prepare(
      `SELECT c.id FROM cards c JOIN threads h ON h.id = c.thread_id
       WHERE c.kind = 'file' AND c.created_by = 'engine' AND json_extract(c.body, '$.blob') = ?
         AND c.body ->> '$.name' = ? AND h.space = ?
         AND NOT EXISTS (SELECT 1 FROM imports i WHERE i.report ->> '$.card' = c.id)
       ORDER BY c.rowid LIMIT 1`,
    )
    .get([blob, NAME, r.space])?.['id'];
  return typeof card === 'string' ? card : undefined;
}

/** Keeps the report as a file, and gives what the card says of it. */
function fileOf(t: Tx, blobs: Pick<BlobStore, 'putIn'>, r: ImportReport): FileCard {
  const text = new TextEncoder().encode(t.clean(reportText(r), null));
  const about = { mediaType: 'text/markdown', origin: 'imported', labels: LABELS(r.space) } as const;
  return { blob: blobs.putIn(t, text, about).sha256, name: NAME, preview: foundWords(r.found) };
}
/** After something was taken out of the report: the file in the chat is another one, and the one before it goes. */
export function renewReport(
  t: Tx,
  blobs: Pick<BlobStore, 'addRef' | 'dropNow' | 'putIn'>,
  r: ImportReport,
): void {
  if (r.card === undefined) return;
  const row = t
    .prepare("SELECT body ->> '$.blob' AS blob FROM cards WHERE id = ? AND kind = 'file'")
    .get([r.card]);
  const blob = row?.['blob'];
  // The card was purged by itself.
  if (typeof blob !== 'string') return;
  t.updateCard(r.card, { body: fileOf(t, blobs, r), labels: LABELS(r.space) });
  // The card has let go of it, and nobody waits for a sweep.
  blobs.addRef(t, blob);
  blobs.dropNow(t, blob);
}

/**
 * One file in the chat of the first bot of that space, and one card that opens the list again for whoever closed it.
 * Without a chat there, the report stands in the import alone.
 */
export function putReport(t: Tx, blobs: BlobStore, r: ImportReport): void {
  dropOffers(t, r.space);
  const threadId = noticeThread(t, [r.space]);
  if (threadId === null) return;
  const card = t.putCard({
    ...{ kind: 'file', threadId, createdBy: 'engine', labels: LABELS(r.space) },
    body: fileOf(t, blobs, r),
  });
  // By this a purge finds it.
  t.prepare("UPDATE imports SET report = json_set(report, '$.card', ?) WHERE id = ?").run([card, r.importId]);
  const isListed = r.items.some((i) => i.proposalId !== undefined && i.outcome !== 'skipped');
  if (!isListed && r.chats === undefined) return;
  putNotice(t, {
    ...{ code: IMPORT_LIST, threadId, actions: ['open', 'ack'] },
    text: 'Your earlier assistant has been read. The list shows what you can keep of it, and nothing holds before you say so.',
    opens: { place: 'import_list', values: { import: r.importId } },
  });
}

/** The card that opened the picker has done what it was for. */
function dropOffers(t: Tx, space: string): void {
  const open = t
    .prepare(
      `SELECT c.id FROM cards c JOIN threads h ON h.id = c.thread_id
       WHERE c.state = 'open' AND c.kind = 'notice' AND h.space = ? AND c.body ->> '$.code' = ?`,
    )
    .all([space, IMPORT_OFFER]);
  for (const { id } of open) t.updateCard(String(id), { state: 'superseded' });
}
