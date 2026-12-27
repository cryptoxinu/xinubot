import type { Json, View } from '../../../proto/gen/ts/index.ts';
import { XinuError } from '../../../daemon/src/errors.ts';
import type { ModelInfo, ToolSchema } from '../../../daemon/src/models/types.ts';
import { textTokens } from '../../../daemon/src/prompt/estimate.ts';
import { changed } from '../../../daemon/src/views/change.ts';
import { checkView } from '../../../daemon/src/views/check.ts';
import { Report } from '../../../daemon/src/views/report.ts';
import { context } from '../../../daemon/test/views/support.ts';
import type { Load } from '../../src/live.ts';
import type { LiveLab } from '../models/lab.ts';
import { type Page, PAGES, isRight, pagesOf } from './pages.ts';

/** What a page looks like and how long it took to draw. */
export interface Drawing {
  png: Buffer;
  ms: number;
}

export interface LookReport {
  provider: string;
  model: string;
  asked: number;
  pages: number;
  /** Pages that did not show what was asked for, and those of them that do after the look. */
  wrong: number;
  rescued: string[];
  /** Pages that were right and are not after the look. */
  broken: string[];
  /** Changes that the check of a view sends back. The page then stays as it was. */
  refused: number;
  /** The longest that one page took to draw. */
  slowestMs: number;
  costMicro: number;
  trouble?: string;
}

const [LEAST_RESCUED, MOST_MS] = [10, 2_000];
/** R-408: at least ten pages are rescued and none is broken, each drawn inside two seconds. */
export const passed = (r: LookReport): boolean =>
  r.trouble === undefined &&
  r.asked === PAGES &&
  r.pages === PAGES &&
  r.rescued.length >= LEAST_RESCUED &&
  r.broken.length === 0 &&
  r.slowestMs <= MOST_MS;

const QUESTION =
  'This is the page as it is drawn on the phone. Does it show what was asked? If it does, say "yes" and nothing else. ' +
  'If it does not, call `change` once.';
const CHANGE: ToolSchema = {
  name: 'change',
  description:
    'Changes the page. `ops` is a list of operations: {"op":"set","block":{…the whole block…}}, ' +
    '{"op":"put_after","after":"<id>","block":{…}}, {"op":"remove","id":"<id>"}, {"op":"title","title":"…"}.',
  parameters: {
    type: 'object',
    properties: { ops: { type: 'array', items: { type: 'object' } } },
    required: ['ops'],
  },
};
const wordsOf = ({ wish, view }: Page): string =>
  `The owner asked: ${wish}\n\nYou sent this page:\n${JSON.stringify({ title: view.title, blocks: view.blocks })}\n\n${QUESTION}`;

/** What a picture of a page takes at most, whoever counts it. */
const PICTURE = 1_600;
const ANSWER = 700;
export function lookLoad(): Load {
  const words = pagesOf(1).reduce((n, p) => n + textTokens(wordsOf(p)), 0);
  return {
    ...{ requests: PAGES, input: words + PAGES * (PICTURE + textTokens(JSON.stringify(CHANGE))) },
    ...{ cachedRead: 0, cacheWrite: 0, output: PAGES * ANSWER },
  };
}

/** The view after a change, or undefined where the check of a view sends it back. */
export function after(view: View, ops: Json): View | undefined {
  const report = new Report();
  const made = changed(view, ops, report);
  if (made === undefined || report.count > 0) return undefined;
  const found = checkView(made.view, context({ id: view.id, rev: view.rev + 1 }));
  return found.ok ? found.whole : undefined;
}

/** Shows a model each page once, in a conversation of its own, and lets it change the page once. */
export async function askLook(
  lab: LiveLab,
  model: ModelInfo,
  pages: readonly Page[],
  drawings: ReadonlyMap<string, Drawing>,
): Promise<LookReport> {
  const wrong = pages.filter((p) => !isRight(p, p.view)).length;
  const r: LookReport = {
    ...{ provider: lab.spec.slug, model: model.model, asked: 0, pages: pages.length, wrong },
    ...{ rescued: [], broken: [], refused: 0, costMicro: 0 },
    slowestMs: Math.max(0, ...[...drawings.values()].map((d) => d.ms)),
  };
  const before = lab.ledger.spentMicro;
  for (const page of pages) {
    const drawing = drawings.get(page.id);
    if (drawing === undefined) throw new XinuError('not_found', 'a page was not drawn');
    const { ops, trouble } = await askPage(lab, model, page, drawing);
    r.costMicro = lab.ledger.spentMicro - before;
    if (trouble !== undefined) return { ...r, trouble };
    r.asked += 1;
    if (ops === undefined) continue;
    const view = after(page.view, ops);
    if (view === undefined) {
      r.refused += 1;
      continue;
    }
    const [was, is] = [isRight(page, page.view), isRight(page, view)];
    if (is && !was) r.rescued.push(page.id);
    if (was && !is) r.broken.push(page.id);
  }
  return r;
}

async function askPage(lab: LiveLab, model: ModelInfo, page: Page, { png }: Drawing) {
  if (!(await lab.rested())) throw new XinuError('provider_capacity', 'the provider asked for a long pause');
  const blob = await lab.picture(png);
  const request = {
    ...{ chain: [{ provider: lab.spec.slug, model: model.model, profile: lab.profile }] },
    ...{ tools: [CHANGE], maxOutputTokens: 4_000 },
    messages: [
      {
        role: 'user' as const,
        content: [
          { type: 'image' as const, blob, mediaType: 'image/png' },
          { type: 'text' as const, text: wordsOf(page) },
        ],
      },
    ],
    ...(model.efforts.includes('low') ? { effort: 'low' as const } : {}),
  };
  let ops: Json | undefined;
  let [hasEnded, trouble] = [false, ''];
  for await (const e of lab.stream(request)) {
    if (e.type === 'tool_call' && e.name === CHANGE.name)
      ops ??= (e.args as { ops?: Json } | null)?.ops ?? [];
    if (e.type === 'stop') hasEnded = true;
    if (e.type === 'error') trouble = e.code;
  }
  return hasEnded ? { ops } : { ops, trouble: trouble === '' ? 'no answer' : trouble };
}

/** What is said of a provider that could not be asked. */
export const notAsked = (
  o: Pick<LookReport, 'provider' | 'model' | 'costMicro'> & { trouble: string },
): LookReport => ({
  ...{ asked: 0, pages: 0, wrong: 0, rescued: [], broken: [], refused: 0, slowestMs: 0 },
  ...o,
});

export const table = (reports: readonly LookReport[]): string =>
  [
    '| Provider | Model | Asked | Rescued | Broken | Sent back | Slowest drawing | Dollars | |',
    '|---|---|---|---|---|---|---|---|---|',
    ...reports.map((r) =>
      [
        ...[
          '',
          r.provider,
          r.model,
          r.asked,
          `${r.rescued.length} of ${r.wrong}`,
          r.broken.length,
          r.refused,
        ],
        ...[`${Math.round(r.slowestMs)} ms`, (r.costMicro / 1_000_000).toFixed(3)],
        ...[r.trouble ?? (passed(r) ? 'pass' : 'fail'), ''],
      ].join(' | '),
    ),
  ]
    .map((line) => line.trim())
    .join('\n');
