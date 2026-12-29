import type { JsonObject, Labels } from '@xinu/proto';
import type { Store } from '../../store/index.ts';
import { unionLabels } from '../../store/tx.ts';
import type { Citations } from '../../web/citations.ts';
import { FROM_WEB, citedIn, factsIn, webResult } from '../../web/results.ts';
import { type StoredCall, type StoredResult, readJson } from '../stored.ts';
import type { Tool, ToolContext, ToolResult } from '../types.ts';
import {
  type NumberFound,
  type Page,
  type Spot,
  type Unclear,
  around,
  isTurned,
  numberIn,
  pageOf,
  quoteIn,
  unprovedNumber,
} from './claims.ts';
import { FETCH_TOOL, bounded } from './fetch-tool.ts';
import { type PageText, textInOutline, textOfPage } from './page-text.ts';

export const CHECK_TOOL = 'web_check';
const MOST_CLAIMS = 30;
/** Of all claims, each with what stands around it or with why it is not proved. */
const MOST_CHARS = 24_000;

interface Claim {
  claim: string;
  source: string;
  quote?: string;
  number?: string;
}
export interface CheckParts {
  store: () => Store;
  citations: Pick<Citations, 'stepsOf'>;
}

/** What the run has read of one source. */
interface Read {
  own: Page;
  /** What stands on the page and is not its own text. */
  beside: Page;
  /** Some of the page was never read. */
  hasMore: boolean;
  /** Of the results that it was read in. */
  labels: Labels;
}

/** Compares what a bot is about to claim with the pages that its run has read (W40). It asks no model and opens nothing. */
export const checkTool = (p: CheckParts): Tool => ({
  name: CHECK_TOOL,
  description:
    'Before you answer with facts from pages: compares each claim with the page that this task has read, by its mark (`s3`) and the exact words in `quote`, or a `number` with its unit. Code compares the text and opens nothing. What is not proved goes under a heading of its own, or out.',
  localSummary: 'Check quotes and numbers of a research answer against the pages read: proved or not proved.',
  load: 'deferred',
  operations: {
    check: {
      ...{ effect: 'read', labels: 'per_result', idempotent: true, maxChars: MOST_CHARS },
      schema: {
        type: 'object',
        properties: {
          claims: {
            ...{ type: 'array', minItems: 1, maxItems: MOST_CLAIMS },
            items: {
              type: 'object',
              properties: {
                claim: {
                  ...{ type: 'string', minLength: 1, maxLength: 400 },
                  description: 'The sentence as you want to write it.',
                },
                source: { type: 'string', pattern: '^s\\d{1,4}$' },
                quote: {
                  ...{ type: 'string', minLength: 8, maxLength: 600 },
                  description: 'One unbroken passage, letter by letter.',
                },
                number: {
                  ...{ type: 'string', minLength: 1, maxLength: 40 },
                  description: 'As it stands there: `$1,200`, `12 %`.',
                },
              },
              required: ['claim', 'source'],
              additionalProperties: false,
            },
          },
        },
        required: ['claims'],
        additionalProperties: false,
      },
    },
  },
  summary: () => 'Checking quotes and numbers',

  async run(_op, given, ctx): Promise<ToolResult> {
    const { claims } = given as { claims: Claim[] };
    const read = await readOf(p, ctx, new Set(claims.map((c) => c.source)));
    const found: JsonObject[] = [];
    const foundBut: JsonObject[] = [];
    const notProved: JsonObject[] = [];
    const lines: string[] = [];
    for (const [i, c] of claims.entries()) {
      const n = i + 1;
      const spot = proofOf(c, read.get(c.source));
      if (typeof spot === 'string') notProved.push({ n, claim: c.claim, source: c.source, why: spot });
      else {
        if (isTurned(spot, c.claim)) foundBut.push({ n, source: c.source, but: 'the sentence says no' });
        else found.push({ n, source: c.source });
        lines.push(`${n} (${c.source}): ${around(spot)}`);
      }
    }
    const facts = {
      ...{ found, ...(foundBut.length === 0 ? {} : { foundBut }), notProved },
      note: [
        ...[FOUND, ...(foundBut.length === 0 ? [] : [TURNED])],
        ...(notProved.length === 0 ? [] : [NOT_PROVED]),
      ].join(' '),
    };
    const result = webResult(facts, lines.length === 0 ? [] : [bounded('excerpts', lines.join('\n'))]);
    const labels = [...read.values()].reduce((l, r) => unionLabels(l, r.labels), FROM_WEB);
    return { ...result, labels };
  },
});

