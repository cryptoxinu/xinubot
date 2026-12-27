import type { JsonObject, Labels } from '@xinu/proto';
import type { Store } from '../../store/index.ts';
import { unionLabels } from '../../store/tx.ts';
import { FROM_WEB, citedIn, factsIn, webResult } from '../../web/results.ts';
import { type StoredCall, type StoredResult, readJson } from '../stored.ts';
import type { Tool, ToolContext, ToolResult } from '../types.ts';
import {
  type Passage,
  type Spot,
  around,
  numberIn,
  passagesInOutline,
  passagesOf,
  quoteIn,
  unprovedNumber,
} from './claims.ts';
import { FETCH_TOOL, bounded } from './fetch-tool.ts';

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
}

/** What the run has read of one source. */
interface Read {
  passages: Passage[];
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
    const read = await readOf(p.store(), ctx, new Set(claims.map((c) => c.source)));
    const found: JsonObject[] = [];
    const notProved: JsonObject[] = [];
    const lines: string[] = [];
    for (const [i, c] of claims.entries()) {
      const n = i + 1;
      const spot = proofOf(c, read.get(c.source));
      if (typeof spot === 'string') notProved.push({ n, claim: c.claim, source: c.source, why: spot });
      else {
        found.push({ n, source: c.source });
        lines.push(`${n} (${c.source}): ${around(spot)}`);
      }
    }
    const facts = {
      ...{ found, notProved },
      note: [FOUND, ...(notProved.length === 0 ? [] : [NOT_PROVED])].join(' '),
    };
    const result = webResult(facts, lines.length === 0 ? [] : [bounded('excerpts', lines.join('\n'))]);
    const labels = [...read.values()].reduce((l, r) => unionLabels(l, r.labels), FROM_WEB);
    return { ...result, labels };
  },
});

const FOUND =
  'Found means that the words or the number stand on the page, not that the claim follows from them: read what stands around each below.';
const NOT_PROVED =
  'Put what is not proved under a heading of its own that says so, or leave it out. Never give it as a fact.';

/** Where the proof of a claim stands, or why there is none. */
function proofOf({ claim, quote, number }: Claim, read: Read | undefined): Spot | string {
  if (quote === undefined && number === undefined) return 'It has neither a quote nor a number to look for.';
  if (read === undefined)
    return 'No text of this source was read in this task. A hit of a search is no proof: read the page with web_fetch.';
  const more = read.hasMore ? ' Only a part of this page was read: read on, or leave it.' : '';
  const spot = quote === undefined ? null : quoteIn(read.passages, quote);
  if (quote !== undefined && spot === null)
    return `These words do not stand there so. A quote is one unbroken passage, with whole words and whole numbers.${more}`;
  // With both, the number has to stand in the very words that are quoted.
  const places = quote === undefined ? read.passages : passagesOf(quote);
  const figure = number === undefined ? null : numberIn(places, number);
  if (figure === 'not_one') return 'It is not one number with its unit. Give a span or a date as a quote.';
  if (figure === 'as_part')
    return `This number stands there only with another sign or unit, or as a part of a span, a time or a name.${more}`;
  if (figure === 'absent')
    return quote === undefined
      ? `This number does not stand there.${more}`
      : 'The quote has not this number.';
  const other = unprovedNumber(claim, `${quote ?? ''}\n${number ?? ''}`);
  if (other !== null) return `The claim says ${other}, and its proof does not. Prove each number of a claim.`;
  return spot ?? figure ?? 'It has nothing to look for.';
}

/** Which of these sources the run has read, and what of them: only what a model was given counts, and no kept copy. */
async function readOf(
  store: Store,
  { runId, blobs }: Pick<ToolContext, 'runId' | 'blobs'>,
  wanted: ReadonlySet<string>,
): Promise<Map<string, Read>> {
  const steps = store.readTx((r) =>
    r
      .prepare(
        `SELECT tool, result_blob FROM steps WHERE run_id = ? AND kind = 'tool' AND status = 'done'
           AND tool IN (?, 'browser') AND result_blob IS NOT NULL AND result_blob NOT LIKE 'purged:%'
         ORDER BY n`,
      )
      .all([runId, FETCH_TOOL]),
  );
  const all = new Map<string, Read>();
  for (const s of steps) {
    const { result } = await readJson<StoredCall>(blobs, String(s['result_blob']));
    // Of a result that was cut the blocks are not where its facts say.
    if (result === undefined || result.full !== undefined) continue;
    for (const { ref, passages, hasMore } of partsIn(result, s['tool'] === FETCH_TOOL)) {
      if (!wanted.has(ref)) continue;
      const there = all.get(ref);
      all.set(ref, {
        passages: [...(there?.passages ?? []), ...passages],
        // The last part that was read says whether it was the end of the page.
        hasMore,
        labels: there === undefined ? result.labels : unionLabels(there.labels, result.labels),
      });
    }
  }
  return all;
}

type Part = Pick<Read, 'passages' | 'hasMore'> & { ref: string };
function partsIn(result: StoredResult, isFetch: boolean): Part[] {
  const facts = factsIn(result);
  if (!isFetch) {
    const [cited] = citedIn(result, 0);
    const text = insideOf(result, 1);
    if (cited === undefined || text === null) return [];
    return [{ ref: cited.ref, passages: passagesInOutline(text), hasMore: 'nextOffset' in facts }];
  }
  const pages = (Array.isArray(facts['pages']) ? facts['pages'] : []) as JsonObject[];
  return pages.flatMap(({ ref, block, nextOffset }) => {
    const text = insideOf(result, Number(block));
    if (typeof ref !== 'string' || text === null) return [];
    return [{ ref, passages: passagesOf(text), hasMore: nextOffset !== undefined }];
  });
}
/** The text of the page without the boundary around it, which is ours. */
function insideOf({ content }: StoredResult, i: number): string | null {
  const block = content[i];
  return block?.type === 'text' ? block.text.split('\n').slice(1, -1).join('\n') : null;
}
