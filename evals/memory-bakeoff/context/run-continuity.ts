/**
 * Half a year with three bots, scored by code on the assembled context: `node context/run-continuity.ts <folder>`. With
 * the embedding model in `<folder>/dl` recall is hybrid, without it full text only.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Llama, MODELS } from '../embed.ts';
import { interval, mean } from '../metrics.ts';
import { fixed, memories, play, type Design, type Memory, type Outcome, type Share } from './engine.ts';
import { FACTS, WRITER, type ModelFacts } from './models.ts';
import { recallFrom, reserved, type Vectors } from './recall-store.ts';
import { limits } from './rule.ts';
import { buildStory, type Kind, type Turn } from './story.ts';

const dir = process.argv[2] ?? '';
/** Letters of the designs to play, all by default: two halves can run beside each other. */
const only = process.argv[3] ?? '';
const model = MODELS.find((m) => m.name === 'bekko-a25m');
if (model === undefined) throw new Error('no model');
const file = join(dir, 'dl', model.file);
const llama = existsSync(file) ? new Llama(18480 + only.length) : undefined;
const tmp = mkdtempSync(join(tmpdir(), 'story-'));
/** The first pair of seeds served to work the designs out; the second was played once, after they were fixed. */
const seeds = process.argv[4] === 'held' ? [101, 102] : [11, 12];
const stories = seeds.map((seed) => buildStory({ weeks: 26, seed }));
const main = FACTS[1] as ModelFacts;
const other = [FACTS[3], FACTS[4], FACTS[6]] as ModelFacts[];
/** Every ninth turn or so belongs to a stretch on another model. */
const switching = (t: number): ModelFacts =>
  Math.floor(t / 40) % 4 === 3 ? (other[Math.floor(t / 160) % 3] as ModelFacts) : main;
const byRule: Design['limits'] = (m) => limits(m, WRITER, { ratio: 1.05 });

