import type { MessageBlock } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { saidIn } from '../../runtime/history.ts';
import { messageParts } from '../../runtime/input.ts';
import { sentencesOf } from './sent-on.ts';

/** What the owner has allowed a bot to be told: with an order in their own words, and with a yes on a card (R-543). */
export interface Allowed {
  /** Their messages of that chat in which they send that bot to work. What such a one names, the bot may be told. */
  orders: string[];
  /** The facts that a card has told of which they allowed. */
  facts: ReadonlySet<string>;
}

/** What the owner has typed or spoken in a message, and nothing that was pasted, quoted, attached or shown to them. */
export const wordsOfOwner = (blocks: unknown): string =>
  saidIn(messageParts(JSON.parse(String(blocks)) as MessageBlock[]))
    .flatMap(({ by, text }) => (by === 'owner' ? [text] : []))
    .join('\n');

const start = '(?<!\\p{L})';
const end = '(?!\\p{L})';
const any = (words: string): RegExp => new RegExp(`${start}(?:${words})${end}`, 'iu');
const NOT = any(`not|never|no|nothing|nobody|cannot|without|(?:do|does|did|must|should|ca|wo|need)n['’]t`);
/** In these languages it can stand behind the verb: "Sag ihm nichts davon". */
const NOT_ELSEWHERE = any(
  'nicht|nie|niemals|kein\\p{L}*|nichts|ohne|pas|jamais|sans|ne|sin|nunca|jamás|non|senza|mai|não|sem|niet|niets|nooit|geen|zonder',
);
/** What one does with something that another is to know of. */
const TELL = any(
  `tell\\p{L}*|told|say\\p{L}*|said|mention\\p{L}*|know\\p{L}*|hear\\p{L}*|learn\\p{L}*|shar(?:e|ing)|reveal\\p{L}*|giv(?:e|ing) away|let on|bring up|includ(?:e|ing)|erwähn\\p{L}*|erzähl\\p{L}*|sag\\p{L}*|wissen|erfahr\\p{L}*|verrat\\p{L}*|dire|dis|dites|parle[rz]?|sache|savoir|digas?|dile|decir\\p{L}*|menciones?|sepa|saber|dirgli|dirle|menzionar\\p{L}*|sappia|sapere|digas|diga|contes?|contar|saiba|vertel\\p{L}*|zeg\\p{L}*|noem\\p{L}*|weten`,
);
/** Something is to stay with whoever hears it. */
const SECRET = any(
  `(?:is|it['’]s|are|stays?|stay|keep\\p{L}*|remains?)\\s+(?:it\\s+|this\\s+|that\\s+)?private|secret|confidential|between us|between you and me|(?:keep|leave|kept|left)${end}[^.!?\\n]{0,60}${start}(?:to yourself|to you|out)|unter uns|geheim|für dich|privat|vertraulich|entre nous|secrète?|privée?|confidentiel\\p{L}*|entre nosotros|entre nós|secreto|segredo|privad[oa]|tra noi|segret[oa]|privat[oa]|onder ons|privé|vertrouwelijk`,
);
/** Before the name of a bot, however it is written: they talk to it or of it. */
const LEADS =
  'ask|tell|have|let|get|give|hand|bot|frag|frage|sag|sage|lass|gib|bitte|demande à|dis à|laisse|pregunta a|dile a|pide a|chiedi a|di a|fai fare a|pergunte a|peça a|diga a|vraag|laat|zeg|geef';

/** Whether they speak of the bot: many a name is a word as well, as in "research the best price". */
export function namesBot(text: string, names: readonly string[]): boolean {
  const all = names.map((n) => RegExp.escape(n)).join('|');
  if (new RegExp(`${start}(?:${LEADS})\\s+(?:the\\s+)?(?:${all})(?![\\p{L}\\p{N}-])`, 'iu').test(text))
    return true;
  if (new RegExp(`(?:^|[.!?\\n]\\s*)(?:hey\\s+)?@?(?:${all})\\s*[,:]`, 'iu').test(text)) return true;
  // Inside a sentence a capital tells the name from the word.
  return names.some((n) => {
    const name = `${n.slice(0, 1).toUpperCase()}${n.slice(1)}`;
    const at = new RegExp(`(?<![\\p{L}\\p{N}-])${RegExp.escape(name)}(?![\\p{L}\\p{N}-])`, 'gu');
    return [...text.matchAll(at)].some(({ index }) => !/(?:^|[.!?:\n])\s*$/u.test(text.slice(0, index)));
  });
}

/** "I don't know which one": that keeps nothing from anybody. */
const DO_NOT_KNOW = /(?<!\p{L})(?:i|we)\s+(?:do|did)(?:n['’]t| not)\s+know(?!\p{L})/giu;

/** Whether something in it is to be kept from others. In doubt it is, and then the owner is asked. */
export function holdsBack(text: string, names: readonly string[]): boolean {
  if (SECRET.test(text)) return true;
  return sentencesOf(text.replace(DO_NOT_KNOW, ' ')).some((s) => {
    if (NOT_ELSEWHERE.test(s) && TELL.test(s)) return true;
    const not = NOT.exec(s);
    if (not === null) return false;
    const rest = s.slice(not.index);
    return TELL.test(rest) || namesBot(rest, names);
  });
}
const WISH =
  /^\s*(?:(?:and|so|then|ok|okay|hey|please)[\s,]+)*(?:can|could|would|will) (?:you|we)(?!\p{L})/iu;
/** "Does Research know of it?" asks for no work. */
const onlyAsks = (s: string): boolean => /\?\s*$/.test(s) && TELL.test(s) && !WISH.test(s);

/** An order of theirs is among the last messages of a chat. Whatever is older asks once more. */
const LOOKED_AT = 500;

/**
 * What the owner has allowed so far. The newest word counts: once they have said that something stays here, no earlier
 * order and no earlier yes holds any more.
 */
export function allowedBy(
  r: Reader,
  threadId: string,
  to: { bot: string; space: string },
  names: readonly string[],
): Allowed {
  const messages = r
    .prepare(
      `SELECT m.blocks, m.created_at, d.kind FROM messages m LEFT JOIN devices d ON d.id = m.device_id
       WHERE m.thread_id = ? AND m.role = 'owner' AND m.run_id IS NOT NULL ORDER BY m.n DESC LIMIT ${LOOKED_AT}`,
    )
    .all([threadId]);
  const orders: string[] = [];
  let since = 0;
  for (const m of messages) {
    const text = wordsOfOwner(m['blocks']);
    if (holdsBack(text, names)) {
      since = Number(m['created_at']);
      break;
    }
    // A program can write as a command line (R-264), so there is no telling whose words those are.
    if (m['kind'] !== 'phone' && m['kind'] !== 'mac') continue;
    const order = sentencesOf(text)
      .filter((s) => !onlyAsks(s))
      .join('');
    if (namesBot(order, names)) orders.push(order);
  }
  const facts = r
    .prepare(
      `SELECT DISTINCT f.value AS id FROM actions a JOIN approvals p ON a.authorised_by = 'approval:' || p.id,
         json_each(a.target, '$.facts') f
       WHERE a.tool IN ('consult_bot', 'spawn_task', 'task') AND a.target ->> 'tells' = 1
         AND a.target ->> 'bot' = ? AND coalesce(a.target ->> 'space', a.space) = ?
         AND p.decision <> 'deny' AND p.created_at >= ?`,
    )
    .all([to.bot, to.space, since]);
  return { orders, facts: new Set(facts.map((f) => String(f['id']))) };
}
