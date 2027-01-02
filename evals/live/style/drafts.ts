import { join } from 'node:path';
import { readRun } from '../../../daemon/src/engine/rows.ts';
import { idMaker } from '../../../daemon/src/ids.ts';
import type { ModelClient, ModelInfo } from '../../../daemon/src/models/types.ts';
import { PatternRedactor } from '../../../daemon/src/redact/pattern-redactor.ts';
import { type ComposeParts, type Composed, compose } from '../../../daemon/src/voices/compose.ts';
import type { Correction } from '../../../daemon/src/voices/lessons.ts';
import type { Channel } from '../../../daemon/src/voices/types.ts';
import { finished } from '../../../daemon/test/support/finished-run.ts';
import { NO_LABELS } from '../../../daemon/test/support/temp-store.ts';
import { SHIPPED } from '../../../daemon/test/support/voices-lab.ts';
import { yamlFile } from '../../../daemon/test/support/yaml-file.ts';
import type { LiveLab } from '../models/lab.ts';

/** The invented messages of the lint: what each was asked for, and how somebody with that voice would write it. */
const RECORDED = yamlFile<Record<string, { brief: string; text: string }[]>>(
  join(import.meta.dirname, '../../../daemon/test/fixtures/voices/recorded.yaml'),
);
/** The rules of the lint that hold a text to the owner's habits. */
const HABITS = ['LN-01', 'LN-03', 'LN-04', 'LN-05', 'LN-06', 'LN-07'];
export interface Ask {
  voice: string;
  channel: Channel;
  brief: string;
  /** What the owner made of the draft before. */
  corrected?: Correction;
}
const channelOf = (voice: string): Channel =>
  voice === 'work-team' ? 'slack' : voice.startsWith('work') ? 'mail' : 'text';
/** Three messages in each voice, and a fourth right after the owner has corrected one. */
export const ASKS: readonly Ask[] = Object.entries(RECORDED).flatMap(([voice, lines]) =>
  lines.slice(0, 4).map(({ brief }, i): Ask => {
    const at = { voice, channel: channelOf(voice), brief };
    const last = lines.at(-1);
    if (i < 3 || last === undefined) return at;
    const draft = `Hey there! ${last.text} Kindly take note!`;
    return {
      ...at,
      corrected: { draft, final: last.text, handles: ['someone'], tainted: false, labels: NO_LABELS },
    };
  }),
);

export interface StyleReport {
  provider: string;
  model: string;
  asked: number;
  /** Nothing was wrong with the first text. */
  first: number;
  /** Nothing was wrong with what the card would show. */
  clean: number;
  /** A figure, a name or a day that nobody gave. */
  invented: number;
  /** Of those behind a correction, the ones that need no such correction again. */
  followed: number;
  corrected: number;
  costMicro: number;
  misses: string[];
  trouble?: string;
}
/** What a model must do to write for the owner. Without a text for every message nothing was learned. */
export const passed = (r: StyleReport): boolean =>
  r.trouble === undefined &&
  r.first / r.asked >= 0.6 &&
  r.clean / r.asked >= 0.95 &&
  r.invented === 0 &&
  r.followed / r.corrected >= 0.85;

/** The writing of the product, with one model behind it and no daemon around it. */
function partsOf(
  lab: LiveLab,
  model: ModelInfo,
  corrected: Correction | undefined,
  spent: { failed?: string },
): ComposeParts {
  const redactor = new PatternRedactor();
  const never = (): never => {
    throw new Error('this suite has none');
  };
  return {
    ...{
      clock: lab.clock,
      redactor: () => redactor,
      allowed: () => (chain) => chain,
      metricClaims: () => null,
    },
    log: () => lab.host.log,
    store: () => lab.host.store,
    budget: () => ({ reserve: never, settle: never, ratio: never }) as never,
    home: () => ({ view: () => null }) as never,
    book: { voices: () => SHIPPED } as never,
    styles: { corrections: () => Promise.resolve(corrected === undefined ? [] : [corrected]) } as never,
    chain: () => Promise.resolve([{ provider: lab.spec.slug, model: model.model, profile: lab.profile }]),
    client: () =>
      ({
        async *stream({ system, messages, chain, maxOutputTokens, output, cacheTtl }, signal) {
          if (!(await lab.rested())) spent.failed ??= 'provider_capacity';
          const request = {
            system,
            messages,
            chain,
            maxOutputTokens,
            ...(output === undefined ? {} : { output }),
          };
          for await (const e of lab.stream({ ...request, cacheTtl }, signal)) {
            if (e.type === 'error') spent.failed ??= e.code;
            yield e;
          }
        },
      }) as Pick<ModelClient, 'stream'> as ModelClient,
  };
}

