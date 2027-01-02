import type {
  MessageBlock,
  VaultField,
  VaultHint,
  VaultKnown,
  VaultPutBackResult,
  VaultSealItem,
  VaultSealed,
} from '@xinu/proto';
import { defineFaultPoints, faultAt } from '../engine/fault.ts';
import { XinuError } from '../errors.ts';
import type { Helper } from '../helper/client.ts';
import { idMaker } from '../ids.ts';
import type { Logger } from '../log.ts';
import { sitesIn } from '../policy/named-sites.ts';
import type { Clock } from '../ports.ts';
import { put } from '../redact/edits.ts';
import { placeholder } from '../redact/patterns.ts';
import type { SqlDriver, Store } from '../store/index.ts';
import { checkPaper } from './asks.ts';
import { type TextRange, standIn } from './chip.ts';
import { type Gathered, type Place, LONGER, brandOf, isMore, valueOf } from './gather.ts';
import { type Outline, type SealedItem, type Take, knownFor, shownAs } from './items.ts';
import { FILE_FIELD, KINDS } from './kinds.ts';
import { sealsFor } from './rekey.ts';
import { atMost, isAddress, isStrong } from './text.ts';

/*
 * What goes to the helper of the Mac and comes back: values on their way in, and the owner's words on their way out. A
 * value lives as long as the call that brings it.
 */

export interface SealingOptions {
  helper: () => Helper | null;
  store: () => Store;
  clock: Clock;
  log: () => Logger;
}
/** Whose words they are, and the operation that brings them. */
export interface SealFor {
  op: string;
  space: string;
  thread: string;
}
/** How a value stands in one message. */
type MessageWords = readonly string[];
interface Seal {
  /** Any program could have written it, so nothing in it is compared with what the vault holds. */
  isFile?: boolean;
  /** For each thing, how its value stands in other messages: the words of each of them. */
  elsewhere?: readonly (readonly MessageWords[])[];
  /** Messages and cards whose items these cannot be, as each of them names an item once. */
  apart?: readonly string[];
}
/** A sealed thing without its place. `elsewhere`: the words of the other messages, sealed for each of them. */
export type Sealed = Omit<SealedItem, 'at'> & { elsewhere?: string[] };

const MAX_FIELD_BYTES = 65_536;
/** One call to the helper: so many things, and so much text, that it stays well below the longest line. */
const MOST_ITEMS = 50;
const MOST_CHARS = 1024 * 1024;
const MOST_PLACES = 1000;
/** So many other messages in one call. A value that stands in more of them takes more calls (LC-36). */
const MOST_OTHERS = 199;
const LONGEST_TITLE = 200;
const SLOW_MS = 200;
/** How far back the thread is looked through for the site it is about. */
const MESSAGES_BACK = 20;
const CODE = placeholder('one_time_code');

FAULT: defineFaultPoints('intake', ['intake.before_seal', 'intake.after_seal']);

export class Sealing {
  readonly #o: SealingOptions;
  readonly #count = { sealed: 0, failed: 0, putBack: 0, forgotten: 0 };

  constructor(o: SealingOptions) {
    this.#o = o;
  }

  get counts(): Readonly<Record<'sealed' | 'failed' | 'putBack' | 'forgotten', number>> {
    return this.#count;
  }

