import { withIsoDays } from '../dates.ts';
import { type Ledger, factOf } from '../ledger.ts';
import { type Stems, isStop } from '../retrieve/stems.ts';
import {
  PREDICATES,
  amountsIn,
  nameOf,
  predicateOf,
  secondOf,
  spoken,
  spokenToOwner,
} from '../predicates.ts';
import { HIDDEN, holds, plain } from '../tombstones.ts';
import type { Fact, Reader } from '../types.ts';

/** What a bot may be shown in a chat: in force, in a scope that it reads, known to it and not forgotten. */
const MINE = `f.valid_to IS NULL AND f.scope IN ('owner', ?, ?, ?) AND f.id NOT IN (${HIDDEN})
    AND (f.known_to IS NULL OR EXISTS (SELECT 1 FROM json_each(f.known_to) WHERE value = ?))`;
interface Where {
  bot: string;
  space: string;
  threadId: string;
}
const whoIs = ({ bot, space, threadId }: Where): string[] => [
  ...[`space:${space}`, `bot:${bot}@${space}`, `thread:${threadId}`, bot],
];
/** Those of these rows that a bot may be shown, once each and as they are now. All that a model reads goes through it. */
export function shownTo(r: Reader, ctx: Where, rows: readonly Fact[]): Fact[] {
  const ids = [...new Set(rows.map((f) => f.id))];
  const mine = r
    .prepare(`SELECT f.* FROM facts f WHERE f.id IN (SELECT value FROM json_each(?)) AND ${MINE}`)
    .all([JSON.stringify(ids), ...whoIs(ctx)])
    .map(factOf);
  return ids.flatMap((id) => mine.find((f) => f.id === id) ?? []);
}

/** The rows that the last blocks of a thread showed and that nobody had forgotten, the newest block first. */
export function recalled(r: Reader, ledger: Ledger, threadId: string, blocks: number): Fact[] {
  const rows = r
    .prepare(
      `SELECT DISTINCT i.value ->> 'ref' AS id FROM (SELECT l.items FROM recall_log l JOIN runs r ON r.id = l.run_id
         WHERE r.thread_id = ? AND l.gated = 0 ORDER BY l.created_at DESC, l.rowid DESC LIMIT ${blocks}) l,
         json_each(l.items) i WHERE i.value ->> 'ref' GLOB 'fct_*' AND i.value ->> 'ref' NOT IN (${HIDDEN})`,
    )
    .all([threadId]);
  return rows.flatMap((x) => inForce(ledger.read(r, String(x['id']))));
}
const inForce = (f: Fact | null): Fact[] => (f === null || f.validTo !== null ? [] : [f]);

/** The rows kept from the messages of the owner just before this one, or from the last ones. `since`: a time. */
export function justKept(
  r: Reader,
  threadId: string,
  before: string | null,
  messages: number,
  ledger: Ledger,
  since = 0,
): Fact[] {
  return r
    .prepare(
      `SELECT f.id FROM facts f WHERE f.valid_to IS NULL AND f.id NOT IN (${HIDDEN}) AND f.source_msg IN (
         SELECT id FROM messages WHERE thread_id = ?1 AND role = 'owner'
           AND (?2 IS NULL OR n < (SELECT n FROM messages WHERE id = ?2)) AND created_at >= ?3
         ORDER BY n DESC LIMIT ?4) ORDER BY f.n DESC LIMIT 10`,
    )
    .all([threadId, before, since, messages])
    .flatMap((x) => inForce(ledger.read(r, String(x['id']))));
}

const FILLER = new Set(
  `that this it them what i said told you about from your memory please just the a an and to of is was my me be have all
  no yes ok okay know should you can could may would like keep us between for also forget erase delete remove
  tell everyone everybody others only take out notes want none business`.split(/\s+/),
);

/**
 * The rows that a sentence such as "forget that" or "only you" is about: those it names, else those just kept, else
 * those just shown. Whoever asks acts only on exactly one.
 */
