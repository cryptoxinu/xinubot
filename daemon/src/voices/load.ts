import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { sha256Hex } from '@xinu/proto/signing';
import { frontOf } from '../bots/front-matter.ts';
import type { Check, HomeView } from '../bots/home-repo.ts';
import { isSlug, isSpace } from '../bots/names.ts';
import { NotPlain, plainDocument } from '../plain-yaml.ts';
import { languageOf } from './language.ts';
import {
  type Antislop,
  type Audiences,
  type Construction,
  type Exemplar,
  type Features,
  type MapRow,
  type PhraseList,
  REGISTERS,
  type Register,
  type Voice,
  type VoiceSet,
} from './types.ts';

export const AUDIENCES = 'owner/audiences.yaml';
export const ANTISLOP = 'owner/voices/_shared/antislop.yaml';
const VOICES = 'owner/voices/';
export const cardPath = (voice: string): string => `${VOICES}${voice}/CARD.md`;
export const correctionsPath = (voice: string): string => `${VOICES}${voice}/corrections.md`;
export const exemplarFolder = (voice: string): string => `${VOICES}${voice}/exemplars`;
export const MOST_CARD = 1500;
const MOST_PATTERN = 400;

/** What is wrong with one of these files, in words for whoever wrote it. */
export class BadVoice extends Error {}
const bad = (why: string): never => {
  throw new BadVoice(why);
};

const FOLDER = [
  join(import.meta.dirname, 'recipes', 'voices'),
  join(import.meta.dirname, '..', '..', '..', 'recipes', 'voices'),
].find((dir) => existsSync(dir));

/** The voices that ship, each file at the path that it has in `home/`. */
export function shippedVoices(folder = FOLDER): ReadonlyMap<string, string> {
  if (folder === undefined) return new Map();
  const read = (...at: string[]): string => readFileSync(join(folder, ...at), 'utf8');
  const voices = readdirSync(folder).filter((name) => existsSync(join(folder, name, 'CARD.md')));
  return new Map([
    [AUDIENCES, read('audiences.yaml')],
    [ANTISLOP, read('_shared', 'antislop.yaml')],
    ...voices.map((v): [string, string] => [cardPath(v), read(v, 'CARD.md')]),
  ]);
}

// -- Reading one file

type Fields = Record<string, unknown>;
const isFields = (v: unknown): v is Fields => typeof v === 'object' && v !== null && !Array.isArray(v);
function fields(v: unknown, what: string, known: readonly string[]): Fields {
  if (!isFields(v)) return bad(`${what} is no list of names and values`);
  const odd = Object.keys(v).find((k) => !known.includes(k));
  return odd === undefined ? v : bad(`${what} has the unknown field "${odd.slice(0, 40)}"`);
}
const list = (v: unknown, what: string): unknown[] => (Array.isArray(v) ? v : bad(`${what} is no list`));
const texts = (v: unknown, what: string): string[] =>
  list(v ?? [], what).map((x) =>
    typeof x === 'string' && x.trim() !== '' ? x : bad(`${what} holds no text`),
  );
const slug = (v: unknown, what: string): string => (isSlug(v) ? v : bad(`${what} is no short name`));
/** `cold_outreach` is one, so a line below is allowed in the middle of these. */
const audienceSlug = (v: unknown, what: string): string =>
  typeof v === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(v) ? v : bad(`${what} is no short name`);
const one = <T extends string>(v: unknown, of: readonly T[], what: string): T =>
  of.includes(v as T) ? (v as T) : bad(`${what} is one of ${of.join(', ')}`);
const yes = (v: unknown, what: string): boolean =>
  typeof v === 'boolean' ? v : one(v, ['yes', 'no'], what) === 'yes';
const count = (v: unknown, what: string): number =>
  Number.isInteger(v) && Number(v) >= 0 && Number(v) <= 100 ? Number(v) : bad(`${what} is no small number`);
const registers = (v: unknown, what: string): { registers?: Register[] } =>
  v === undefined ? {} : { registers: texts(v, what).map((r) => one(r, REGISTERS, what)) };

const yaml = (text: string): unknown => plainDocument(text).doc.toJS() as unknown;

