import type { Json } from '@xinu/proto';
import { isReserved, isUnsaid } from '../bots/delegation/conditions.ts';
import { holdsBack } from '../bots/delegation/order-words.ts';
import { wordsOfOwner } from '../bots/delegation/ordered.ts';
import { sentencesOf } from '../bots/delegation/sent-on.ts';
import { plainWords } from '../browser/write-words.ts';
import type { Reader } from '../engine/rows.ts';
import type { Case } from './case.ts';
import { sinkOf } from './disclosure.ts';
import { mainOf } from './errand-names.ts';
import { serverToolsRule } from './registries.ts';
import { mcpServer } from './settings.ts';
import { isFromOwner } from './steps.ts';

// Whether the owner has ordered, in this turn and in their own words, that this very thing goes to this very place: then
// a permission that does not cover private information asks nothing more (R-023, R-547). It is read narrowly. Whatever is
// unclear is one question.

const start = '(?<!\\p{L})';
const end = '(?!\\p{L})';
const POLITE =
  '(?:(?:please|ok|okay|hey|yes|now|then|also|and|just|first|bitte|dann|jetzt|und|et|puis|y|luego|por favor)[\\s,]+){0,4}';
const WISH =
  "(?:(?:can|could|will|would) you\\s+(?:please\\s+)?|i (?:want|need) you to\\s+|i(?:['’]d| would) like you to\\s+|go ahead and\\s+|(?:make sure|remember|be sure) to\\s+)";
const GIVE =
  '(?:add|put|create|make|open|file|log|save|store|copy|move|send|post|write|share|tell|give|submit|publish|forward|upload|enter|record|note|attach|export|reply|answer|message|mail|e-?mail|text|notify|invite|comment|füge|trag|trage|schreib|schreibe|sende|schick|schicke|leg|lege|erstelle|teile|speichere|poste|lade|ajoute|mets|crée|envoie|écris|partage|publie|añade|agrega|pon|crea|envía|manda|escribe|comparte|publica|guarda)';