const FOUND =
  'Found means that the words or the number stand on the page, not that the claim follows from them: read what stands around each below.';
const TURNED =
  'Those in `foundBut` stand in a sentence that says no: the claim as you wrote it is not what the page says. Turn it, or leave it out.';
const NOT_PROVED =
  'Put what is not proved under a heading of its own that says so, or leave it out. Never give it as a fact.';

/** Where the proof of a claim stands, or why there is none. */
function proofOf({ claim, quote, number }: Claim, read: Read | undefined): Spot | string {
  if (quote === undefined && number === undefined) return 'It has neither a quote nor a number to look for.';
  if (read === undefined)
    return 'No text of this source was read in this task. A hit of a search is no proof: read the page with web_fetch.';
  const more = read.hasMore ? ' Only a part of this page was read: read on, or leave it.' : '';
  const spot = quote === undefined ? undefined : (quoteIn(read.own, quote) ?? undefined);
  if (quote !== undefined && spot === undefined)
    return quoteIn(read.beside, quote) === null
      ? `These words do not stand there so. A quote is one unbroken passage, with whole words and whole numbers.${more}`
      : BESIDE;
  // With both, the number has to stand in the very words that are quoted.
  const figure = number === undefined ? undefined : numberIn(read.own, number, spot);
  if (figure !== undefined && !isSpot(figure)) return whyNot(figure, { number, read, spot, more });
  // Each by itself: the end of a quote and the beginning of a number make no third thing.
  const proof = [...(spot?.figures ?? []), ...(figure?.figures ?? [])];
  const other = unprovedNumber(claim, proof, read.own);
  if (other !== null)
    return 'readings' in other
      ? unclear(other)
      : `The claim says ${other.said}, and its proof does not. Prove each number of a claim.`;
  return spot ?? figure ?? 'It has nothing to look for.';
}
const BESIDE =
  'This stands only in a control, a dialog, a frame, an advert, a comment or an order to the reader, and not in the text of the page itself.';
const isSpot = (x: NumberFound): x is Spot => typeof x === 'object' && 'passage' in x;
const unclear = ({ said, readings }: Unclear): string =>
  `Not clear: ${said} can be ${readings.join(' or ')}, and nothing on the page tells which. Say both, or find it written in another way.`;
function whyNot(
  found: Exclude<NumberFound, Spot>,
  o: { number: string | undefined; read: Read; spot: Spot | undefined; more: string },
): string {
  if (typeof found === 'object') return unclear(found);
  if (found === 'not_one') return 'It is not one number with its unit. Give a span or a date as a quote.';
  if (o.spot === undefined && isSpot(numberIn(o.read.beside, o.number ?? ''))) return BESIDE;
  if (found === 'as_part')
    return `This number stands there only with another sign, unit or currency, as a part of a span, a time or a name, or at the edge of what was read.${o.more}`;
  return o.spot === undefined
    ? `This number does not stand there.${o.more}`
    : 'The quote has not this number.';
}