const vectorsOf = async (list: readonly Memory[], story: readonly Turn[]): Promise<Vectors | undefined> => {
  if (llama === undefined) return undefined;
  const asked = [...new Set(story.filter((t) => t.probe !== undefined).map((t) => t.text))];
  const items = await llama.embed(
    list.map((m) => m.text),
    model.dim,
  );
  const q = await llama.embed(asked, model.dim, 64);
  const at = new Map(asked.map((t, n) => [t, n]));
  return {
    dim: model.dim,
    items,
    of: (t) =>
      at.has(t)
        ? q.subarray((at.get(t) as number) * model.dim, ((at.get(t) as number) + 1) * model.dim)
        : undefined,
  };
};
type Way = {
  name: string;
  writer: Design['writer'];
  limits: Design['limits'];
  recall: 'none' | 'text' | 'hybrid';
  share: Share;
  register: boolean;
  items?: number;
  places?: number;
  core?: RegExp;
};
const base = { limits: fixed, recall: 'text', share: 'own', register: false } as const;
const proposed = { ...base, writer: 0.9, limits: byRule, share: 'words', items: 10, places: 5 } as const;
const ways: Way[] = [
  { ...base, name: 'A digest only, no recall, writer 0.9', writer: 0.9, recall: 'none' },
  { ...base, name: 'B as planned, digests by code', writer: 'code' },
  { ...base, name: 'C as planned, writer 0.7', writer: 0.7 },
  { ...base, name: 'C as planned, writer 0.9', writer: 0.9 },
  { ...base, name: 'D C with hybrid recall, 0.9', writer: 0.9, recall: 'hybrid' },
  { ...base, name: 'E C with limits by the rule, 0.9', writer: 0.9, limits: byRule },
  { ...base, name: 'F E with the register in the thread, 0.9', writer: 0.9, limits: byRule, register: true },
  {
    ...base,
    name: 'G E with decisions as rows of the space, 0.9',
    writer: 0.9,
    limits: byRule,
    share: 'decisions',
  },
  {
    ...base,
    name: "H E with the owner's words for the space, 0.9",
    writer: 0.9,
    limits: byRule,
    share: 'words',
  },
  {
    ...base,
    name: "I register and owner's words, 0.9",
    writer: 0.9,
    limits: byRule,
    share: 'words',
    register: true,
  },
  {
    ...base,
    name: 'J H with ten items instead of six, 0.9',
    writer: 0.9,
    limits: byRule,
    share: 'words',
    items: 10,
  },
  {
    ...base,
    name: 'K H with ten items, five kept for decisions, 0.9',
    writer: 0.9,
    limits: byRule,
    share: 'words',
    items: 10,
    places: 5,
  },
  {
    ...base,
    name: 'K the same with the register, 0.9',
    writer: 0.9,
    limits: byRule,
    share: 'words',
    items: 10,
    places: 5,
    register: true,
  },
  {
    ...base,
    name: 'K the same with the register, 0.7',
    writer: 0.7,
    limits: byRule,
    share: 'words',
    items: 10,
    places: 5,
    register: true,
  },
  { ...proposed, name: 'L K with preferences always loaded, 0.9', core: /^preference/ },
  { ...proposed, name: 'M K with decisions always loaded, 0.9', core: /^decision/ },
  { ...proposed, name: 'N K with the newest of all always loaded, 0.9', core: /./ },
  {
    ...base,
    name: "I register and owner's words, 0.7",
    writer: 0.7,
    limits: byRule,
    share: 'words',
    register: true,
  },
  {
    ...base,
    name: "I register and owner's words, digests by code",
    writer: 'code',
    limits: byRule,
    share: 'words',
    register: true,
  },
];
const pct = (v: readonly number[]): string => (100 * mean(v)).toFixed(0);
try {
  if (llama !== undefined)
    await llama.start(file, [
      '--embedding',
      '--pooling',
      model.pooling,
      '-ngl',
      '99',
      '-c',
      '16384',
      '-np',
      '32',
      '-b',
      '4096',
      '-ub',
      '4096',
    ]);
  console.log(
    `questions: ${stories.map((s) => s.filter((t) => t.probe !== undefined).length).join(', ')}; recall ${llama === undefined ? 'text only' : 'with vectors'}`,
  );
  // What `session_search` finds among its first five: the bot's own messages in this space.
  const searched = stories.map((story, n) => {
    const said = story.flatMap((t): Memory[] =>
      [t.text, t.said?.text, ...t.steps.map((s) => s.planted?.text)].flatMap((text) =>
        text === undefined ? [] : [{ text, at: t.at, space: t.space, bot: t.bot, key: '' }],
      ),
    );
    const search = recallFrom(said, join(tmp, `s${n}.db`));
    const found = story.flatMap((t) =>
      t.probe === undefined
        ? []
        : [
            search
              .recall(t.text, t.at, t.bot, t.space)
              .slice(0, 5)
              .some((m) => m.text.includes(t.probe?.value ?? '')),
          ],
    );
    search.close();
    return found;
  });
  console.log(
    '| Design | Right value in front (95 %) | asked | silent, same thread | silent, elsewhere | same thread | other thread, same bot | other bot | decision with its reason | promise | preference | corrected or changed | old value only | one search away | too long | dollars a week |',
  );
  for (const [k, w] of ways.entries()) {
    if (only !== '' && !only.includes(w.name[0] ?? '')) continue;
    const all: Outcome[] = [];
    const reach: number[] = [];
    let dollars = 0;
    let long = 0;
    for (const [n, story] of stories.entries()) {
      const list = memories(story, w.writer, w.share);
      const r =
        w.recall === 'none'
          ? undefined
          : recallFrom(
              list,
              join(tmp, `${k}-${n}.db`),
              w.recall === 'hybrid' ? await vectorsOf(list, story) : undefined,
            );
      const kept =
        r === undefined || w.places === undefined
          ? undefined
          : reserved(list, join(tmp, `r${k}-${n}.db`), w.places)(r.recall);
      const { name, writer, limits: l, register } = w;
      const p = play(story, switching, WRITER, {
        name,
        writer,
        limits: l,
        register,
        caught: writer === 'code' ? 0 : writer,
        ...(w.items === undefined ? {} : { items: w.items }),
        ...(w.core === undefined ? {} : { core: w.core }),
        ...(r === undefined ? {} : { recall: kept?.recall ?? r.recall }),
      });
      for (const [i, o] of p.outcomes.entries()) {
        all.push(o);
        reach.push(o.front || searched[n]?.[i] === true ? 1 : 0);
      }
      dollars += p.dollars / 26 / stories.length;
      long += p.tooLong;
      r?.close();
      kept?.close();
    }
    const of = (f: (o: Outcome) => boolean, g = (o: Outcome): number => +o.front): string =>
      pct(all.filter(f).map(g));
    const kind =
      (...x: Kind[]) =>
      (o: Outcome): boolean =>
        x.includes(o.probe.kind);
    const [lo, hi] = interval(all.map((o) => +o.front));
    console.log(
      `| ${w.name} | ${pct(all.map((o) => +o.front))} (${(100 * lo).toFixed(0)} to ${(100 * hi).toFixed(0)}) | ${of((o) => o.probe.style === 'asked')} | ${of((o) => o.probe.style === 'silent' && o.probe.where === 'same thread')} | ${of((o) => o.probe.style === 'silent' && o.probe.where !== 'same thread')} | ${of((o) => o.probe.where === 'same thread')} | ${of((o) => o.probe.where === 'other thread')} | ${of((o) => o.probe.where === 'other bot')} | ${of(
        (o) => o.probe.reason !== undefined,
        (o) => +(o.front && o.reason),
      )} | ${of(kind('promise_bot', 'promise_owner'))} | ${of(kind('preference'))} | ${of(kind('correction', 'change'))} | ${of(kind('correction', 'change'), (o) => +o.old)} | ${pct(reach)} | ${long} | ${dollars.toFixed(2)} |`,
    );
  }
} finally {
  await llama?.stop();
  rmSync(tmp, { recursive: true, force: true });
}
