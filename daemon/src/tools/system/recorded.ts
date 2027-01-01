import type { Json, JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { type Answered, Recorded } from '../../systems/asks.ts';
import { keyOf } from '../../systems/kit.ts';
import { type Draft, type Step, isStart } from '../../systems/manifest.ts';
import type { GivenFile, StepInput } from '../../systems/result.ts';
import type { Beside } from '../../systems/runner.ts';

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const refuse = (what: string): never => {
  throw new XinuError('invalid_argument', what, { field: 'files' });
};
const listIn = (v: Json | undefined, what: string): JsonObject[] => {
  if (v === undefined) return [];
  return Array.isArray(v) && v.every(isObject) ? v : refuse(`${what} is a list of objects`);
};
const mapIn = (v: Json | undefined, what: string): JsonObject =>
  v === undefined ? {} : isObject(v) ? v : refuse(`${what} is an object`);
const textIn = (v: Json | undefined, what: string): string =>
  typeof v === 'string' ? v : refuse(`${what} is a text`);

/** Which file holds what a trial of this step is given beside its pages. */
export const givenPath = ({ name }: Pick<Step, 'name'>): string => `tests/${name}.given.json`;

/** What the bot wrote down for a trial: nothing of it is fetched, and nothing of the owner's is needed for it. */
export interface RecordedGiven {
  answers: Recorded;
  given: { beside: Beside; input: Pick<StepInput, 'trackers' | 'folders' | 'feeds' | 'event'> };
}

/** `{"answers": [{use, path, body?, type?, gives: {status?, type?, text}}]}` */
function answersIn(v: JsonObject, path: string): Map<string, Answered> {
  return new Map(
    listIn(v['answers'], `${path}: "answers"`).map((x) => {
      const what = `${path}: an answer is {use, path, body?, type?, gives: {status?, type?, text}}, and its`;
      const { body } = x;
      const text = body === undefined || typeof body === 'string' ? body : JSON.stringify(body);
      const asked = {
        ...{ use: textIn(x['use'], `${what} "use"`), path: textIn(x['path'], `${what} "path"`) },
        ...(text === undefined
          ? {}
          : { body: text, type: textIn(x['type'] ?? 'application/json', `${what} "type"`) }),
      };
      const gives = mapIn(x['gives'], `${what} "gives"`);
      const { status = 200 } = gives;
      if (typeof status !== 'number') return refuse(`${what} "status" is a number`);
      const answer: Answered = {
        ...{ status, type: textIn(gives['type'] ?? 'application/json', `${what} "gives.type"`) },
        bytes: Buffer.from(textIn(gives['text'], `${what} "gives.text"`)),
      };
      return [keyOf(asked), answer] as const;
    }),
  );
}

/** `[{name, text}]`, laid below this folder as the daemon lays real ones. */
function filesIn(v: Json | undefined, folder: string, what: string): [Beside, GivenFile[]] {
  const all = listIn(v, what).map((x, i) => {
    const name = textIn(x['name'], `${what}: "name"`);
    const ending = /\.[a-z0-9]{1,8}$/i.exec(name)?.[0].toLowerCase() ?? '';
    return { path: `${folder}/${i + 1}${ending}`, name, text: textIn(x['text'], `${what}: "text"`) };
  });
  return [
    Object.fromEntries(all.map((x) => [x.path, x.text])),
    all.map(({ path, name }) => ({ path, name })),
  ];
}

/** `isWhole`: this file stands in the place of everything, so what is not in it is refused by its name. */
export function recordedGiven(
  v: JsonObject,
  path: string,
  { system }: Draft,
  step: Step,
  { isWhole }: { isWhole: boolean },
): RecordedGiven {
  const beside: Record<string, string | Buffer> = {};
  const input: RecordedGiven['given']['input'] = {};
  const { trackers = [], folders = [] } = system.reads ?? {};
  if (trackers.length > 0 && isWhole) {
    const all = mapIn(v['trackers'], `${path}: "trackers"`);
    input.trackers = {};
    for (const name of trackers) {
      const rows = listIn(all[name] ?? refuse(`${path} has no rows for ${name} in "trackers"`), path);
      input.trackers[name] = `in/trackers/${name}.json`;
      beside[`in/trackers/${name}.json`] = JSON.stringify({ total: rows.length, rows });
    }
  }
  if (folders.length > 0 && isWhole) {
    const all = mapIn(v['folders'], `${path}: "folders"`);
    input.folders = {};
    for (const id of folders) {
      input.folders[id] = `in/folders/${id}`;
      for (const [name, text] of Object.entries(mapIn(all[id], `${path}: "folders" of ${id}`))) {
        if (!/^[^/\\]+(?:\/[^/\\]+)*$/.test(name) || name.split('/').includes('..'))
          refuse(`${path}: ${name} is no path in a folder`);
        beside[`in/folders/${id}/${name}`] = textIn(text, `${path}: ${name}`);
      }
    }
  }
  const { feeds = [] } = system;
  if (feeds.length > 0 && (isWhole || v['feeds'] !== undefined)) {
    const all = mapIn(v['feeds'], `${path}: "feeds"`);
    input.feeds = {};
    for (const feed of feeds) {
      const [files, given] = filesIn(all[feed], `in/feeds/${feed}`, `${path}: "feeds" of ${feed}`);
      Object.assign(beside, files);
      input.feeds[feed] = given;
    }
  }
  if (isStart(step.trigger) && (isWhole || v['event'] !== undefined)) {
    const event = mapIn(v['event'], `${path}: "event"`);
    const [files, given] = filesIn(event['files'], 'in/event', `${path}: "event.files"`);
    Object.assign(beside, files);
    const { gone } = event;
    input.event = {
      ...{ kind: step.trigger.kind, files: given },
      ...(Array.isArray(gone) ? { gone: gone.map((x) => textIn(x, `${path}: "event.gone"`)) } : {}),
    };
  }
  const answers = new Recorded({ uses: system.uses ?? [], from: path, known: answersIn(v, path) });
  return { answers, given: { beside, input } };
}

/** What stands in that file of a draft. One without it is given what lies there now, and no answer. */
export function givenFor(draft: Draft, step: Step): RecordedGiven {
  const path = givenPath(step);
  const text = draft.files[path];
  return recordedGiven(text === undefined ? {} : objectIn(text, path), path, draft, step, { isWhole: false });
}
export function objectIn(text: string, path: string): JsonObject {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return refuse(`${path} is no JSON`);
  }
  return isObject(v) ? v : refuse(`${path} is no object`);
}
