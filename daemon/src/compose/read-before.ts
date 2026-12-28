import type { Json, JsonObject, Labels } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { BlobStore } from '../store/index.ts';
import { isObject } from '../store/tx.ts';
import type { StoredCall } from '../tools/stored.ts';

/** A page or a mail that the bot read in this conversation, as a value may be from it. */
export interface ReadBefore {
  /** What it is, for the owner. */
  name: string;
  text: string;
  labels: Labels;
}
type Blobs = Pick<BlobStore, 'readNow'>;

/** Of a conversation, the newest calls. */
const MOST_CALLS = 300;
/** What a site or a mail says stands between two lines of ours with a mark that it cannot know. */
const SAID =
  /^\[([^\n]*?) ?([a-f0-9]{12}): untrusted text of (the site|a mail)[^\n]*\]\n([\s\S]*?)\n\[end \2\]$/gm;
/** What writes a whole file out of the words of a model. */
const WRITES: Readonly<Record<string, readonly string[]>> = {
  ...{ files_write: ['write'], doc: ['create'], sheet: ['create'], document: ['deliver'] },
};

function* callsIn(
  r: Reader,
  blobs: Blobs,
  threadId: string,
): Generator<{ tool: string; operation: string; text: string; labels: Labels }> {
  const steps = r
    .prepare(
      `SELECT s.tool, s.result_blob FROM steps s JOIN runs r ON r.id = s.run_id
       WHERE r.thread_id = ? AND s.kind = 'tool' AND s.result_blob IS NOT NULL ORDER BY s.rowid DESC LIMIT ?`,
    )
    .all([threadId, MOST_CALLS]);
  const words = new TextDecoder();
  for (const s of steps) {
    const bytes = blobs.readNow(String(s['result_blob']));
    if (bytes === null) continue;
    const { call, result } = JSON.parse(words.decode(bytes)) as StoredCall;
    if (result === undefined || result.isError) continue;
    // A long result was shortened for the model. Its whole lies beside it.
    const whole = result.full === undefined ? null : blobs.readNow(result.full);
    yield {
      // `tool_call` calls others by their names, and those stand in what was stored.
      tool: call.name === '' ? String(s['tool']) : call.name,
      ...{ operation: call.operation, labels: result.labels },
      text:
        whole === null
          ? result.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n')
          : words.decode(whole),
    };
  }
}

/** The facts stand first, on a line of their own. */
function factsOf(text: string): JsonObject {
  try {
    const facts = JSON.parse(text.split('\n', 1)[0] ?? '') as Json;
    return isObject(facts) ? facts : {};
  } catch {
    return {};
  }
}
const listed = (one: Json | undefined, more: Json | undefined): JsonObject[] =>
  [one, ...(Array.isArray(more) ? more : [])].filter(isObject);

/** The address of a page by the mark that the bot cites it with. One of the browser stands alone. */
function pageOf(facts: JsonObject, mark: string): string | null {
  const url = listed(undefined, facts['pages']).find((p) => p['ref'] === mark)?.['url'] ?? facts['url'];
  return typeof url === 'string' ? url : null;
}
/** `Anna <anna@example.com>, "The offer"`, as the mail says it itself. */
function mailOf(facts: JsonObject, id: string): string {
  const mail = listed(facts['mail'], facts['mails']).find(
    (m) => isObject(m['ref']) && m['ref']['messageId'] === id,
  );
  const [from, subject] = [mail?.['from'], mail?.['subject']];
  return [
    ...(typeof from === 'string' ? [`The mail from ${from}`] : ['A mail']),
    ...(typeof subject === 'string' && subject !== '' ? [`"${subject}"`] : []),
  ].join(', ');
}

/**
 * The page or the mail with this name in which the words stand, the newest first. `ref`: the address of a page or the mark
 * that it is cited with, or the id of a mail.
 */
export function readBefore(
  r: Reader,
  blobs: Blobs,
  o: { threadId: string; ref: string; holds: (text: string) => boolean },
): ReadBefore | null {
  for (const { text, labels } of callsIn(r, blobs, o.threadId)) {
    if (!text.includes(o.ref)) continue;
    const facts = factsOf(text);
    for (const [, what = '', , of, said = ''] of text.matchAll(SAID)) {
      const mark = what.split(' ').at(-1) ?? '';
      const url = of === 'the site' ? pageOf(facts, mark) : null;
      if ((o.ref !== mark && o.ref !== url) || !o.holds(said)) continue;
      return { name: url === null ? mailOf(facts, mark) : `The page ${url}`, text: said, labels };
    }
  }
  return null;
}

/** Whether a bot wrote this file here out of its own words. Such a file proves nothing that stands in it. */
export function isOwnWork(r: Reader, blobs: Blobs, threadId: string, sha256: string): boolean {
  for (const { tool, operation, text } of callsIn(r, blobs, threadId))
    if (WRITES[tool]?.includes(operation) === true && text.includes(sha256)) return true;
  return false;
}