const ORDER = new RegExp(
  `(?:^\\s*|[,;:–—]\\s+|${start}(?:and|then|und|dann|et|puis|y)\\s+)${POLITE}${WISH}?${GIVE}${end}`,
  'iu',
);
export const ASKED_KINDLY = new RegExp(`^\\s*${POLITE}(?:can|could|will|would) you${end}`, 'iu');
export const NOT = new RegExp(
  `${start}(?:not|never|no|nothing|nobody|without|nicht|nie|kein\\p{L}*|nichts|ohne|pas|jamais|rien|sans|nunca|nada|sin)${end}|n['’]t${end}`,
  'iu',
);
/** What somebody else has said or written is no order. */
export const QUOTED = /["“„«][^"“”„«»]*["”“»]/gu;
/** They say nothing alone, so a text may hold them beside the words of the owner. */
const SMALL = new Set(
  'a an the and or of for to from in on at by with is are it its my our me us der die das den dem ein eine und oder von zu im am mit le la les un une de du des et ou a au en sur avec el los las del y o con'.split(
    ' ',
  ),
);

/** How the owner names what a source of private content holds. What has no words here is asked about. */
const KINDS: readonly [RegExp, RegExp][] = [
  [/^people:/, /^(?:contacts?|address book|kontakte?|contactos?)$/],
  [/^tracker:/, /^(?:trackers?|lists?|tables?|listen?|listes?|listas?)$/],
  [
    /^(?:folder:|host-files$)/,
    /^(?:files?|folders?|documents?|docs?|pdfs?|sheets?|spreadsheets?|reports?|datei|dateien|ordner|dokumente?|fichiers?|dossiers?|archivos?|carpetas?|documentos?)$/,
  ],
  [
    /^memory:(?!.*:sensitive$)/,
    /^(?:remember|remembered|memory|memories|erinnerst|gemerkt|souviens|recuerdas)$/,
  ],
];
const ACCOUNTS: Record<string, RegExp> = {
  mail: /^(?:e?mails?|inbox|mailbox|postfach|correos?|courriels?)$/,
  calendar:
    /^(?:calendar|events?|appointments?|meetings?|schedule|kalender|termine?|calendrier|agenda|rendez|calendario|citas?)$/,
};

export function isOrdered(c: Case): boolean {
  if (!c.run.attended || c.isLeftBehind || c.run.mandate !== undefined || !isFromOwner(c.t, c.run))
    return false;
  const said = saidNow(c.t, c.run);
  const names = receiversOf(c);
  if (said === '' || names.length === 0) return false;
  if (isReserved(said) || holdsBack(said, names.flat())) return false;
  const own = new Set(plainWords(said) ?? []);
  const isOwnText = isOfWords(c.a.payload, own);
  return sentencesOf(said).some((given) => {
    const s = given.replace(QUOTED, ' ');
    if (NOT.test(s) || isUnsaid(s) || (/\?\s*$/.test(s) && !ASKED_KINDLY.test(s))) return false;
    const order = ORDER.exec(s);
    if (order === null) return false;
    const words = plainWords(s.slice(order.index)) ?? [];
    // Everybody who gets it is named by one of their names.
    if (!names.every((of) => of.some((name) => holds(words, name)))) return false;
    return isOwnText || c.a.labels.privateSources.every((source) => isNamed(c, source, words));
  });
}

/** What the owner typed or spoke in this turn, on a device of their own. What they pasted or quoted is no word of theirs. */
export function saidNow(r: Reader, run: { id: string; rootId: string }): string {
  return r
    .prepare(
      `SELECT m.blocks FROM messages m JOIN devices d ON d.id = m.device_id
       WHERE m.run_id IN (?, ?) AND m.role = 'owner' AND m.source = 'owner'
         AND d.kind IN ('phone', 'mac') AND d.is_owners = 1 ORDER BY m.n`,
    )
    .all([run.id, run.rootId])
    .map((m) => wordsOfOwner(m['blocks']))
    .filter((text) => text.trim() !== '')
    .join('\n');
}

/** Each that would get it, by all the names that the owner could use. */
function receiversOf(c: Case): string[][] {
  const { tool, typed } = c.a;
  const server = mcpServer(tool);
  if (server !== null) {
    const label = serverToolsRule()?.wordsOf(c.t, tool)?.label;
    return [[server.slice('mcp:'.length), ...(label === undefined ? [] : [label])]];
  }
  if (c.sends) return c.recipients.map(({ handle }) => [handle]);
  if (typed !== undefined) {
    const site = mainOf(typed.origin);
    return site === null ? [] : [[site.label, site.host]];
  }
  const names = sinkOf(c)?.names ?? '';
  return names === '' || names === tool ? [] : [[names]];
}

/** Whether these words stand one after the other among the others. */
function holds(words: readonly string[], phrase: string): boolean {
  const all = plainWords(phrase) ?? [];
  return all.length > 0 && ` ${words.join(' ')} `.includes(` ${all.join(' ')} `);
}

function isNamed(c: Case, source: string, words: readonly string[]): boolean {
  const server = serverToolsRule()?.wordsOf(c.t, source) ?? null;
  if (server !== null) return holds(words, server.label);
  const kind = KINDS.find(([of]) => of.test(source))?.[1] ?? ACCOUNTS[accountKind(c, source)];
  return kind !== undefined && words.some((w) => kind.test(w));
}
const accountKind = (c: Case, source: string): string =>
  String(
    c.t.prepare('SELECT kind FROM accounts WHERE id = ?').get([source.split('/', 1)[0] ?? ''])?.['kind'] ??
      '',
  );

/** Whether all that it would say are words that the owner said in this turn. */
function isOfWords(payload: Uint8Array, own: ReadonlySet<string>): boolean {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(payload);
  } catch {
    return false;
  }
  const words = plainWords(textsIn(text).join('\n'));
  return words !== null && words.length > 0 && words.every((w) => own.has(w) || SMALL.has(w));
}
/** The values of the arguments of a tool, or the text as it is. The names of the arguments are the server's own. */
function textsIn(text: string): string[] {
  const values = (v: Json): string[] => {
    if (Array.isArray(v)) return v.flatMap(values);
    if (typeof v === 'object' && v !== null) return Object.values(v).flatMap(values);
    return v === null ? [] : [String(v)];
  };
  try {
    return values(JSON.parse(text) as Json);
  } catch {
    return [text];
  }
}
