import type { Reader } from '../../engine/rows.ts';
import { ID_PREFIXES } from '../../ids.ts';
import { UNSPACED, holds, wordsOnly } from '../../memory/tombstones.ts';
import { secretsIn } from '../../redact/pattern-redactor.ts';
import { PLACEHOLDERS, placeholder } from '../../redact/patterns.ts';
import { STAND_INS } from '../../vault/file-text.ts';
import { withoutUnseen } from './blueprint.ts';

/** What can stand in a text of a bot and is its owner's. */
export type Private = 'vault' | 'secret' | 'path' | 'private_link' | 'address' | 'id' | 'memory_line';

/** What stands in its place. A secret gets the mark of the redactor, which it does not take for a secret itself. */
export const LEFT_OUT = '(left out)';
const MARK = placeholder('password');
/** Whether something was taken out of this text. */
export const hasGap = (text: string): boolean => text.includes(LEFT_OUT) || text.search(PLACEHOLDERS) >= 0;

/** Whether nothing is left beside what was taken out. */
export const isOnlyGaps = (text: string): boolean =>
  wordsOnly(text.replaceAll(LEFT_OUT, '').replace(PLACEHOLDERS, '')) === '';

/** Folders that are of a disk wherever they stand, in the address of a page too. */
const ROOTS =
  'Users|home|Volumes|private|var|tmp|opt|etc|root|run|usr|mnt|media|srv|Library|Applications|System';
/** What ends a name in a text, and is a part of it when a shell has put a stroke before it, as in `My\ trips`. */
const ESCAPED = String.raw`\\[ '),;\]}]`;
/**
 * The rest of a path behind its first folder, of these signs. More words with blanks between them are of it too: up to the next
 * slash, or up to a name with an ending.
 */
const rest = (sign: string): string =>
  String.raw`${sign}*(?: (?:[^\n"'\x60<>|/\\.,;:]{0,40}[/\\]${sign}*|(?:[^\s/"'\x60.,;:]{1,40} ){0,4}[^\s/"'\x60.,;:]{1,40}\.[A-Za-z0-9]{1,5}\b))*`;
const REST = rest(String.raw`(?:${ESCAPED}|[^\s"'\x60<>|,;)\]}])`);
/** The places on a Mac, a Linux and a Windows that name somebody or their disk, with what follows. */
const PATH = new RegExp(
  String.raw`(?:(?:file|smb|afp|nfs|cifs):\/\/|(?<![\p{L}\p{N}_/~])(?:\/(?:${ROOTS})(?=\/)|~[\w.-]{0,40}(?=\/)|\$\{?HOME\}?(?=\/)|%\w{1,40}%(?=\\)|[A-Za-z]:(?=\\|\/[^\s/])|\\\\(?=[\w.-]{1,80}\\)))${REST}`,
  'gu',
);
/** One name of a folder or a file. */
const NAME = String.raw`[^\s/"'\x60<>|,;)\]}]`;
/**
 * Any other path from the root of a disk, as no list knows each of them: two names, each behind a slash, with no word before
 * them. The address of a page holds such names too, so it is found first, and stays, with the values behind one that is gone.
 */
const ANY_PATH = new RegExp(
  String.raw`https?:\/\/(?:\(left out\)(?=&)|\([^\s()"'\x60<>]*\)|\[[^\s[\]"'\x60<>]*\]|[^\s"'\x60<>|,;()[\]])+|(?<![\p{L}\p{N}_/~])(?:\/|(?<!:)\/{2,})(?:${ESCAPED}|${NAME}){1,255}(?=\/${NAME})${REST}`,
  'giu',
);
const PAGE = /^https?:/i;
/**
 * A path in quotes goes up to the quote that ends it, or to the end of its line, whatever stands in its names, a blank in the
 * first of them too. A slash behind a blank begins another word, so "/flights and /hotels" is no path.
 */