/** Which of these sources the run has read, and what of them: only what a model was given counts, and no kept copy. */
async function readOf(
  p: CheckParts,
  { runId, blobs }: Pick<ToolContext, 'runId' | 'blobs'>,
  wanted: ReadonlySet<string>,
): Promise<Map<string, Read>> {
  const gave = await p.citations.stepsOf(runId, wanted);
  const steps = p.store().readTx((r) =>
    r
      .prepare(
        `SELECT id, tool, result_blob FROM steps WHERE run_id = ? AND kind = 'tool' AND status = 'done'
           AND tool IN (?, 'browser') AND result_blob IS NOT NULL AND result_blob NOT LIKE 'purged:%'
         ORDER BY n`,
      )
      .all([runId, FETCH_TOOL]),
  );
  const all = new Map<string, { slices: Slice[]; labels: Labels }>();
  for (const s of steps) {
    if (!gave.has(String(s['id']))) continue;
    const { call, result } = await readJson<StoredCall>(blobs, String(s['result_blob']));
    // Of a result that was cut the blocks are not where its facts say.
    if (result === undefined || result.full !== undefined) continue;
    const parts = s['tool'] === FETCH_TOOL ? slicesIn(result, offsetOf(call)) : outlineIn(result);
    for (const { ref, ...slice } of parts) {
      if (!wanted.has(ref)) continue;
      const there = all.get(ref);
      if (there === undefined) all.set(ref, { slices: [slice], labels: result.labels });
      else {
        there.slices.push(slice);
        there.labels = unionLabels(there.labels, result.labels);
      }
    }
  }
  return new Map([...all].map(([ref, { slices, labels }]) => [ref, { ...textOf(slices), labels }]));
}
const offsetOf = ({ args }: StoredCall['call']): number => {
  const { offset } = (args ?? {}) as { offset?: unknown };
  return typeof offset === 'number' ? offset : 0;
};

/** A part of a page as it was read at one time. */
interface Slice {
  text: string;
  at: number;
  /** Where the page goes on, if there is more of it. */
  next: number | null;
  /** From the kept copy that a part before it came from too, so the two fit together. */
  isKept: boolean;
  isOutline: boolean;
}
/** Parts of one copy that lie side by side are one text again, so that nothing is lost at the cut between them. */
function joined(slices: readonly Slice[]): Slice[] {
  const whole: Slice[] = [];
  /** Where the parts of the last copy begin. A page that was fetched anew can say something else. */
  let copy = 0;
  for (const s of slices) {
    if (!s.isKept) copy = whole.length;
    const i = s.isKept ? whole.findIndex((x, n) => n >= copy && x.next === s.at) : -1;
    const before = whole[i];
    if (before === undefined) whole.push(s);
    else whole[i] = { ...before, text: `${before.text}${s.text}`, next: s.next };
  }
  return whole;
}
function textOf(slices: readonly Slice[]): Omit<Read, 'labels'> {
  const parts = joined(slices);
  const said = parts.map(({ text, isOutline, at, next }): PageText =>
    isOutline ? textInOutline(text) : textOfPage(text, { before: at > 0, after: next !== null }),
  );
  return {
    own: pageOf(said.flatMap((x) => x.own)),
    beside: pageOf(said.flatMap((x) => x.beside)),
    hasMore: !parts.some((x) => x.next === null),
  };
}

type Part = Slice & { ref: string };
function outlineIn(result: StoredResult): Part[] {
  const [cited] = citedIn(result, 0);
  const text = insideOf(result, 1);
  if (cited === undefined || text === null) return [];
  const next = 'nextOffset' in factsIn(result) ? Infinity : null;
  return [{ ref: cited.ref, text, at: 0, next, isKept: false, isOutline: true }];
}
function slicesIn(result: StoredResult, at: number): Part[] {
  const { pages } = factsIn(result);
  return ((Array.isArray(pages) ? pages : []) as JsonObject[]).flatMap(
    ({ ref, block, nextOffset, cached }) => {
      const text = insideOf(result, Number(block));
      if (typeof ref !== 'string' || text === null) return [];
      const next = typeof nextOffset === 'number' ? nextOffset : null;
      return [{ ref, text, at, next, isKept: cached === true, isOutline: false }];
    },
  );
}
/** The text of the page without the boundary around it, which is ours. */
function insideOf({ content }: StoredResult, i: number): string | null {
  const block = content[i];
  return block?.type === 'text' ? block.text.split('\n').slice(1, -1).join('\n') : null;
}
