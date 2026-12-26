import type { JsonObject, Labels } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { type Importer, textOf } from '../bots/import/registry.ts';
import type { ProposalQueue, Proposals } from '../bots/proposals.ts';
import { isSpace } from '../bots/names.ts';
import { XinuError } from '../errors.ts';
import { Files } from '../gateway/files.ts';
import { hasBlock, withoutFile } from '../memory/purge/files.ts';
import { digests } from '../memory/tombstones.ts';
import type { Reader } from '../engine/rows.ts';
import type { Clock } from '../ports.ts';
import type { BlobStore, Store, Tx } from '../store/index.ts';
import type { VoiceBook } from './book.ts';
import { MOST_WORDS, alike, cutTo, ownOf } from './exemplars.ts';
import { type Sample, samplesIn } from './exports.ts';
import { languageOf } from './language.ts';
import { plain, wordsOf } from './normalise.ts';
import { ours } from './ours.ts';
import { sampleSource } from './ports.ts';
import { resolveVoice } from './resolve.ts';
import { shapeOf } from './tasks.ts';
import type { Account, Channel, Exemplar, Voice } from './types.ts';

/** A voice has seen enough of the owner with so many (contracts, section 11). */
export const FULL = 8;
const MOST_BYTES = 20_000_000;
/** Of an account: the messages of the last year, and no more than so many (L20, rule 19). */
const YEAR = 365 * 86_400_000;
const MOST_SAMPLES = 500;
const LEAST_WORDS = 3;

export interface SampleBatch {
  space: string;
  channel: Channel;
  audience: string;
  items: Sample[];
}
export interface ImportReport {
  voice: string;
  read: number;
  /** The ids of those that wait for the owner's yes. */
  offered: string[];
  proposalId?: string;
  /** Conversations that are never proposed, and are kept for the review. */
  heldOut: string[];
  left: { automatic: number; forgotten: number; same: number; short: number; more: number };
}
export type Offered = Omit<Exemplar, 'source'>;
export interface ExemplarChange {
  voice: string;
  items: Offered[];
}

export interface SampleParts {
  clock: Clock;
  store: () => Store;
  blobs: () => BlobStore;
  book: VoiceBook;
  proposals: () => Proposals;
}

const AUTOMATIC =
  /\b(?:out of (?:the )?office|automatic(?:ally)? (?:reply|generated|sent)|auto-?reply|do not reply to this|unsubscribe|this is an automated)\b/i;

/** Begins a mail that somebody else wrote. */
const BELOW =
  /^-- ?$|^_{5,}$|^-{3,} ?\p{L}+ (?:message|nachricht)|^sent from my |^from: .+@|^begin forwarded message ?:|^anfang der weitergeleiteten /iu;
const WROTE =
  /^(?:on|am|el|le|il|op|em|a|no) .{5,200}(?:wrote|schrieb|escribió|a écrit|ha scritto|schreef|escreveu)(?: .{1,80})? ?:$/i;