const quoted = (open: string, close: string): string => {
  const within = String.raw`(?:[^\n${close}]|(?<=\p{L})${close}(?=\p{L}))`;
  return String.raw`(?<=(?<![\p{L}\p{N}])${open})\/${within}*[^\s/${close}]\/+[^\s/${close}]${within}*`;
};
const QUOTED_PATH = new RegExp(
  [
    ...[quoted('"', '"'), quoted("'", "'"), quoted('`', '`')],
    ...[quoted('“', '”'), quoted('‘', '’'), quoted('„', '“'), quoted('«', '»')],
  ].join('|'),
  'gu',
);
/** A slash, as it stands in the address of a page too, where it can be written as a number, and that more than once. */
const SLASH = String.raw`(?:[/\\]|%(?:25)*(?:2F|5C))`;
/** A sign of a name that is no begin of the next value, as in `?next=/home&from=/fares`. */
const AND = String.raw`&(?![^\s=&/]{0,60}=)`;
/** The first folder of a value. */
const FIRST = String.raw`(?:${ESCAPED}|[^\s/"'\x60<>|,;)\]}?&#]|${AND})`;
/** The rest of a value, up to the next one or up to the mark of a place in the page. Behind such a mark no slash follows. */
const VALUE_REST = rest(String.raw`(?:${ESCAPED}|[^\s"'\x60<>|,;)\]}&#]|${AND}|#(?=[^\s=&#/]{0,60}\/))`);
/**
 * A path that the address of a page is asked with, as in `?file=`. The names of the page itself stay. Nothing tells a folder
 * of the owner from a part of the page here, so a value goes as soon as it has two names, each behind a slash.
 */
