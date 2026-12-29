import type { FileHandoffCard } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import { Files, UNKNOWN_TYPE } from '../gateway/files.ts';
import type { CardAnswer } from '../gateway/ports.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { TAKES } from './checks/returned.ts';
import { APPS, type AppName, SAME_BYTES } from './routes.ts';
import { JobRows, said } from './rows.ts';
import { type Check, type JobKind, type JobRow, WORD, WORKBOOK } from './types.ts';

/** What the owner is asked to make, in words of ours: what has to go stands on no card (rule 28). */
const WANTED: Readonly<Record<JobKind, string>> = {
  ...{
    'pdf.pages': 'A PDF with the pages that you asked for',
    'pdf.ocr': 'The same PDF with words that can be searched',
  },
  ...{ 'pdf.to_images': 'Pictures of its pages', 'pdf.compare': 'What changed between the two files' },
  ...{ 'pdf.redact': 'The PDF with everything blacked out that you asked for' },
  ...{ 'pdf.to_word': 'A Word file made of it', 'pdf.to_workbook': 'An Excel file made of it' },
};
const NAMES: Readonly<Record<AppName, string>> = { acrobat: 'Acrobat', office: 'Word, Excel or PowerPoint' };
export const whyOf = (app: AppName): string => `${APPS.find((a) => a.app === app)?.why ?? ''}.`;
/** Of the file that came back (rule 29). */
export const madeBy = (app: AppName | undefined): string =>
  app === undefined ? 'Made by the owner' : `Made by the owner in ${NAMES[app]}`;

export function handoffCard({ id, args, labels, handoff }: JobRow): FileHandoffCard {
  if (handoff === undefined) throw new XinuError('tool_failed', 'this job was handed to nobody');
  const { blob, app, why } = handoff;
  return {
    ...{
      jobId: id,
      blob,
      name: (args.inputs[0]?.name ?? '').slice(0, 300),
      wanted: WANTED[args.options.kind],
    },
    ...(why === undefined ? {} : { why: why.slice(0, 400) }),
    ...(app === undefined ? {} : { app }),
    // Nothing opens a file from outside but the owner's own hand (rule 10).
    opens: !labels.untrusted,
  };
}
/** For an app that does not know the card. */
export const handoffWords = ({ name, wanted, why }: FileHandoffCard): string =>
  `${why === undefined ? '' : `${why} `}For you to do: ${name}. ${wanted}. A newer version of the app takes the file back.`;

const wrong = (): never => {
  throw new XinuError('invalid_argument', 'the answer does not fit the card');
};
const FILES: Readonly<Record<string, string>> = {
  ...{ 'application/pdf': 'a PDF', 'image/png': 'a picture as PNG' },
  ...{ [WORD]: 'a Word file (.docx)', [WORKBOOK]: 'an Excel file (.xlsx)' },
};

export const takesOf = (kind: JobKind): string => TAKES[kind].map((one) => FILES[one]).join(' or ');

const ENDINGS: Readonly<Record<string, string>> = {
  ...{ '.pdf': 'application/pdf', '.png': 'image/png', '.docx': WORD, '.xlsx': WORKBOOK },
};

/** "Give back the file" (rule 29): one file that this very device has sent. The run that waits has it checked. */
export const handoffAnswer =
  ({ store, clock }: { store: () => Store; clock: Clock }): CardAnswer =>
  (t, card, answer, c) => {
    if (card.kind !== 'file_handoff') return wrong();
    if (typeof answer !== 'object' || answer === null || Array.isArray(answer)) return wrong();
    const { action, blob, name, ...rest } = answer;
    if (Object.keys(rest).length > 0 || action !== 'give_back') return wrong();
    if (typeof blob !== 'string' || typeof name !== 'string' || name.trim() === '' || name.length > 300)
      return wrong();
    const row = JobRows.in(t, card.body.jobId);
    if (row?.handoff === undefined || row.state !== 'review')
      throw new XinuError('conflict', 'this job is over. Ask for it again');
    const files = new Files({ store: store(), r: t, deviceId: c.deviceId, now: clock.now() });
    if (files.own(blob) !== 'file') throw new XinuError('not_found', 'this device has sent no such file');
    const { kind } = row.args.options;
    const takes = TAKES[kind];
    // An app may send every file without a type, and without an ending too. What it is then shows in its first bytes.
    const given = files.uploadType(blob);
    const type = given === UNKNOWN_TYPE ? ENDINGS[/\.\w+$/.exec(name.toLowerCase())?.[0] ?? ''] : given;
    if (type !== undefined && !takes.some((one) => one === type))
      throw new XinuError('invalid_argument', `this job takes ${takesOf(kind)}`);
    if (blob === row.handoff.blob)
      throw new XinuError('invalid_argument', 'this is the file as it was. Give back the changed one');
    const returned = { blob, name };
    JobRows.change(t, row, { handoff: { ...row.handoff, returned, answeredAt: clock.now() } });
    said(t, row.threadId, row.id, 'review');
    return { final: { ...card.body, returned } };
  };

/** What the checks have said of the file, on the card itself. */
export function markChecked(
  t: Tx,
  card: string | undefined,
  checks: readonly Check[],
  isGood: boolean,
): void {
  if (card === undefined) return;
  const row = t.prepare("SELECT body FROM cards WHERE id = ? AND kind = 'file_handoff'").get([card]);
  if (row === undefined) return;
  const body = JSON.parse(String(row['body'])) as FileHandoffCard;
  const failed = checks.flatMap((c) => (c.ok === true ? [] : [c.name.slice(0, 100)])).slice(0, 20);
  // That the bytes are still the same says nothing of what is in them, and one look that was not possible is no pass.
  const isWhole = failed.length === 0 && checks.some((c) => c.name !== SAME_BYTES);
  const checked = !isGood ? 'failed' : isWhole ? 'passed' : 'none';
  t.updateCard(card, { body: { ...body, checked, ...(failed.length === 0 ? {} : { failed }) } });
}