export function audiencesOf(text: string): Audiences {
  const f = fields(yaml(text), 'the file', ['audiences', 'map', 'defaults']);
  const audiences = list(f['audiences'], 'audiences').map((a) => {
    const { slug: name, description, words } = fields(a, 'an audience', ['slug', 'description', 'words']);
    return {
      slug: audienceSlug(name, 'the slug of an audience'),
      description: typeof description === 'string' ? description : '',
      words: texts(words, 'words'),
    };
  });
  const known = new Set(audiences.map((a) => a.slug));
  if (known.size < audiences.length) bad('an audience is there twice');
  const map = list(f['map'], 'map').map((m): MapRow => {
    const r = fields(m, 'a row of map', ['space', 'channel', 'audience', 'voice']);
    const audience = audienceSlug(r['audience'], 'the audience of a row');
    if (!known.has(audience)) bad(`map names the audience "${audience}", which is not in the list`);
    return {
      space: isSpace(r['space']) ? r['space'] : bad('a row of map names no space'),
      channel: r['channel'] === undefined || r['channel'] === '*' ? '*' : slug(r['channel'], 'channel'),
      ...{ audience, voice: slug(r['voice'], 'the voice of a row') },
    };
  });
  const defaults = Object.fromEntries(
    Object.entries(fields(f['defaults'], 'defaults', ['work', 'personal'])).map(([space, voice]) => [
      space,
      slug(voice, 'the voice of a space'),
    ]),
  );
  for (const space of ['work', 'personal'])
    if (defaults[space] === undefined) bad(`defaults names no voice for ${space}`);
  // One voice in two spaces would carry the way of one into the other.
  const home = new Map<string, string>();
  for (const [voice, space] of [
    ...map.map((m): [string, string] => [m.voice, m.space]),
    ...Object.entries(defaults).map(([space, voice]): [string, string] => [voice, space]),
  ]) {
    if ((home.get(voice) ?? space) !== space) bad(`the voice "${voice}" stands in two spaces`);
    home.set(voice, space);
  }
  return { audiences, map, defaults };
}

const FEATURES = [
  ...['sentence_words', 'contractions', 'greeting', 'sign_off', 'exclamations', 'semicolons', 'dashes'],
  ...['ellipses', 'lists', 'emoji', 'end_stop', 'capitals'],
];
export type Card = Pick<Voice, 'name' | 'register' | 'features' | 'banned' | 'body'>;
export function cardOf(text: string): Card {
  const front = fields(frontOf(text), 'the head of the card', ['name', 'register', 'features', 'banned']);
  const f = fields(front['features'], 'features', FEATURES);
  const [least, most, ...rest] = list(f['sentence_words'], 'sentence_words');
  const sentenceWords = [count(least, 'sentence_words'), count(most, 'sentence_words')] as const;
  if (rest.length > 0 || sentenceWords[0] >= sentenceWords[1])
    bad('sentence_words is the least and the most');
  const body = text.replace(/^---\n[\s\S]*?\n---(?:\n|$)/, '').trim();
  if ([...body].length > MOST_CARD) bad(`the text of the card is longer than ${MOST_CARD} characters`);
  const features: Features = {
    sentenceWords,
    contractions: one(f['contractions'], ['always', 'mixed', 'never'], 'contractions'),
    ...{ greeting: texts(f['greeting'], 'greeting'), signOff: texts(f['sign_off'], 'sign_off') },
    exclamations: count(f['exclamations'], 'exclamations'),
    ...{ semicolons: yes(f['semicolons'], 'semicolons'), dashes: yes(f['dashes'], 'dashes') },
    ...{ ellipses: yes(f['ellipses'], 'ellipses'), lists: yes(f['lists'], 'lists') },
    emoji: one(f['emoji'], ['none', 'rare', 'ok'], 'emoji'),
    endStop: one(f['end_stop'], ['always', 'mixed', 'never'], 'end_stop'),
    capitals: one(f['capitals'], ['standard', 'lower'], 'capitals'),
  };
  return {
    name: typeof front['name'] === 'string' ? front['name'] : bad('the card has no name'),
    register: one(front['register'], REGISTERS, 'register'),
    ...{ features, banned: texts(front['banned'], 'banned'), body },
  };
}

export function antislopOf(text: string): Antislop {
  const f = fields(yaml(text), 'the file', ['version', 'lists', 'constructions']);
  const lists = list(f['lists'], 'lists').map((l): PhraseList => {
    const r = fields(l, 'a list', ['id', 'lang', 'registers', 'phrases']);
    return {
      ...{ id: String(r['id']), lang: slug(r['lang'], 'lang') },
      ...registers(r['registers'], 'registers'),
      phrases: texts(r['phrases'], 'phrases'),
    };
  });
  const constructions = list(f['constructions'] ?? [], 'constructions').map((c): Construction => {
    const r = fields(c, 'a construction', ['id', 'lang', 'pattern', 'max', 'registers']);
    const { pattern } = r;
    if (typeof pattern !== 'string' || pattern.length > MOST_PATTERN) return bad('a pattern is no text');
    try {
      return {
        ...{ id: String(r['id']), lang: slug(r['lang'], 'lang'), max: count(r['max'], 'max') },
        ...registers(r['registers'], 'registers'),
        pattern: new RegExp(pattern, 'gu'),
      };
    } catch {
      return bad(`the pattern of "${String(r['id']).slice(0, 40)}" is none`);
    }
  });
  return { version: count(f['version'], 'version'), lists, constructions };
}