export function pointedAt(
  r: Reader,
  ledger: Ledger,
  o: { threadId: string; before: string; rest: string },
): Fact[] {
  const kept = justKept(r, o.threadId, o.before, 1, ledger);
  const shown = recalled(r, ledger, o.threadId, 2);
  const all = [...new Map([...kept, ...shown].map((f) => [f.id, f])).values()];
  const today = ledger.today(r);
  const words = (plain(withIsoDays(o.rest, today)).match(/[\p{L}\p{N}-]+/gu) ?? []).filter(
    (w) => !FILLER.has(w),
  );
  if (words.length === 0) return kept.length > 0 ? kept : shown;
  const scored = all.map((f) => {
    const text = plain(withIsoDays(`${f.subject} ${spoken(f.predicate)} ${f.value}`, today));
    return { f, n: words.filter((w) => holds(text, w)).length };
  });
  const best = Math.max(0, ...scored.map((s) => s.n));
  return best === 0 ? [] : scored.filter((s) => s.n === best).map((s) => s.f);
}

const NEAR = 8;
/** Rows that this bot may know and that the owner's words touch, by a word of theirs or by the kind of thing they name. */
export function near(r: Reader, ctx: Where, text: string, stems: Stems): Fact[] {
  const words = (plain(text).match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !FILLER.has(w) && !isStop(w));
  const terms = [...new Set(stems.of([words.join(' ')])[0])].slice(0, MOST_TERMS).map((w) => `"${w}"`);
  const who = whoIs(ctx);
  const said =
    terms.length === 0
      ? []
      : r
          .prepare(
            `SELECT f.* FROM (SELECT rowid AS code, rank FROM recall_fts WHERE recall_fts MATCH ? AND rowid % 2 = 0
               ORDER BY rank LIMIT 100) x JOIN facts f ON f.n * 2 = x.code WHERE ${MINE} ORDER BY x.rank LIMIT ${NEAR}`,
          )
          .all([terms.join(' OR '), ...who]);
  const kinds = stems.predicates(text).flatMap((kind) =>
    r
      .prepare(
        `SELECT f.* FROM facts f WHERE f.space = ? AND f.predicate >= ? COLLATE NOCASE
           AND f.predicate < ? COLLATE NOCASE AND ${MINE} ORDER BY f.n DESC LIMIT ${NEAR}`,
      )
      .all([ctx.space, kind, `${kind}0`, ...who]),
  );
  const own = r
    .prepare(
      `SELECT f.* FROM facts f WHERE f.subject = 'owner' COLLATE NOCASE AND ${MINE}
         AND lower(f.predicate) IN (SELECT value FROM json_each(?)) ORDER BY f.n DESC LIMIT ${NEAR}`,
    )
    .all([...who, JSON.stringify(ONE_VALUE)]);
  return [...said, ...kinds, ...own].map(factOf);
}
/** Where the owner lives and works, and the like: what one sentence in any language can change. */
const ONE_VALUE = PREDICATES.filter((p) => !p.many).map((p) => p.slug);
const MOST_TERMS = 30;

/** Rows of a space that the words of a request name, the best first, wherever they were said. */
export function speaksOf(
  r: Reader,
  ctx: { bot: string; space: string; threadId: string },
  text: string,
  stems: Stems,
): Fact[] {
  const words = (plain(text).match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !FILLER.has(w) && !isStop(w));
  const terms = [...new Set(stems.of([words.join(' ')])[0])].map((w) => `"${w}"`);
  if (terms.length === 0) return [];
  const rows = r
    .prepare(
      `SELECT f.* FROM (SELECT rowid AS code, rank FROM recall_fts WHERE recall_fts MATCH ? AND rowid % 2 = 0
         ORDER BY rank LIMIT 200) x JOIN facts f ON f.n * 2 = x.code
       WHERE f.valid_to IS NULL AND f.scope IN (?, ?, ?) AND f.id NOT IN (${HIDDEN}) ORDER BY x.rank LIMIT 20`,
    )
    .all([
      terms.join(' OR '),
      ...[`space:${ctx.space}`, `bot:${ctx.bot}@${ctx.space}`, `thread:${ctx.threadId}`],
    ])
    .map(factOf);
  const scored = rows.map((f) => {
    const said = plain(`${f.subject} ${spoken(f.predicate)} ${f.value}`);
    return { f, n: words.filter((w) => holds(said, w)).length };
  });
  const best = Math.max(1, ...scored.map((s) => s.n));
  return scored.filter((s) => s.n === best).map((s) => s.f);
}

