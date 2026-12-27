import type { Labels, MessageBlock } from '@xinu/proto';
import { isUnsaid, waitsForThem } from '../../bots/delegation/conditions.ts';
import { wordsOfOwner } from '../../bots/delegation/ordered.ts';
import { sentencesOf } from '../../bots/delegation/sent-on.ts';
import { inQuestion } from '../../engine/in-question.ts';
import { type Reader, readRun } from '../../engine/rows.ts';
import type { Run } from '../../engine/types.ts';
import { isBegunByOwner } from '../../policy/steps.ts';
import { type PictureOp, hasMade } from './rows.ts';

// Whether a picture is made because the owner wants it. What a talk has read can hold an order of somebody else, so there
// the owner's own words have to ask for one. Whatever is unclear is one question on a card.

const word = (...of: string[]): RegExp => new RegExp(`(?<!\\p{L})(?:${of.join('|')})(?!\\p{L})`, 'iu');

const PICTURE = word(
  'pictures?|images?|photos?|photographs?|pics?|drawings?|illustrations?|logos?|posters?|icons?|paintings?|sketch(?:es)?',
  'artworks?|avatars?|wallpapers?|cartoons?|comics?|banners?|portraits?|stickers?|flyers?|covers?|postcards?|memes?',
  'bild(?:er)?|fotos?|zeichnung(?:en)?|gemälde|plakate?|hintergrundbild(?:er)?|dessins?|affiches?|peintures?',
  'im[aá]gen(?:es)?|dibujos?|carteles|cartel|ilustraci[oó]n(?:es)?|pinturas?|imagem|imagens|immagin[ei]|disegn[oi]',
);
/** To make one is all that these can mean. */
const DRAW = word(
  'draw|paint|sketch|illustrate|zeichne|male (?:mir|uns)|dessine|dessinez|peins|dibuja|dibújame|pinta|píntame|desenha|disegna',
);
const MAKE = word(
  'make|create|generate|design|render|produce|mach|mache|erstell|erstelle|generiere|entwirf|gestalte|fais|crée|cree',
  'génère|genere|haz|hazme|crea|créame|genera|diseña|faz|cria|gera|fammi|fai',
);
/** "I want a picture of …": to be given one that there is not yet. */
const WANT = word(
  `(?:give|get|send) me|i(?:['’]d| would) (?:like|love)|i (?:want|need)|(?:can|could|may) i (?:have|get)|how about|let['’]?s have`,
  'ich (?:möchte|will|brauche|hätte gern)|gib mir|je (?:veux|voudrais)|donne[- ]moi|quiero|necesito|dame',
);
const ONE =
  /(?<!\p{L})(?:an?|another|one more|some|new|two|three|four|five|\d|ein|eine|einen|noch ein|une?|una?|otra)(?!\p{L})/iu;
