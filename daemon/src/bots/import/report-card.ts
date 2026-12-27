import type { Labels } from '@xinu/proto';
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

/** The report as the owner reads it: every file, with what became of it. */
export function reportText(r: ImportReport): string {
  const lineOf = (i: ReportItem): string => {
    const what =
      i.outcome === 'skipped' ? WHY[i.reason ?? 'invalid'] : i.as === undefined ? '' : `As ${AS[i.as]}`;
    const again = i.outcome === 'unchanged' ? 'asked for before' : '';
    const said = [what, again, ...i.notes].filter((x) => x !== '').map(plain);
    return `- **${plain(i.source)}**${i.part === undefined ? '' : `, ${plain(i.part)}`}: ${said.join('; ')}`;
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

/**
 * One file in the chat of the first bot of that space, and one card that opens the list again for whoever closed it.
 * Without a chat there, the report stands in the import alone.
 */
export function putReport(t: Tx, blobs: BlobStore, r: ImportReport): void {
  dropOffers(t, r.space);
  const threadId = noticeThread(t, [r.space]);
  if (threadId === null) return;
  const labels: Labels = { spaces: [r.space], private: true, untrusted: true, privateSources: [] };
  const text = new TextEncoder().encode(t.clean(reportText(r), null));
  const { sha256 } = blobs.putIn(t, text, { mediaType: 'text/markdown', origin: 'imported', labels });
  t.putCard({
    ...{ kind: 'file', threadId, createdBy: 'engine', labels },
    body: { blob: sha256, name: 'Your earlier assistant.md', preview: foundWords(r.found) },
  });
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