/**
 * The same of rows that the bot of this chat may not know: the owner sees that there is one, and not what it says, as
 * the card stands in the chat.
 */
export function choicesOf(rows: readonly Fact[], bot: string): Record<string, string> {
  const mine = rows.filter((f) => isOf(f, bot));
  const others = rows.filter((f) => !mine.includes(f));
  return {
    ...namesOf(mine),
    ...Object.fromEntries(
      others.map((f, i) => [
        `${kindOf(f)}, known to another bot${others.length > 1 ? ` (${i + 1})` : ''}`,
        f.id,
      ]),
    ),
  };
}
// A qualifier may itself be what the other bot alone knows, such as the name of a medicine.
const kindOf = (f: Fact): string => spokenToOwner(predicateOf(f.predicate)?.slug ?? 'fact');
const isOf = (f: Fact, bot: string): boolean => f.knownTo === null || f.knownTo.includes(bot);
/** What a row is about, as people say it: "ramipril", "the allergy to nuts", "Otto's €300". */
function thingOf(f: Fact): string {
  const kind = predicateOf(f.predicate)?.slug;
  const own = f.subject === 'owner' ? '' : `${f.subject}'s `;
  const second = secondOf(f.predicate).replaceAll('_', ' ');
  const isSum = amountsIn(f.value).length > 0;
  if (kind === 'debt' && second !== '')
    return `${own}${second[0]?.toUpperCase() ?? ''}${second.slice(1)}'s ${f.value}`;
  const name = (isSum && second !== '' ? second : nameOf(f.value)).slice(0, 60);
  if (kind === 'allergic_to') return `${own === '' ? 'the ' : own}allergy to ${name}`;
  // "The therapist Ines Okoro".
  if (kind === 'doctor')
    return `${own === '' ? 'the ' : own}${second === '' ? 'doctor' : second} ${f.value.slice(0, 60)}`;
  if (kind === 'medication' || kind === 'condition')
    return amountsIn(name).length > 0 ? `${own}${spoken(f.predicate)}, ${name}` : `${own}${name}`;
  return `${own}${spokenToOwner(f.predicate)}, ${f.value.slice(0, 60)}`;
}
/**
 * What each of these rows is called on a button of this chat, with its row. Of one that the bot here may not know it says
 * only what kind of thing it is.
 */
export function thingsOf(
  rows: readonly Fact[],
  bot: string,
): { thing: string; row: Fact; isKnown: boolean }[] {
  const named = rows.map((row) => {
    const isKnown = isOf(row, bot);
    return {
      thing: isKnown ? thingOf(row) : `the ${kindOf(row)} known to another bot`,
      row,
      isKnown,
    };
  });
  return named.map((x, i) => {
    if (named.filter((y) => y.thing === x.thing).length === 1) return x;
    return {
      ...x,
      thing:
        x.isKnown && !x.thing.includes(x.row.value) ? `${x.thing}, ${x.row.value}` : `${x.thing} (${i + 1})`,
    };
  });
}
/** A row in a few words, as an option on a card. Two that read the same get their day. */
export function namesOf(rows: readonly Fact[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of rows) {
    const name =
      `${f.subject === 'owner' ? '' : `${f.subject}: `}${spokenToOwner(f.predicate)}, ${f.value}`.slice(
        0,
        90,
      );
    out[name in out ? `${name} (${f.id.slice(-4)})` : name] = f.id;
  }
  return out;
}