const CHANGE = word(
  'change|edit|turn|remove|add|replace|crop|colou?r|brighten|darken|lighten|convert|transform|fix|clean|put|erase|swap|blur',
  'retouch|restore|extend|expand|modify|adjust|improve|enhance|sharpen|rotate|flip|cut|take (?:out|away|off)|give (?:it|him|her|them)|adapt|redo|repaint',
  'recolou?r|styli[sz]e|move|ändere|änder|bearbeite|verwandle|entferne|ersetze|füge|schneide|mach|mache',
  'modifie|change|transforme|enlève|ajoute|remplace|mets|cambia|modifica|edita|convierte|quita|añade|pon|muda|troca|tira',
);
/** What the bot reads would decide then whether it is made. "If you can" is only kind. */
const IF =
  /^\s*(?:(?:and|but|so|then|und|et|y)[\s,]+)*(?:if(?!\s+(?:you (?:can|could|don['’]t mind|have time|like)|possible)(?!\p{L}))|in case|provided|wenn(?!\s+(?:du (?:kannst|magst|zeit hast)|möglich|es geht)(?!\p{L}))|falls|si(?!\s*,)|se)(?!\p{L})/iu;
/** A question that is only kind. */
const ASKED_KINDLY =
  /^\s*(?:(?:please|ok|okay|hey|yes|now|then|also|and|just|first|bitte|dann|jetzt|und|et|puis|y|luego|por favor)[\s,]+){0,4}(?:can|could|will|would) you(?!\p{L})/iu;
const NOT =
  /(?<!\p{L})(?:not|never|no|nothing|nobody|without|nicht|nie|kein\p{L}*|nichts|ohne|pas|jamais|rien|sans|nunca|nada|sin)(?!\p{L})|n['’]t(?!\p{L})/iu;
/** What somebody else has said or written is no order. */
const QUOTED = /["“„«][^"“”„«»]*["”“»]/gu;
const MAY_I = /^\s*(?:(?:please|hey|ok|okay)[\s,]+)*(?:(?:can|could|may) i|how about)(?!\p{L})/iu;

/** Where the order for a picture begins in a sentence, or -1. */
function orderAt(s: string, op: PictureOp, hasOne: boolean): number {
  const after = (verb: RegExp, noun: RegExp = PICTURE): number => {
    const m = verb.exec(s);
    return m !== null && noun.test(s.slice(m.index + m[0].length)) ? m.index : -1;
  };
  const wanted = ((): number => {
    const m = WANT.exec(s);
    if (m === null) return -1;
    const rest = s.slice(m.index + m[0].length);
    const noun = PICTURE.exec(rest);
    return noun !== null && ONE.test(rest.slice(0, noun.index)) ? m.index : -1;
  })();
  const all = [DRAW.exec(s)?.index ?? -1, after(MAKE), wanted];
  // With a picture at hand, "make the sky pink" speaks of that one.
  if (op === 'change')
    all.push(after(CHANGE), ...(hasOne ? [CHANGE.exec(s)?.index ?? -1, MAKE.exec(s)?.index ?? -1] : []));
  else if (/^\s*(?:(?:and|now|please|ok|okay)[\s,]+)*(?:another|one more|again)(?!\p{L})/iu.test(s) && hasOne)
    all.push(0);
  const found = all.filter((n) => n >= 0);
  return found.length === 0 ? -1 : Math.min(...found);
}

/** Whether these words ask for a picture to be made, or for one to be changed. `hasOne`: there is one that they can mean. */
export function asksForPicture(said: string, op: PictureOp, hasOne: boolean): boolean {
  if (waitsForThem(said)) return false;
  return sentencesOf(said).some((given) => {
    const s = given.replace(QUOTED, ' ');
    const at = orderAt(s, op, hasOne);
    if (at < 0) return false;
    // "A poster that says …" and "without people" are of the picture. What stands before the order is of the order.
    const before = s.slice(0, at);
    if (NOT.test(before) || isUnsaid(before) || IF.test(before)) return false;
    return !/\?\s*$/.test(s) || ASKED_KINDLY.test(s) || MAY_I.test(s);
  });
}

/** Whether the run goes back to the owner: to a message of theirs, or to a job that is theirs. */
const isOfOwner = (r: Reader, root: Run): boolean =>
  isBegunByOwner(r, root) || (root.automation !== undefined && root.origin === 'owner');

/** What the owner typed or spoke in this turn, on a device of their own. What they pasted or quoted is no word of theirs. */
const saidNow = (r: Reader, run: Run): string =>
  r
    .prepare(
      `SELECT m.blocks FROM messages m JOIN devices d ON d.id = m.device_id
       WHERE m.run_id IN (?, ?) AND m.role = 'owner' AND m.source = 'owner'
         AND d.kind IN ('phone', 'mac') AND d.is_owners = 1 ORDER BY m.n`,
    )
    .all([run.id, run.rootId])
    .map((m) => wordsOfOwner(m['blocks']))
    .filter((text) => text.trim() !== '')
    .join('\n');

/** What a job of the owner's was told to do, as the engine has put it into its run. */
const toldTo = (r: Reader, rootId: string): string =>
  r
    .prepare(
      "SELECT blocks FROM messages WHERE run_id = ? AND role = 'system' AND source = 'automation' AND origin = 'system' ORDER BY n",
    )
    .all([rootId])
    .flatMap((m) => JSON.parse(String(m['blocks'])) as MessageBlock[])
    .flatMap((b) => (b.type === 'text' ? [b.text] : []))
    .join('\n');

const hasAttached = (r: Reader, run: Run): boolean =>
  r
    .prepare(
      `SELECT 1 AS n FROM messages m, json_each(m.blocks) b
       WHERE m.run_id IN (?, ?) AND m.role = 'owner' AND b.value ->> 'type' = 'attachment' LIMIT 1`,
    )
    .get([run.id, run.rootId]) !== undefined;

/**
 * Whether this call needs no question: the run is the owner's, no device in question had a word in it, and what it has read
 * is theirs too, or their own words ask for such a picture. Then it costs what was asked for, as a thought of a bot does.
 */
export function isWanted(r: Reader, runId: string, op: PictureOp, labels: Labels): boolean {
  const run = readRun(r, runId);
  const root = run.rootId === run.id ? run : readRun(r, run.rootId);
  if (!isOfOwner(r, root) || inQuestion(r, run.id)) return false;
  if (!labels.untrusted) return true;
  const said = root.automation === undefined ? saidNow(r, run) : toldTo(r, root.id);
  return asksForPicture(
    said,
    op,
    hasAttached(r, run) || hasMade(r, run.threadId) || hasMade(r, root.threadId),
  );
}