/** Two fields of a mail, one below the other, as Outlook quotes one without any mark. */
const [SENDER, FIELD] = [
  /^\*?(?:from|von|de|da|van) ?:\*? ?\S/i,
  /^\*?(?:sent|date|to|subject|gesendet|datum|an|betreff|enviado|enviada|fecha|data|para|asunto|assunto|envoyé|à|objet|inviato|oggetto|verzonden|aan|onderwerp) ?:\*? ?\S/i,
];
function isBelow(lines: readonly string[], i: number): boolean {
  const [here = '', next = '', third = ''] = lines.slice(i, i + 3).map((l) => l.trim());
  // A long "On … wrote:" is broken into lines by the program that sends it, and has a date in it.
  const broken =
    /\d/.test(here) && [`${here} ${next}`, `${here} ${next} ${third}`].some((l) => WROTE.test(l));
  return BELOW.test(here) || WROTE.test(here) || broken || (SENDER.test(here) && FIELD.test(next));
}
/** Of a message only what was written for it: no quotes, no block below the name. */
export function ownWords(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const end = lines.findIndex((_, at) => isBelow(lines, at));
  const kept = (end < 0 ? lines : lines.slice(0, end)).filter((l) => !l.startsWith('>'));
  // A block without a mark in front: lines at the end with a number, an address or a link in them.
  while (kept.length > 1 && /^\s*$|@\S+\.\w|https?:|www\.|\+?\d[\d ().-]{7,}\s*$/.test(kept.at(-1) ?? ''))
    kept.pop();
  return kept
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
/** One conversation in four, the same ones at every import. */
export const isHeldOut = (conversation: string): boolean =>
  Number.parseInt(sha256Hex(`held:${conversation}`).slice(0, 8), 16) % 4 === 0;

/** The voice for these people in this space. Null: only the neutral one, which learns from nobody. */
function voiceOf(r: Reader, o: SampleParts, b: Omit<SampleBatch, 'items'>): Voice | null {
  const set = o.book.voices(r);
  const to = [{ kind: 'to' as const, handle: '', audience: b.audience, knownBy: 'confirmed' as const }];
  const { voice, reason } = resolveVoice({ space: b.space, overrides: [], set }, b.channel, to);
  return reason === 'neutral' ? null : (set.voices.get(voice) ?? null);
}

/** Offers messages that the owner wrote as exemplars of the voice for those people. No model reads them. */
export function importSamples(t: Tx, o: SampleParts, b: SampleBatch): ImportReport {
  if (!o.book.voices(t).audiences.audiences.some((a) => a.slug === b.audience))
    throw new XinuError('invalid_argument', 'there is no such audience', { field: 'audience' });
  const voice = voiceOf(t, o, b);
  if (voice === null)
    throw new XinuError('invalid_argument', 'this space has no voice for these people', {
      field: 'audience',
    });

  const { slug } = voice;
  const left = { automatic: 0, forgotten: 0, same: 0, short: 0, more: 0 };
  const heldOut = new Set<string>();
  const forgotten = goneFrom(t);
  const isOurs = ours(t, b.space);
  const open = openFor(t, slug);
  const there: { text: string }[] = [...voice.exemplars, ...(open?.items ?? [])];
  const shape = shapeOf(b.channel);
  const found: Offered[] = [];
  for (const i of [...b.items].sort((x, y) => y.at - x.at)) {
    if (AUTOMATIC.test(i.text)) left.automatic++;
    else if (isHeldOut(i.conversation)) heldOut.add(i.conversation);
    else {
      const text = cutTo(t.clean(ownWords(i.text), null), MOST_WORDS);
      if (wordsOf(text).length < LEAST_WORDS) left.short++;
      else if (forgotten(text)) left.forgotten++;
      // A text of a model that the owner once let go out unchanged comes back here as theirs.
      else if (isOurs(text) || [...there, ...found].some((e) => alike(e.text, text))) left.same++;
      else
        found.push({
          ...{
            id: `ex-${sha256Hex(plain(text)).slice(0, 16)}`,
            text,
            channel: b.channel,
            audience: b.audience,
          },
          ...{ task: i.reply ? shape.reply : shape.first, language: languageOf(text) ?? 'en' },
          date: new Date(i.at).toISOString().slice(0, 10),
        });
    }
  }
  const room = Math.max(0, FULL - ownOf(voice).length - (open?.items.length ?? 0));
  const chosen = spread(found, room);
  left.more = found.length - chosen.length;
  const report = {
    voice: slug,
    read: b.items.length,
    offered: chosen.map((c) => c.id),
    heldOut: [...heldOut],
    left,
  };
  if (chosen.length === 0) return report;
  // Everything that is offered for a voice stands in one row.
  if (open !== null) o.proposals().lapse(t, open.id);
  const items = [...(open?.items ?? []), ...chosen];
  return {
    ...report,
    proposalId: o.proposals().queue(t, exemplarRow(voice.name, { voice: slug, items }, b.space)),
  };
}

/** From each task and each length in turn, the newest first. */
function spread(items: readonly Offered[], most: number): Offered[] {
  const size = (e: Offered): number => Math.min(2, Math.floor(wordsOf(e.text).length / 25));
  const groups = Object.values(Object.groupBy(items, (e) => `${e.task} ${size(e)}`)).map((g) => [
    ...(g ?? []),
  ]);
  const chosen: Offered[] = [];
  while (chosen.length < most && groups.some((g) => g.length > 0))
    for (const g of groups) {
      const next = g.shift();
      if (next !== undefined && chosen.length < most) chosen.push(next);
    }
  return chosen;
}

function exemplarRow(
  name: string,
  change: ExemplarChange,
  space: string,
): Parameters<ProposalQueue['queue']>[1] {
  const labels: Labels = {
    spaces: [space],
    private: true,
    untrusted: false,
    privateSources: [`voice:${change.voice}`],
  };
  return {
    ...{ kind: 'exemplar', target: `owner/voices/${change.voice}/exemplars` },
    diff: change.items.map((i) => `${i.id} (${i.task}, ${i.date})\n${i.text}\n`).join('\n'),
    // It waits in the list alone, for whenever the owner looks at the voice.
    ...{ spaces: [], origin: 'owner', tainted: false, labels, source: { voice: change.voice, space } },
    change: change as unknown as JsonObject,
    oneLine: `${change.items.length} of your own messages for the voice "${name}"`,
  };
}
function openFor(t: Tx, voice: string): { id: string; items: Offered[] } | null {
  const row = t
    .prepare(
      `SELECT id, change FROM proposals WHERE kind = 'exemplar' AND state = 'open' AND change ->> 'voice' = ?
       ORDER BY id DESC LIMIT 1`,
    )
    .get([voice]);
  if (row === undefined) return null;
  return { id: String(row['id']), items: (JSON.parse(String(row['change'])) as ExemplarChange).items };
}
/** Whether a text is one that the owner has had forgotten. */
function goneFrom(t: Tx): (text: string) => boolean {
  const named = (...names: string[]): Set<string> =>
    new Set(
      t
        .prepare(
          `SELECT DISTINCT d.value FROM tombstones t, json_each(?) n, json_each(t.match, '$.' || n.value) d`,
        )
        .all([JSON.stringify(names)])
        .map((r) => String(r['value'])),
    );
  // A purge names the lines that it took out of a file of `home/`, and an example is such a file.
  const of = (kind: 'line' | 'block', name: string): string[] =>
    [...named(name)].map((x) => withoutFile(x, kind));
  const all = new Set([...named('valueDigests'), ...of('line', 'lines')]);
  const blocks = new Set(of('block', 'blocks'));
  const digest = digests(t);
  return (text) =>
    (all.size > 0 &&
      [text, ...text.split('\n')].some((part) => part.trim() !== '' && all.has(digest(part)))) ||
    hasBlock(text, digest, blocks);
}
interface SampleInput {
  space: string;
  channel: string;
  audience: string;
  text?: string;
  blob?: string;
  from?: string;
}
const KEYS = ['space', 'channel', 'audience', 'text', 'blob', 'from'];
function inputOf(body: JsonObject): SampleInput {
  const wrong = (field: string): never => {
    throw new XinuError('invalid_argument', `${field} is missing or wrong`, { field });
  };
  if (Object.keys(body).some((k) => !KEYS.includes(k))) wrong('input');
  const { space, text, blob } = body;
  if (!isSpace(space)) return wrong('space');
  for (const field of ['channel', 'audience']) if (typeof body[field] !== 'string') wrong(field);
  if ((text === undefined) === (blob === undefined)) wrong('text');
  if (blob !== undefined && !(typeof blob === 'string' && /^[0-9a-f]{64}$/.test(blob))) wrong('blob');
  if (text !== undefined && !(typeof text === 'string' && text.trim() !== '')) wrong('text');
  if (body['from'] !== undefined && typeof body['from'] !== 'string') wrong('from');
  return body as unknown as SampleInput;
}

/** `{ space, account }`: the owner's own messages in an account that is connected. Null for any other form. */
function accountIn(r: Reader, body: JsonObject): Account | null {
  const { space, account } = body;
  if (account === undefined) return null;
  if (!isSpace(space) || typeof account !== 'string' || Object.keys(body).length !== 2)
    throw new XinuError('invalid_argument', 'an account is read with its space alone', { field: 'input' });
  const row = r
    .prepare(
      "SELECT id, kind, label FROM accounts WHERE id = ? AND space = ? AND state = 'ok' AND paused = 0",
    )
    .get([account, space]);
  if (row === undefined)
    throw new XinuError('not_found', 'there is no such account in this space that can be read now');
  return { id: account, kind: String(row['kind']), label: String(row['label']) };
}
/** What an account gives, for each audience that the owner has confirmed there. No model reads it. */
async function fromAccount(o: SampleParts, account: Account): Promise<JsonObject> {
  const source = sampleSource(account.kind);
  if (source === null) throw new XinuError('unsupported', 'this version reads no messages of yours there');
  const batches = await source(account, { since: o.clock.now() - YEAR, limit: MOST_SAMPLES });
  const reports = o.store().tx((t) =>
    batches.map((b): JsonObject => {
      const { audience, items } = b;
      // The voice for people whom this space has no voice for is nobody's, so nothing is learned for it.
      if (voiceOf(t, o, b) === null) return { audience, read: items.length, offered: [], noVoice: true };
      return { audience, ...importSamples(t, o, b) };
    }),
  );
  return { account: account.id, batches: reports };
}

/** Text that the owner pastes, an exported file of what they have written, or an account of theirs (rule 18). */
export const samplesImporter = (o: SampleParts): Importer => ({
  kind: 'samples',
  check(r, body, deviceId) {
    if (accountIn(r, body) !== null) return;
    const { blob, audience } = inputOf(body);
    if (!o.book.voices(r).audiences.audiences.some((a) => a.slug === audience))
      throw new XinuError('invalid_argument', 'there is no such audience', { field: 'audience' });
    const files = new Files({ store: o.store(), r, deviceId, now: o.clock.now() });
    if (blob !== undefined && files.held(blob) === null)
      throw new XinuError('not_found', 'no such file', { field: 'blob' });
  },
  async start(body, job) {
    const account = o.store().readTx((r) => accountIn(r, body));
    if (account !== null) return job.report(await fromAccount(o, account), 'ready');
    const { space, channel, audience, text, blob = '', from } = inputOf(body);
    const given = text ?? (await textOf(o.blobs(), blob, MOST_BYTES));
    const items = samplesIn(given, { channel, now: o.clock.now(), ...(from === undefined ? {} : { from }) });
    const report = o.store().tx((t) => importSamples(t, o, { space, channel, audience, items }));
    job.report({ ...report }, 'ready');
  },
});
