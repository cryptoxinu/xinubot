import type { CallCard, CardRecord } from '@xinu/proto';

/** What a card says once nothing on it can be tapped any more. */
export interface CardWords {
  title: string;
  lines: string[];
  /** A drawn table: its columns, and then its rows. */
  table?: { columns: string[]; rows: string[][] };
}

const ENDED: Readonly<Record<string, string>> = {
  open: 'Was still open',
  resolved: 'Answered',
  expired: 'Ran out',
  superseded: 'Replaced by a newer one',
  dismissed: 'Put away',
  lost: 'Lost',
};
const SENT: Readonly<Record<string, string>> = {
  sent: 'Sent',
  discarded: 'Not sent',
  handed_off: 'Handed to another app',
};
/** An answer to one of these is a secret, a sign-in or a permission, and none of them is ever in an export (E4). */
const NEVER: ReadonlySet<string> = new Set([
  ...['challenge', 'sign_in', 'grant_renewal', 'mandate', 'secret_form'],
]);

const some = (...lines: (string | undefined | null)[]): string[] =>
  lines.flatMap((l) => (typeof l === 'string' && l.trim() !== '' ? [l] : []));

/** A card in words, as it ended. Null for one that an export never has. */
export function wordsOf(card: Pick<CardRecord, 'kind' | 'body' | 'state' | 'fallback'>): CardWords | null {
  if (NEVER.has(card.kind)) return null;
  const { title, lines, table } = said(card as CardRecord);
  const ended = card.kind === 'draft' ? undefined : (ENDED[card.state] ?? card.state);
  // An answer, a table or a file has no end that the reader would ask for.
  const asks = ['question', 'approval', 'proposal', 'model_picker', 'house'].includes(card.kind);
  return {
    ...{ title, lines: [...lines, ...(asks ? some(ended) : [])] },
    ...(table === undefined ? {} : { table }),
  };
}

const callLines = ({ business, said, caller, agreed, left, promises }: CallCard): string[] =>
  some(
    [business, said ?? ''].join(': '),
    caller?.wants && `They wanted: ${caller.wants}`,
    ...(agreed ?? []).map((a) => `- Agreed: ${a.what}`),
    ...(left ?? []).map((l) => `- Left open: ${l}`),
    ...(promises ?? []).map((p) => `- Promised: ${p.what}`),
  );

function said(card: CardRecord): CardWords {
  switch (card.kind) {
    case 'text':
      return { title: '', lines: some(card.body.markdown) };
    case 'question': {
      const { prompt, options, answer } = card.body;
      return {
        title: 'Question',
        lines: some(prompt, options?.map((o) => `- ${o}`).join('\n'), answer && `Answer: ${answer}`),
      };
    }
    case 'draft': {
      const { recipients, text, state } = card.body;
      const to = recipients.map((one) => one.name ?? one.handle).join(', ');
      return { title: 'Draft', lines: some(to && `To ${to}`, text, SENT[state] ?? 'Was still open') };
    }
    case 'approval':
      return { title: 'Asked first', lines: some(card.body.summary) };
    case 'file':
      return { title: '', lines: [] };
    case 'progress':
      return {
        title: card.body.title,
        lines: card.body.steps.map((s) => `- ${s.label}${s.note === undefined ? '' : `: ${s.note}`}`),
      };
    case 'table': {
      const { title = 'Table', columns, rows } = card.body;
      return { title, lines: [], table: { columns, rows } };
    }
    case 'trip':
      return {
        title: card.body.trip,
        lines: card.body.segments.map(
          (s) =>
            `- ${s.provider} ${s.service}, ${s.startPlace} to ${s.endPlace}, ${s.reference} (${s.status})`,
        ),
      };
    case 'digest':
      return { title: card.body.title, lines: card.body.items.map((i) => `- ${i.title}: ${i.summary}`) };
    case 'proposal':
      return { title: 'Suggestion', lines: some(card.body.oneLine ?? card.body.diff) };
    case 'notice':
      return { title: '', lines: some(card.body.text) };
    case 'model_picker':
      return { title: card.body.title, lines: some(card.body.current) };
    case 'house':
      return { title: 'House', lines: some(card.body.line) };
    case 'reminder':
      return { title: 'Reminder', lines: some(card.body.text) };
    case 'find':
      return { title: card.body.title, lines: [card.body.why, ...(card.body.lines ?? [])] };
    case 'screen_help':
      return { title: 'Help on the computer', lines: some(card.body.question) };
    // Not the file and not the places: what had to go is in neither.
    case 'redact_review':
      return { title: 'Blacking out a file', lines: [] };
    case 'file_handoff':
      return { title: 'A file to work on', lines: some(card.body.name, card.body.wanted) };
    case 'document':
      return { title: 'Document', lines: some(`${card.body.title}, version ${card.body.version}`) };
    case 'files':
      return { title: 'File search', lines: some(card.body.request) };
    case 'errand':
      return { title: 'Errand', lines: some(card.body.purpose) };
    case 'call':
      return { title: 'Call', lines: callLines(card.body) };
    case 'challenge':
    case 'grant_renewal':
    case 'mandate':
    case 'secret_form':
    case 'sign_in':
    case 'view':
      return { title: '', lines: some(card.fallback) };
  }
}