  /** Hands the values to the helper and forgets them. Without its answer nothing goes on (rule 10). */
  async seal(
    input: SealFor,
    blocks: readonly MessageBlock[],
    texts: readonly string[],
    groups: readonly Gathered[],
    o: Seal = {},
  ): Promise<{ sealed: Sealed[]; stamp: string | null }> {
    if (groups.length === 0) return { sealed: [], stamp: '' };
    const newId = idMaker(this.#o.clock);
    const { outlines, known, stamp } = this.#o.store().readTx((r) => {
      const sites = { here: sitesHere(blocks, groups), before: lastSite(r, input.thread) };
      const asSaid = { here: sitesHere(asTyped(blocks), groups), before: undefined };
      const outlines = groups.map((g): Outline => {
        const own = outlineOf(g, texts, sites);
        if (g.isTheirs !== true) return own;
        const theirSite = outlineOf(g, texts, asSaid).site;
        const titleSaid = g.titleSaid || (theirSite === undefined ? '' : siteName(theirSite));
        return { ...own, titleSaid, ...(theirSite === undefined ? {} : { theirSite }) };
      });
      if (o.isFile === true) return { outlines, known: [], stamp: null };
      return knownFor(r, input.space, outlines, o.apart);
    });
    const others = groups.map((_, i) => [...inParts(o.elsewhere?.[i] ?? [], MOST_OTHERS)]);
    const parts = groups.map((g, i): VaultSealItem =>
      sealItem(g, texts, {
        ...{ item: newId('itm'), title: outlines[i]?.title ?? '', known: known[i] ?? [] },
        elsewhere: others[i]?.[0],
      }),
    );
    FAULT: await faultAt('intake.before_seal');
    const answers = await this.#ask(
      input,
      parts,
      others.map((o) => o.slice(1)),
    );
    FAULT: await faultAt('intake.after_seal');
    const sealed = answers.map((a, i): Sealed => {
      const [g, o] = [groups[i], outlines[i]];
      if (g === undefined || o === undefined) throw unavailable();
      return {
        ...o,
        ...{ item: a.item, version: a.version, how: a.how, by: g.by, said: a.said },
        hint: { ...o.hint, ...(a.ending === undefined ? {} : { ending: a.ending }) },
        fields: parts[i]?.fields.map(({ name, secret }) => ({ name, secret })) ?? [],
        ...(g.person === undefined ? {} : { person: g.person }),
        ...(a.envelope === undefined ? {} : { envelope: a.envelope }),
        ...(a.elsewhere === undefined ? {} : { elsewhere: a.elsewhere }),
        ...(a.hostWrap === undefined ? {} : { hostWrap: a.hostWrap }),
      };
    });
    return { sealed, stamp };
  }

  /** `more`: of each thing, the words of the other messages that its own call has no room for. */
  async #ask(
    input: SealFor,
    parts: readonly VaultSealItem[],
    more: readonly (readonly MessageWords[][])[],
  ): Promise<VaultSealed[]> {
    const { clock, log } = this.#o;
    const helper = this.#o.helper();
    const from = clock.elapsed();
    const sealed: VaultSealed[] = [];
    try {
      if (helper === null) throw unavailable();
      await checkPaper(this.#o.store(), helper, clock);
      for (const items of inParts(parts, MOST_ITEMS)) {
        const ownerPub = this.#o.store().readTx(sealsFor);
        const answer = await helper.call('vault.seal', {
          ...{ op: input.op, space: input.space, items },
          ...(ownerPub === undefined ? {} : { ownerPub }),
        });
        sealed.push(...answer.items);
        if (answer.items.length !== items.length) throw unavailable();
      }
      if (new Set(sealed.map((s) => s.item)).size !== sealed.length) throw unavailable();
      for (const [i, s] of sealed.entries()) {
        const said = [...(s.elsewhere ?? [])];
        for (const words of more[i] ?? []) {
          const answer = await helper.call('vault.seal_more', {
            item: s.item,
            version: s.version,
            elsewhere: words.map((w) => [...w]),
          });
          if (answer.elsewhere.length !== words.length) throw unavailable();
          said.push(...answer.elsewhere);
        }
        if (said.length > 0) sealed[i] = { ...s, elsewhere: said };
      }
    } catch (e) {
      this.#count.failed += 1;
      log().error('vault.seal_failed', e);
      await this.#drop(sealed);
      if (e instanceof XinuError && e.code === 'invalid_argument') throw e;
      throw unavailable();
    }
    this.#count.sealed += sealed.length;
    const ms = Math.round(clock.elapsed() - from);
    if (ms > SLOW_MS) log().info('vault.seal_slow', { ms });
    return sealed;
  }

  /** The message as it is stored: each value and what joins it is one stand-in. */
  rewrite(
    blocks: readonly MessageBlock[],
    texts: readonly string[],
    groups: readonly Gathered[],
    sealed: readonly Sealed[],
    gone: readonly Place[] = [],
    /** Of a file: the stand-ins that are in it already. */
    there?: ReadonlySet<string>,
  ): { blocks: MessageBlock[]; items: (Sealed & SealedItem)[] } {
    const names = this.#o.store().readTx((r) =>
      sealed.map((s) => {
        const { title, hint } = shownAs(r, s as SealedItem);
        return standIn(s.kind, title, hint);
      }),
    );
    if (there !== undefined) names.splice(0, names.length, ...onlyOnce(names, there));
    const at = new Map<string, SealedItem['at']>();
    const out = blocks.map((b, block): MessageBlock => {
      if (b.type !== 'text') return b;
      const puts = [
        ...groups.flatMap((g, i) =>
          g.places
            .filter((p) => p.block === block)
            .map(({ start, end }) => ({ start, end, text: names[i] ?? '', item: sealed[i]?.item })),
        ),
        ...gone
          .filter((p) => p.block === block)
          .map(({ start, end }) => ({ start, end, text: CODE, item: undefined })),
      ].sort((a, b) => a.start - b.start);
      if (puts.length === 0) return b;
      const done = put(texts[block] ?? '', puts, b.ranges ?? []);
      const ranges = done.places.flatMap((p, i): TextRange[] => {
        const item = puts[i]?.item;
        if (item === undefined) return [];
        const range: TextRange = { ...p, kind: 'vault', item };
        if (!at.has(item)) at.set(item, { blockIndex: block, range });
        return [range];
      });
      const all = [...done.ranges, ...ranges].sort((x, y) => x.start - y.start);
      return { ...b, text: done.text, ...(all.length === 0 ? {} : { ranges: all }) };
    });
    const items = sealed.map((s): Sealed & SealedItem => {
      const first = at.get(s.item);
      if (first === undefined) throw unavailable();
      return { ...s, at: first };
    });
    return { blocks: out, items };
  }

  /** The transaction did not commit: what the helper holds for "Put back" goes. */
  undo(taken: { items: readonly { item: string; how: string }[] } | undefined): Promise<void> {
    return this.#drop(taken?.items ?? []);
  }

  /** Only of new items: an item that was there keeps what an earlier message may still put back. */
  async #drop(items: readonly { item: string; how: string }[]): Promise<void> {
    for (const { item, how } of items) if (how === 'new') await this.#forget(item);
  }

  /** The owner's own words, once more, for the message they came from. */
  async putBack(op: string, take: Take): Promise<string[]> {
    const helper = this.#o.helper();
    const { envelope, said, hostWrap } = take;
    const ask = async (): Promise<VaultPutBackResult> => {
      if (helper === null) throw unavailable();
      return helper.call('vault.put_back', {
        ...{ op, envelope, said },
        ...(hostWrap === undefined ? {} : { hostWrap }),
      });
    };
    const answer = await ask().catch((e: unknown) => {
      if (e instanceof XinuError && e.code === 'needs_device') throw new XinuError('needs_device', take.late);
      this.#o.log().error('vault.put_back_failed', e);
      throw new XinuError(
        'vault_unavailable',
        'The vault on your Mac does not answer. Check that the Mac is on, then tap again.',
      );
    });
    this.#count.putBack += 1;
    return answer.said;
  }

  countForgotten(): void {
    this.#count.forgotten += 1;
  }
  /** Of a value that was never written. The helper holds nothing of it for longer than 10 minutes. */
  async #forget(item: string): Promise<void> {
    try {
      await this.#o.helper()?.call('vault.forget', { item });
    } catch (e) {
      this.#o.log().error('vault.forget_failed', e, { item });
    }
  }
}