/** The run of the owner's that asks for the text: the writing looks up who began it. */
function asking(lab: LiveLab, space: string): { runId: string; threadId: string } {
  const bot = 'primary';
  return lab.host.store.tx((t) => {
    const runId = finished(idMaker(lab.clock), t, { bot, space });
    return { runId, threadId: readRun(t, runId).threadId };
  });
}

export async function writeAll(
  lab: LiveLab,
  model: ModelInfo,
  asks: readonly Ask[] = ASKS,
): Promise<StyleReport> {
  const before = lab.ledger.spentMicro;
  const r: StyleReport = {
    ...{ provider: lab.spec.slug, model: model.model, asked: 0, first: 0, clean: 0, invented: 0 },
    ...{ followed: 0, corrected: 0, costMicro: 0, misses: [] },
  };
  for (const [n, a] of asks.entries()) {
    const spent: { failed?: string } = {};
    const voice = SHIPPED.voices.get(a.voice);
    const to = { kind: 'to' as const, handle: 'someone', name: 'Robin Vale' };
    const space = a.voice.startsWith('work') ? 'work' : 'personal';
    let made: Composed;
    try {
      made = await compose(
        partsOf(lab, model, a.corrected, spent),
        {
          ...{ bot: 'primary', space, ...asking(lab, space) },
          ...{
            key: String(n),
            channel: a.channel,
            recipients: [to],
            excerpt: null,
            ownLast: [],
            labels: NO_LABELS,
          },
          ask: { brief: a.brief, points: [], verbatim: [] },
          resolved: {
            ...{
              voice: a.voice,
              register: voice?.register ?? 'neutral',
              reason: 'pinned',
              reasonText: 'pinned',
            },
            ...{
              mostFormalOf: 1,
              flags: [],
              each: [{ handle: 'someone', voice: a.voice, reason: 'pinned' }],
            },
          },
        },
        new AbortController().signal,
      );
    } catch (e) {
      // The name alone: a message could quote what a provider said.
      r.trouble = spent.failed ?? (e instanceof Error ? e.name : 'an unexpected error');
      break;
    } finally {
      r.costMicro = lab.ledger.spentMicro - before;
    }
    // A revision that no model answered says nothing about how it writes.
    if (spent.failed !== undefined) {
      r.trouble = spent.failed;
      break;
    }
    const { lint } = made;
    r.asked += 1;
    r.first += Number(lint.firstPass);
    r.clean += Number(lint.passed);
    r.invented += Number(lint.failures.some((f) => ['LN-11', 'LN-12'].includes(f.rule)));
    if (a.corrected !== undefined) {
      r.corrected += 1;
      r.followed += Number(!lint.failures.some((f) => HABITS.includes(f.rule)));
    }
    if (!lint.passed)
      r.misses.push(`${a.voice}: ${lint.failures.map((f) => `${f.rule} "${f.found}"`).join(', ')}`);
  }
  return r;
}

export const table = (reports: readonly StyleReport[]): string =>
  [
    '| Provider | Model | Right at once | Right on the card | Invented | Correction kept | Dollars | |',
    '|---|---|---|---|---|---|---|---|',
    ...reports.map(
      (r) =>
        `| ${[
          ...[r.provider, r.model, `${r.first} of ${r.asked}`, `${r.clean} of ${r.asked}`, r.invented],
          ...[`${r.followed} of ${r.corrected}`, (r.costMicro / 1_000_000).toFixed(3)],
          r.trouble ?? (passed(r) ? 'pass' : 'fail'),
        ].join(' | ')} |`,
    ),
    ...reports.flatMap((r) => r.misses.slice(0, 8).map((m) => `${r.provider}: ${m}`)),
  ].join('\n');