const ASKED_PATH = new RegExp(
  String.raw`(?<=[?&#]\S{0,2000}(?:=|%(?:25)*3D))(?:(?:(?:file|smb|afp|nfs|cifs|[a-z])(?::|%(?:25)*3A)|(?:~|%(?:25)*7E)[\w.-]{0,40})${SLASH}+|${SLASH}+${FIRST}{1,255}?${SLASH}+)${NAME}${VALUE_REST}`,
  'giu',
);
/** Places where whoever has the address has the file, the calendar or the chat. */
const PRIVATE_LINK =
  /\bhttps?:\/\/(?:[^\s/"'<>)\]]{0,200}\.)?(?:(?:docs|drive|sheets|calendar|photos|meet)\.google\.com|(?:dropbox|icloud|sharepoint|notion|airtable|trello)\.com|notion\.so|1drv\.ms|onedrive\.live\.com|hooks\.slack\.com|discord(?:app)?\.com\/api\/(?:v\d{1,2}\/)?webhooks|zoom\.us)[^\s"'<>)\]]*/giu;
/** A machine at home, by its name or its number. */
const AT_HOME =
  /(?:\bhttps?:\/\/)?(?<![\w.@-])(?:localhost|(?:[a-z0-9-]{1,63}\.){1,8}(?:local|lan|localdomain|home|internal|intranet|corp|ts\.net|home\.arpa|fritz\.box)|(?:10|127)(?:\.\d{1,3}){3}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|169\.254(?:\.\d{1,3}){2}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])(?:\.\d{1,3}){2}|(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2})(?![\w-]|\.\w)(?::\d{1,5})?(?:\/[^\s"'<>)\]]*)?/giu;
/** As `REACHES` of `tasks/share/out.ts`: a mail address, a name on a service, or as many figures as a phone has. */
const REACHES =
  /[^\s@<>("'[\]]{1,64}@[^\s@]{1,255}\.\p{L}{2,}|(?<![\p{L}\p{N}@/])@[\p{L}\p{N}_.-]{2,}|\+?\p{N}(?:[^\S\n]{0,2}[()./-]{0,2}[^\S\n]?\p{N}){6,}/gu;
const ID = new RegExp(String.raw`\b(?:${ID_PREFIXES.join('|')}|cmp)_[0-9A-HJKMNP-TV-Z]{26}\b`, 'g');

const KINDS: readonly [Private, RegExp][] = [
  ['secret', PLACEHOLDERS],
  ['vault', STAND_INS],
  ['private_link', PRIVATE_LINK],
  ['path', QUOTED_PATH],
  ['path', ASKED_PATH],
  ['path', PATH],
  ['path', ANY_PATH],
  ['id', ID],
  ['address', AT_HOME],
  ['address', REACHES],
];

/** Takes what is the owner's out of the texts of a bot, always in the same way, and counts it. */
export class Scrub {
  readonly #counts = new Map<Private, number>();
  readonly #facts: readonly string[];

  /** `facts`: what the memory holds of the owner, in force or not. */
  constructor(facts: readonly string[] = []) {
    this.#facts = facts;
  }

  count(kind: Private): number {
    return this.#counts.get(kind) ?? 0;
  }

  /** A text of several lines. A line that says what the memory says of its owner goes whole. */
  text(given: string): string {
    return this.#withoutFacts(this.#plain(withoutUnseen(given)));
  }
  /** One line, or an empty one when it would have to go. */
  line(given: string): string {
    return this.text(given)
      .replaceAll(/[\p{C}\s]+/gu, ' ')
      .trim();
  }

  #plain(given: string): string {
    let text = given;
    let out = '';
    let at = 0;
    // Not by the redactor of the house: that one spares words that the owner has called no secret, and here they would leave.
    for (const { start, end, kind } of secretsIn(text)) {
      if (start < at) continue;
      out += text.slice(at, start) + placeholder(kind);
      at = end;
    }
    text = out + text.slice(at);
    for (const [kind, form] of KINDS)
      text = text.replace(form, (found) => {
        if (kind === 'path' && PAGE.test(found)) return found;
        this.#note(kind);
        return kind === 'secret' ? found : kind === 'vault' ? MARK : LEFT_OUT;
      });
    return text;
  }

  #withoutFacts(given: string): string {
    const said = (text: string): string[] => this.#facts.filter((f) => holds(text.toLowerCase(), f));
    let text = given;
    // A sentence can go over the end of a line, and then its paragraph goes, or else all of it.
    for (const between of ['\n', '\n\n']) {
      const here = said(text);
      if (here.length === 0) return text;
      const parts = text.split(between);
      const kept = parts.filter((part) => !here.some((f) => holds(part.toLowerCase(), f)));
      for (let n = kept.length; n < parts.length; n++) this.#note('memory_line');
      text = kept.join(between);
    }
    if (said(text).length === 0) return text;
    this.#note('memory_line');
    return '';
  }

  #note(kind: Private): void {
    this.#counts.set(kind, this.count(kind) + 1);
  }
}

/** Shorter ones stand in any text, and say nothing of anybody. */
const LEAST_CHARS = 3;
/**
 * Whether these words tell something of somebody: a name, a place, a number, or a whole saying. "Cheap flights" is what a
 * bot is for, and stays when the memory holds it too.
 */
const tells = (value: string): boolean =>
  /[\p{Lu}\p{N}]/u.test(value) || UNSPACED.test(value) || wordsOnly(value).split(' ').length >= 3;

/** What the memory holds of the owner, in force or not, that may stand in no text which leaves. Of what is sensitive, all. */
export const factsOf = (r: Reader): string[] => [
  ...new Set(
    r
      .prepare('SELECT DISTINCT value, subject, sensitivity FROM facts')
      .all()
      .flatMap((x) => {
        const both = [String(x['value']), String(x['subject'])].filter((v) => v !== 'owner');
        return x['sensitivity'] === 'sensitive' ? both : both.filter(tells);
      })
      .map((v) => v.toLowerCase())
      .filter((v) => wordsOnly(v).length >= LEAST_CHARS),
  ),
];