const unavailable = (): XinuError =>
  new XinuError(
    'vault_unavailable',
    'The vault on your Mac does not answer, so this waits on your device. Check that the Mac is on.',
  );

/** A file has no ranges, so each stand-in in it is a text of its own: `[vault: Code (2)]`. */
function onlyOnce(names: readonly string[], there: ReadonlySet<string>): string[] {
  const taken = new Set(there);
  return names.map((name) => {
    let own = name;
    for (let n = 2; taken.has(own); n++) own = `${name.slice(0, -1)} (${n})]`;
    taken.add(own);
    return own;
  });
}

/** The fields of a thing with their values, the one that makes it what it is first. */
function valuesOf(g: Gathered, texts: readonly string[]): VaultField[] {
  const { secret, plain: open, ending } = KINDS[g.kind];
  const names = [...new Set(g.fields.map((f) => f.name))];
  const order = [...secret, LONGER, ...open, FILE_FIELD];
  names.sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return names.map((name) => {
    const parts = g.fields.filter((f) => f.name === name);
    const value = parts
      .map((p) => valueOf(g.kind, name, texts[p.block]?.slice(p.start, p.end) ?? ''))
      .join('\n');
    if (Buffer.byteLength(value) > MAX_FIELD_BYTES)
      throw new XinuError(
        'invalid_argument',
        'One thing in the vault can have at most 64 KB. Send it in smaller parts.',
        {
          maxBytes: MAX_FIELD_BYTES,
        },
      );
    // A name that is made like a password may be one, so it is shown to nobody.
    const isSecret =
      secret.includes(name) ||
      name === LONGER ||
      name === FILE_FIELD ||
      isMore(name) ||
      (name === 'user' && isStrong(value) && !isAddress(value));
    return { name, secret: isSecret, value, ...(name === ending ? { ending: true } : {}) };
  });
}

