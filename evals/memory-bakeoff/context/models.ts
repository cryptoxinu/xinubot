/**
 * Eight typical models, as facts that the rule in `rule.ts` reads. Prices are dollars for a million tokens, read from the
 * providers' price pages on 2026-12-23; the brief E8 names the pages. A product reads them from its price list instead.
 */
export type Class = 'strong' | 'middle' | 'cheap' | 'local_large' | 'local_small';
export interface ModelFacts {
  name: string;
  class: Class;
  window: number;
  /** Longest input, where the provider states one below the window. */
  maxInput?: number;
  maxOutput: number;
  newInput: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
  /** A request above this many input tokens costs more, all of it, by this factor on the input. */
  dear?: { above: number; factor: number };
  /** Minutes that a cached context lives after its last use. */
  cacheMinutes: number;
}
export const FACTS: ModelFacts[] = [
  {
    name: 'Claude Opus 5.6',
    class: 'strong',
    window: 1_000_000,
    maxOutput: 128_000,
    newInput: 4,
    cacheWrite: 5,
    cacheRead: 0.2,
    output: 20,
    cacheMinutes: 5,
  },
  {
    name: 'Claude Sonnet 5.6',
    class: 'middle',
    window: 1_000_000,
    maxOutput: 128_000,
    newInput: 2,
    cacheWrite: 2.5,
    cacheRead: 0.1,
    output: 10,
    cacheMinutes: 5,
  },
  {
    name: 'Claude Haiku 5.5',
    class: 'cheap',
    window: 1_000_000,
    maxOutput: 128_000,
    newInput: 0.1,
    cacheWrite: 0.125,
    cacheRead: 0.01,
    output: 0.5,
    dear: { above: 100_000, factor: 5 },
    cacheMinutes: 5,
  },
  {
    name: 'GPT-6.2 Sol',
    class: 'middle',
    window: 1_050_000,
    maxInput: 922_000,
    maxOutput: 128_000,
    newInput: 2,
    cacheWrite: 2.5,
    cacheRead: 0.1,
    output: 10,
    dear: { above: 272_000, factor: 2 },
    cacheMinutes: 30,
  },
  {
    name: 'Gemini 3.8 Flash',
    class: 'middle',
    window: 1_000_000,
    maxOutput: 64_000,
    newInput: 1.5,
    cacheWrite: 1.5,
    cacheRead: 0.15,
    output: 7.5,
    cacheMinutes: 5,
  },
  {
    name: 'DeepSeek V4.1 Flash',
    class: 'cheap',
    window: 1_000_000,
    maxOutput: 384_000,
    newInput: 0.15,
    cacheWrite: 0.15,
    cacheRead: 0.003,
    output: 0.6,
    cacheMinutes: 60,
  },
  {
    name: 'local, about 30B, 128K',
    class: 'local_large',
    window: 131_072,
    maxOutput: 16_000,
    newInput: 0,
    cacheWrite: 0,
    cacheRead: 0,
    output: 0,
    cacheMinutes: 30,
  },
  {
    name: 'local, 4B to 12B, 32K',
    class: 'local_small',
    window: 32_768,
    maxOutput: 8_000,
    newInput: 0,
    cacheWrite: 0,
    cacheRead: 0,
    output: 0,
    cacheMinutes: 30,
  },
];
/** The model that writes logs and digests. */
export const WRITER = FACTS[2] as ModelFacts;
