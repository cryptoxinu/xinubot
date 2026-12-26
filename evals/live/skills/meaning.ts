/**
 * Whether a bot finds a skill that is worded differently: by words alone, and with the model of meaning that ships.
 *
 *   node evals/live/skills/meaning.ts                 the sentences of daemon/test/fixtures/skills
 *   node evals/live/skills/meaning.ts --set <file>    a set that its writer keeps: {everyday, skills, shipped}
 *
 * It runs on GitHub's Linux, fetches the pinned files, and needs no key. It prints numbers and none of the sentences.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { systemClock } from '../../../daemon/src/clock.ts';
import { XinuError } from '../../../daemon/src/errors.ts';
import type { Logger } from '../../../daemon/src/log.ts';
import { Meanings } from '../../../daemon/src/memory/embed/meanings.ts';
import { OneQuestion } from '../../../daemon/src/memory/embed/one-question.ts';
import type { Embedder } from '../../../daemon/src/memory/types.ts';
import { builtinSkills } from '../../../daemon/src/skills/disk-source.ts';
import { EVERYDAY } from '../../../daemon/src/skills/everyday.ts';
import { type Findable, findSkills } from '../../../daemon/src/skills/find.ts';
import { listed } from '../../../daemon/src/skills/listed.ts';
import { type Similar, nearness, textsOf } from '../../../daemon/src/skills/similar.ts';
import { ROOT, isMain } from '../../../tools/src/lib.ts';
import { realEmbedder } from '../../memory/embedder.ts';
import { fetchEmbedder } from './fetch-embedder.ts';

/** What an error is, without its message. */
export const kindOf = (e: unknown): string =>
  e instanceof XinuError ? e.code : e instanceof Error ? e.name : 'an unexpected error';

/** A sentence, and the skill that is meant, or null when none is. */
export type Meant = readonly [say: string, want: string | null];
export interface Part {
  name: string;
  skills: readonly Findable[];
  said: readonly Meant[];
}
export interface Result {
  meant: number;
  /** The right one is among those that are named; it is named first. */
  named: number;
  first: number;
  /** Others are named, and the right one is not. */
  wrong: number;
  none: number;
  /** Nothing is named where nothing is meant. */
  quiet: number;
}
export type Finds = (say: string, skills: readonly Findable[]) => Promise<string[]> | string[];

export const byWords: Finds = (say, skills) => findSkills(say, skills).map((f) => f.name);
/** As the daemon does it for a message. `took`: how long the question about the meaning lasted. */
export const byMeaning =
  (similar: Similar, took: (ms: number, isThere: boolean) => void = () => undefined): Finds =>
  async (say, skills) => {
    const from = performance.now();
    const failed = (e: unknown): never => {
      throw e;
    };
    const near = await nearness({ similar, clock: systemClock, failed }, say, skills);
    took(performance.now() - from, near !== null);
    return findSkills(say, skills, near).map((f) => f.name);
  };

export async function resultOf({ skills, said }: Part, finds: Finds): Promise<Result> {
  const got: { want: string | null; names: string[] }[] = [];
  for (const [say, want] of said) got.push({ want, names: await finds(say, skills) });
  const meant = got.filter((g) => g.want !== null);
  const none = got.filter((g) => g.want === null);
  const has = (g: { want: string | null; names: string[] }): boolean => g.names.includes(g.want ?? '');
  return {
    ...{ meant: meant.length, none: none.length },
    named: meant.filter(has).length,
    first: meant.filter((g) => g.names[0] === g.want).length,
    wrong: meant.filter((g) => g.names.length > 0 && !has(g)).length,
    quiet: none.filter((g) => g.names.length === 0).length,
  };
}

interface Unseen {
  name: string;
  title: string;
  description: string;
  when: string;
  notFor?: string[];
  body: string;
  says: string[];
  near: string[];
}
const FILES = join(ROOT, 'daemon', 'test', 'fixtures', 'skills');
const read = <T>(file: string): T => JSON.parse(readFileSync(file, 'utf8')) as T;
const findable = (s: Omit<Unseen, 'says' | 'near'>): Findable => {
  const { name, title, description, when, notFor = [], body } = s;
  return { name, about: { title, description, when: [when], notFor, body } };
};
const shipped = async (): Promise<Findable[]> =>
  (await builtinSkills().list()).filter((s) => s.off !== true && s.onlyByName !== true);

/** The sentences that everybody sees. */
export async function ownParts(): Promise<Part[]> {
  const ours = await shipped();
  const taught = read<Unseen[]>(join(FILES, 'taught.json')).map(findable);
  const all = [...taught, ...ours];
  const said = (file: string): Meant[] =>
    read<{ say: string; find: string | null }[]>(join(FILES, file)).map((s) => [s.say, s.find]);
  const unseen = (file: string): Part => {
    const them = read<Unseen[]>(join(FILES, file));
    const names = new Set(them.map((s) => s.name));
    return {
      name: file,
      skills: [...them.map(findable), ...taught.filter((s) => !names.has(s.name)), ...ours],
      said: them.flatMap((s): Meant[] => [
        ...s.says.map((say): Meant => [say, s.name]),
        ...s.near.map((say): Meant => [say, null]),
      ]),
    };
  };
  const everyday = read<string[]>(join(FILES, 'everyday.json')).map((say): Meant => [say, null]);
  return [
    { name: 'tuned.json', skills: all, said: said('tuned.json') },
    { name: 'held-out.json', skills: all, said: said('held-out.json') },
    unseen('unseen-tuned.json'),
    unseen('unseen-tuned-2.json'),
    unseen('unseen-tuned-3.json'),
    { name: 'shipped-tuned.json', skills: all, said: said('shipped-tuned.json') },
    unseen('unseen-held-out.json'),
    { name: 'everyday.json', skills: all, said: everyday },
  ];
}

