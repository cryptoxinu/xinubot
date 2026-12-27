import type { Block, FixedNote, View } from '@xinu/proto';
import type { CodeView } from '../views/module.ts';
import { cleaned, shortened } from '../views/words.ts';
import type { Compared } from './prompt.ts';

/** The title says what it is, also to the code that tells a bot of it later. */
export const TITLE = 'Second opinion';
const OUTSIDE = 'Made from text that came from outside. Check what matters before you rely on it.';
const MOST = { name: 80, short: 360, whole: 4_000 } as const;

/** As the views draw it. What cannot be made plain is shown with its signs taken apart. */
const plain = (text: string, lines: boolean): string =>
  (cleaned(text, lines) ?? cleaned(text.replaceAll('<', '‹').replaceAll('>', '›'), lines) ?? '').trim();
const short = (text: string): string => shortened(plain(text, false), MOST.short);

export interface Opinion {
  first: { name: string; answer: string };
  second: { name: string; answer: string };
  /** Null: nobody compared them, and the card says so. */
  compared: Compared | null;
  /** Files of the question, which the second model did not see. */
  files: number;
  untrusted: boolean;
}

/** Both answers in short, then where they agree and where they differ, and behind it the second one in full. */
export function cardOf(o: Opinion): Pick<CodeView, 'view'> & { fallback: string } {
  const { compared: c } = o;
  const [one, two] = [shortened(o.first.name, MOST.name), shortened(o.second.name, MOST.name)];
  const [first, second] = [short(c?.first ?? o.first.answer), short(c?.second ?? o.second.answer)];
  const between: [string, string][] =
    c === null
      ? []
      : (
          [
            ['They agree', c.agree],
            ['They differ', c.differ],
          ] as const
        ).map(([k, v]) => [k, short(v)]);
  const unseen =
    o.files === 0 ? '' : ` It did not see the ${o.files === 1 ? 'file' : 'files'} of your question.`;
  const alone = c === null ? ' Nobody compared the two: these are their beginnings.' : '';
  const note = `This is advice and allows nothing. ${two} looked nothing up and did nothing.${unseen}${alone}`;
  const rows = (id: string, of: [string, string][]): Block => ({
    ...{ type: 'list', id },
    rows: of.map(([title, detail]) => ({ title, detail })),
  });
  const blocks: Block[] = [
    rows('both', [
      [one, first],
      [two, second],
    ]),
    ...(between.length === 0 ? [] : [rows('between', between)]),
    { type: 'text', id: 'note', text: note },
    {
      ...{ type: 'text', id: 'whole', strong: `${two} in full` },
      text: shortened(plain(o.second.answer, true), MOST.whole),
    },
  ];
  const fixed: FixedNote[] = o.untrusted ? [{ kind: 'untrusted', text: OUTSIDE }] : [];
  const view: Omit<View, 'v' | 'id' | 'rev'> = {
    ...{ title: TITLE, lead: 'both', blocks },
    ...(fixed.length === 0 ? {} : { fixed }),
  };
  const lines = [[one, first], [two, second], ...between].map(([k, v]) => `${k ?? ''}: ${v ?? ''}`);
  return { view, fallback: [TITLE, ...lines, note, ...fixed.map(() => OUTSIDE)].join('\n').slice(0, 2_000) };
}