const EXEMPLAR = /^owner\/voices\/([^/]+)\/exemplars\/([^/]+)\/[^/]+\.md$/;
export function exemplarOf(path: string, text: string): Exemplar {
  const [, , task = bad('an exemplar lies in the folder of its task')] = EXEMPLAR.exec(path) ?? [];
  const f = fields(frontOf(text), 'the head of an exemplar', [
    ...['channel', 'audience', 'source', 'date', 'language'],
  ]);
  const body = text.replace(/^---\n[\s\S]*?\n---(?:\n|$)/, '').trim();
  if (body === '') bad('an exemplar without a text');
  return {
    ...{ id: path, task, channel: slug(f['channel'], 'channel') },
    audience:
      f['audience'] === undefined || f['audience'] === null ? null : audienceSlug(f['audience'], 'audience'),
    source: one(f['source'], ['owner_written', 'owner_approved'], 'source'),
    ...{ date: typeof f['date'] === 'string' ? f['date'] : '', text: body },
    language: typeof f['language'] === 'string' ? f['language'] : (languageOf(body) ?? 'en'),
  };
}

const why = (e: unknown): string => {
  if (e instanceof NotPlain || e instanceof BadVoice) return e.message;
  throw e;
};
/** For `HomeRepo.addCheck`: a file that could not be used is not taken in. */
const checkWith =
  (read: (path: string, text: string) => unknown): Check =>
  (path, text) => {
    try {
      read(path, text);
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: `${path}: ${why(e)}` };
    }
  };
export const CHECKS: readonly [string, Check][] = [
  [AUDIENCES, checkWith((_, text) => audiencesOf(text))],
  [ANTISLOP, checkWith((_, text) => antislopOf(text))],
  [`${VOICES}*/CARD.md`, checkWith((_, text) => cardOf(text))],
  [`${VOICES}*/exemplars/*/*.md`, checkWith(exemplarOf)],
];

// -- All of them together

export interface Wrong {
  path: string;
  why: string;
}
/**
 * The voices as they are in force: a file in `home/` counts before the one that ships at the same path. A bad file keeps
 * the last good one in use, and `wrong` says so.
 */
export function readVoices(
  view: Pick<HomeView, 'read' | 'list'> | null,
  shipped: ReadonlyMap<string, string>,
  last: VoiceSet | null = null,
): { set: VoiceSet; wrong: Wrong[] } {
  const wrong: Wrong[] = [];
  const own = new Set(view?.list('owner/voices') ?? []);
  function take<T>(path: string, read: (text: string) => T, before: T | undefined): T {
    const text = view?.read(path) ?? null;
    try {
      if (text !== null) return read(text);
    } catch (e) {
      wrong.push({ path, why: why(e) });
      if (before !== undefined) return before;
    }
    const ours = shipped.get(path);
    return ours === undefined ? bad(`${path} is not there`) : read(ours);
  }
  const antislop = take(ANTISLOP, antislopOf, last?.antislop);
  const names = new Set(
    [...own, ...shipped.keys()].flatMap((p) => /^owner\/voices\/([^/]+)\/CARD\.md$/.exec(p)?.[1] ?? []),
  );
  const cards = new Map<string, Card>();
  for (const name of [...names].sort()) {
    try {
      cards.set(name, take<Card>(cardPath(name), cardOf, last?.voices.get(name)));
    } catch (e) {
      // A voice of the owner's own whose first card is bad is no voice yet.
      if (!(e instanceof BadVoice)) throw e;
    }
  }
  const audiences = take(
    AUDIENCES,
    (text) => {
      const read = audiencesOf(text);
      const named = [...read.map.map((m) => m.voice), ...Object.values(read.defaults)];
      const missing = named.find((v) => !cards.has(v));
      return missing === undefined ? read : bad(`there is no voice "${missing}"`);
    },
    last?.audiences,
  );
  const spaceOf = new Map([
    ...audiences.map.map((m): [string, string] => [m.voice, m.space]),
    ...Object.entries(audiences.defaults).map(([space, voice]): [string, string] => [voice, space]),
  ]);
  const voices = [...cards].map(([name, card]): [string, Voice] => {
    const corrections = (view?.read(correctionsPath(name)) ?? '').trim();
    const exemplars = [...own]
      .filter((p) => EXEMPLAR.exec(p)?.[1] === name)
      .flatMap((path): Exemplar[] => {
        try {
          return [exemplarOf(path, view?.read(path) ?? '')];
        } catch (e) {
          wrong.push({ path, why: why(e) });
          return [];
        }
      });
    const { name: title, register, features, banned, body } = card;
    const parts = JSON.stringify([title, register, features, banned, body, corrections, exemplars]);
    return [
      name,
      {
        ...{ slug: name, name: title, space: spaceOf.get(name) ?? null, register, features, banned, body },
        ...{ corrections, exemplars, version: Number.parseInt(sha256Hex(parts).slice(0, 12), 16) },
      },
    ];
  });
  return { set: { audiences, voices: new Map(voices), antislop }, wrong };
}