const SHORTEST_WITH_ENDING = 8;
/** A site as a name: `example.com` of `https://www.example.com`. */
const siteName = (origin: string): string => (URL.parse(origin)?.host ?? '').replace(/^www\./, '');

/** What a list and a model may know of the thing, worked out here because it needs the value. */
function outlineOf(
  g: Gathered,
  texts: readonly string[],
  sites: { here: readonly string[]; before: string | undefined },
): Outline {
  const fields = valuesOf(g, texts);
  const open = fields.filter((f) => !f.secret);
  const plainFields = Object.fromEntries(open.map((f) => [f.name, atMost(f.value, 320)]));
  const number = fields.find((f) => f.name === 'number')?.value ?? '';
  const brand = g.kind === 'card' ? brandOf(number) : undefined;
  const { user } = plainFields;
  const isEnding = fields.some((f) => f.ending === true) && number.length >= SHORTEST_WITH_ENDING;
  const hint: VaultHint = {
    ...(user === undefined ? {} : { user }),
    ...(brand === undefined ? {} : { brand }),
    ...(isEnding ? { ending: number.slice(-4) } : {}),
    ...(g.isDoubtful === true ? { doubtful: true } : {}),
    ...(g.edge === undefined ? {} : { edge: g.edge }),
  };
  // A code has the site that the owner typed beside it in a form. For one in a message none is guessed.
  const typedSite = g.kind === 'code' && g.by === 'owner' ? g.site : undefined;
  const site =
    g.kind === 'login' || g.kind === 'membership' ? (g.site ?? siteFor(g.title, sites)) : typedSite;
  return {
    ...{ kind: g.kind, hint, plain: plainFields },
    title: g.title !== '' ? g.title : site !== undefined ? siteName(site) : (brand ?? ''),
    ...(g.corrects === undefined ? {} : { corrects: g.corrects }),
    ...(g.isTheirs === true ? { isTheirs: true } : {}),
    ...(g.whose === undefined ? {} : { whose: g.whose }),
    ...(site === undefined ? {} : { site, isSiteSaid: site === g.site || sites.here.includes(site) }),
  };
}