export interface KeptSet {
  everyday: string[];
  skills: { name: string; line: string; when: string; notFor: string[]; means: string[]; near: string[] }[];
  shipped: Record<string, string[]>;
}
/** Each skill of the set is read by the loader itself, as one of the owner's own with its `task.json`. */
export async function partsOf(set: KeptSet): Promise<Part[]> {
  const own = set.skills.map(({ name, line, when, notFor }) => {
    const files = {
      'SKILL.md': `---\nname: ${name}\ndescription: ${JSON.stringify(line)}\n---\n${line}\n`,
      'task.json': JSON.stringify({ v: 1, name, title: name.replaceAll('-', ' '), when, notFor }),
    };
    return listed(new Map(Object.entries(files).map(([k, v]) => [k, Buffer.from(v)])), {
      ...{ origin: 'bot', source: 'bot', key: 'skill:bot/primary', folder: name, trusted: true },
    });
  });
  const ours = await shipped();
  const all = [...own, ...ours];
  const none = (said: readonly string[]): Meant[] => said.map((say) => [say, null]);
  const ofOurs = Object.entries(set.shipped).flatMap(([n, said]) => said.map((say): Meant => [say, n]));
  return [
    { name: 'everyday, ours alone', skills: ours, said: none(set.everyday) },
    { name: 'everyday', skills: all, said: none(set.everyday) },
    {
      name: 'means one',
      skills: all,
      said: set.skills.flatMap((s) => s.means.map((m): Meant => [m, s.name])),
    },
    { name: 'only sounds like one', skills: all, said: none(set.skills.flatMap((s) => s.near)) },
    { name: 'means one of ours', skills: all, said: ofOurs },
  ];
}

const sorted = (all: readonly number[]): number[] => [...all].sort((a, b) => a - b);
const at = (all: readonly number[], share: number): string =>
  (sorted(all)[Math.floor(all.length * share)] ?? 0).toFixed(1);
const row = (r: Result): string =>
  [
    ...(r.meant === 0 ? [] : [`named ${r.named} of ${r.meant}, first ${r.first}, wrong ${r.wrong}`]),
    ...(r.none === 0 ? [] : [`quiet ${r.quiet} of ${r.none}`]),
  ].join('; ');

/** The part of memory that answers, over the program itself, with all that these skills say. */
export async function ready(embedder: Embedder, parts: readonly Part[]): Promise<Meanings> {
  const question = new OneQuestion({ clock: systemClock, embedder: () => embedder });
  // The kind of the error alone: its message could quote a sentence of a kept set.
  const log = (): Logger =>
    ({ error: (what: string, e: unknown) => console.error(what, kindOf(e)) }) as unknown as Logger;
  const similar = new Meanings({ clock: systemClock, log, embedder: () => embedder, question });
  similar.know([...new Set(parts.flatMap((p) => textsOf(p.skills)))], {
    soon: false,
    talk: EVERYDAY,
  });
  const from = performance.now();
  similar.woken();
  while (similar.missing > 0) await new Promise((go) => setTimeout(go, 20));
  console.log(`${similar.size} sentences made in ${(performance.now() - from).toFixed(0)} ms`);
  return similar;
}

async function main(file: string | undefined): Promise<void> {
  const parts = file === undefined ? await ownParts() : await partsOf(read<KeptSet>(file));
  const clean: (() => unknown)[] = [];
  const t = { after: (fn: unknown) => void clean.push(fn as () => unknown) };
  try {
    const real = await realEmbedder(t, await fetchEmbedder());
    const signal = new AbortController().signal;
    const embedder: Embedder = { embed: (texts) => real.embed(texts), wake: () => undefined, model: 1 };
    const similar = await ready(embedder, parts);
    const all: number[] = [];
    let late = 0;
    const finds = byMeaning(similar, (ms, isThere) => {
      all.push(ms);
      late += Number(!isThere);
    });
    for (const p of parts) {
      console.log(`${p.name}\n  words alone:  ${row(await resultOf(p, byWords))}`);
      console.log(`  with meaning: ${row(await resultOf(p, finds))}`);
    }
    // What a message pays when recall has asked for the same words, as it does in every turn.
    const more: number[] = [];
    for (const p of parts)
      for (const [say] of p.said.slice(0, 40)) {
        await similar.near(say, [], signal);
        await byMeaning(similar, (ms) => more.push(ms))(say, p.skills);
      }
    console.log(
      `the vector of the message and the comparison: median ${at(all, 0.5)} ms, p95 ${at(all, 0.95)} ms`,
    );
    console.log(`nothing in time, so by words alone: ${late} of ${all.length}`);
    console.log(
      `beside recall, which makes the vector anyway: median ${at(more, 0.5)} ms, p95 ${at(more, 0.95)} ms`,
    );
  } finally {
    for (const fn of clean.reverse()) await fn();
  }
}

if (isMain(import.meta.url)) {
  const { values } = parseArgs({ options: { set: { type: 'string' } } });
  await main(values.set);
}
