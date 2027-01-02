import { type After, evalLab } from '../../memory/lab.ts';
import { type Figure, endsFigures, keepFigures, saidFigures, scopeOf } from '../../memory/measures.ts';
import { type ProviderSpec, liveLab } from '../models/lab.ts';
import { Ledger } from '../models/ledger.ts';

export interface KeepReport {
  provider: string;
  model: string;
  figures: Figure[];
  requests: number;
  costMicro: number;
  /** Why it did not come to its end; then the figures are those of the suites before. */
  trouble?: string;
}

const SUITES = { said: saidFigures, keep: keepFigures, scope: scopeOf, ends: endsFigures };
export type Suite = keyof typeof SUITES;

/**
 * The pass of the product with the background model of one provider as its writer, over the invented lines of
 * `evals/memory`. Every request leaves through the model layer that ships and is held against the cap first.
 */
export async function playKeep(
  t: After,
  o: { spec: ProviderSpec; key: string | null; capMicro: number; suites: readonly Suite[]; seed: number },
): Promise<KeepReport> {
  const { capMicro, suites, seed } = o;
  const ledger = new Ledger({ capMicro, warnMicro: capMicro, warn: () => undefined });
  const lab = await liveLab(t, { spec: o.spec, key: o.key, ledger });
  const model = lab.roles.background;
  const figures: Figure[] = [];
  const report = (trouble?: string): KeepReport => ({
    ...{ provider: o.spec.slug, model: model?.model ?? 'none', figures },
    ...{ requests: ledger.requests, costMicro: ledger.spentMicro },
    ...(trouble === undefined ? {} : { trouble }),
  });
  if (model === undefined) return report('it names no model for the background');
  const chain = [{ provider: o.spec.slug, model: model.model, profile: lab.profile }];
  let failed: string | undefined;
  for (const suite of suites) {
    const x = evalLab(t, {
      async *stream(r, signal) {
        const { system, messages, output, maxOutputTokens } = r;
        await lab.rested();
        for await (const e of lab.stream(
          { system, messages, chain, maxOutputTokens, ...(output === undefined ? {} : { output }) },
          signal,
        )) {
          if (e.type === 'error') failed ??= e.code;
          yield e;
        }
      },
    });
    const done = await SUITES[suite](x, seed);
    // A line that no model read is not a line that it read badly.
    if (failed !== undefined || ledger.full) return report(failed ?? 'the cap was reached');
    figures.push(...done);
  }
  return report();
}