/** The site of this message that the name says, or its only one; else the last one of the thread, if the name allows. */
function siteFor(
  title: string,
  { here, before }: { here: readonly string[]; before: string | undefined },
): string | undefined {
  const isNamed = (site: string): boolean => isSameName(title, siteName(site));
  const found = here.find(isNamed) ?? (here.length === 1 ? here[0] : undefined);
  if (found !== undefined || before === undefined) return found;
  return title === '' || isNamed(before) ? before : undefined;
}
/** The sites in the words of a message that stay. A value can have the form of one. */
function sitesHere(blocks: readonly MessageBlock[], groups: readonly Gathered[]): string[] {
  const sites = blocks.flatMap((b, block) => {
    if (b.type !== 'text') return [];
    const blank = groups
      .flatMap((g) => g.places)
      .filter((p) => p.block === block)
      .reduce((t, p) => t.slice(0, p.start) + ' '.repeat(p.end - p.start) + t.slice(p.end), b.text);
    return [...sitesIn({ ...b, text: blank })];
  });
  return [...new Set(sites)];
}
/** The same words as if nobody had copied them: a mail that names a site names it, whoever wrote it. */
const asTyped = (blocks: readonly MessageBlock[]): MessageBlock[] =>
  blocks.map((b) => {
    if (b.type !== 'text') return b;
    // A stand-in names no site.
    const ranges = (b.ranges ?? []).filter((r) => r.kind === 'vault');
    return { type: 'text', text: b.text, inputKind: 'typed', ...(ranges.length === 0 ? {} : { ranges }) };
  });
const isSameName = (title: string, host: string): boolean =>
  host
    .split('.')
    .slice(0, -1)
    .includes(title.toLowerCase().replace(/[^a-z\d]+/g, ''));

function sealItem(
  g: Gathered,
  texts: readonly string[],
  {
    item,
    title,
    known,
    elsewhere = [],
  }: {
    item: string;
    title: string;
    known: VaultKnown[];
    elsewhere?: readonly MessageWords[] | undefined;
  },
): VaultSealItem {
  const said = g.places.map((p) => texts[p.block]?.slice(p.start, p.end) ?? '');
  if (said.length > MOST_PLACES)
    throw new XinuError('invalid_argument', 'The same value stands here too often to save. Send it once.');
  // Bound into the seal, so that a device can tell what it opens from what it is called here (VK-15).
  const name = atMost(title === '' ? KINDS[g.kind].title : title, LONGEST_TITLE);
  return {
    ...{ item, kind: g.kind, title: name, fields: valuesOf(g, texts), said, known },
    ...(g.isHeld === true ? { held: true } : {}),
    ...(elsewhere.length === 0 ? {} : { elsewhere: elsewhere.map((w) => [...w]) }),
  };
}

/** A long list, in parts that each fit into a line of the channel. */
export function* inParts<T>(list: readonly T[], most: number): Generator<T[]> {
  let call: T[] = [];
  let chars = 0;
  for (const p of list) {
    const n = JSON.stringify(p).length;
    if (call.length > 0 && (call.length === most || chars + n > MOST_CHARS)) {
      yield call;
      [call, chars] = [[], 0];
    }
    call.push(p);
    chars += n;
  }
  if (call.length > 0) yield call;
}

/** The site that the owner named last in this thread. */
function lastSite(r: Pick<SqlDriver, 'prepare'>, thread: string): string | undefined {
  for (const m of r
    .prepare(
      `SELECT blocks FROM messages m WHERE thread_id = ? AND source = 'owner'
         AND NOT EXISTS (SELECT 1 FROM devices d WHERE d.id = m.device_id AND d.is_owners = 0)
       ORDER BY n DESC LIMIT ?`,
    )
    .all([thread, MESSAGES_BACK])) {
    const sites = (JSON.parse(String(m['blocks'])) as MessageBlock[]).flatMap((b) => [...sitesIn(b)]);
    const last = sites.at(-1);
    if (last !== undefined) return last;
  }
  return undefined;
}
