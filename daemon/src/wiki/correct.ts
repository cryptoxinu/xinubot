import { XinuError } from '../errors.ts';
import type { Redactor } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { WHY_UNFIT, misshapen } from './checks.ts';
import { type PublishParts, publish } from './publish.ts';
import { linesOf, readPage } from './rows.ts';

/**
 * The owner writes a line anew (rule 33). It is their own statement, so no source has to say the same; the nightly job never
 * changes it. Gives the new `rev` of the page.
 */
export function correctLine(
  t: Tx,
  c: { space: string; pageId: string; line: string; rev: number; text: string },
  o: PublishParts & { redactor: Pick<Redactor, 'redact'> },
): number {
  const page = readPage(t, c.space, c.pageId);
  if (page?.state !== 'live') throw new XinuError('not_found', 'there is no such page');
  if (!linesOf(t, page.id).some((l) => l.id === c.line))
    throw new XinuError('not_found', 'this line is not on the page any more');
  if (page.rev !== c.rev)
    throw new XinuError('conflict', 'the page has changed since you opened it', { rev: page.rev });
  const text = c.text.replace(/\s+/g, ' ').trim();
  const why = misshapen(o.redactor, text);
  if (why !== null) throw new XinuError('invalid_argument', WHY_UNFIT[why], { field: 'text' });
  const change = { space: c.space, pageId: page.id, baseRev: page.rev, add: [], read: [] };
  publish(t, { ...change, edit: { line: c.line, text } }, o);
  return page.rev + 1;
}
