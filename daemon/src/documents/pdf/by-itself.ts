import type { PDFDict, PDFDocument, PDFObject } from '@cantoo/pdf-lib';
import { short } from '../answer.ts';
import { type Library, library, loaded } from './library.ts';
import { isPlainScript, scriptIn } from './scripts.ts';

/** Something in a PDF that starts without a press of the reader and leads out of the file (SEC-201, SEC-254). */
export interface WayOut {
  /** The dictionary that holds it, and its key there. */
  dict: PDFDict;
  key: string;
  /** What it does, for the owner. */
  says: string;
}
export interface WaysOut {
  /** No form needs them, so a copy is made without them. */
  spare: WayOut[];
  /** Scripts that a form may work with, and parts that lie in another file. They stay, and the owner is told. */
  needed: WayOut[];
}

/** What only moves in the file, or shows and hides a part of it. Every other kind leads out, also one that is not known here. */
const INSIDE = ['/GoTo', '/Named', '/Hide', '/SetOCGState', '/Trans', '/GoTo3DView', '/ResetForm'];
const DOES: Readonly<Record<string, string>> = {
  '/SubmitForm': 'sending the form',
  '/URI': 'opening an address',
  '/Launch': 'starting a program or another file',
  '/ImportData': 'taking in values from another file',
  '/GoToR': 'opening another file',
  '/GoToE': 'opening another file',
};
/** What a script calls to reach something outside. */
const CALLS =
  /\b(?:submitForm|mail(?:Doc|Form|Msg)|launchURL|getURL|openDoc|exportDataObject)\b|\b(?:SOAP|ADBC|Collab)\s*\.|\bNet\s*\.\s*(?:HTTP|SOAP)\b/;
/** Ways to call something without its name. */
const HIDES =
  /\beval\b|\bFunction\s*\(|\bunescape\b|fromCharCode|\\[ux]|\]\s*\(|\b(?:this|app|doc|target)\s*\[/;
/** The scripts of a field: what is typed, how it is shown, whether it may stay, and what is worked out. */
const OF_FIELD = ['K', 'F', 'V', 'C'];
const PRESSED = ['D', 'U'];
const PUSH_BUTTON = 1 << 16;
const DEEPEST = 32;
const MOST_NAMED = 10;

const at = (l: Library, d: PDFDict, key: string): PDFObject | undefined => d.lookup(l.PDFName.of(key));
const inner = (l: Library, d: PDFDict, key: string): PDFDict | undefined => {
  const o = at(l, d, key);
  return o instanceof l.PDFDict ? o : undefined;
};

/** Every dictionary that something in the file leads to. */
function dictsIn(l: Library, pdf: PDFDocument): { dict: PDFDict; isStream: boolean }[] {
  const out: { dict: PDFDict; isStream: boolean }[] = [];
  const seen = new Set<PDFObject>();
  const open: (PDFObject | undefined)[] = [pdf.context.trailerInfo.Root];
  while (open.length > 0) {
    const o = pdf.context.lookup(open.pop());
    const isStream = o instanceof l.PDFStream;
    const d = isStream ? o.dict : o;
    if (d === undefined || seen.has(d)) continue;
    if (d instanceof l.PDFArray) {
      seen.add(d);
      for (const x of d.asArray()) open.push(x);
    } else if (d instanceof l.PDFDict) {
      seen.add(d);
      out.push({ dict: d, isStream });
      for (const [, x] of d.entries()) open.push(x);
    }
  }
  return out;
}

/** The address or the name of the file that something leads to. */
function addressOf(l: Library, o: PDFObject | undefined): string {
  const from = o instanceof l.PDFDict ? (at(l, o, 'UF') ?? at(l, o, 'F')) : o;
  const isText = from instanceof l.PDFString || from instanceof l.PDFHexString;
  return isText ? short(from.decodeText(), 120) : '';
}
function wordsOf(l: Library, js: PDFObject | undefined): string | null {
  try {
    return scriptIn(l, js);
  } catch {
    return null; // packed in a way that nothing here unpacks, which is told as such
  }
}
/** What an action does outside the file, with all that follow it. Null: nothing. */
function outwardOf(l: Library, first: PDFObject | undefined): string | null {
  const seen = new Set<PDFObject>();
  const open = [first];
  while (open.length > 0) {
    const action = open.pop();
    if (action instanceof l.PDFArray) for (let i = 0; i < action.size(); i++) open.push(action.lookup(i));
    if (!(action instanceof l.PDFDict) || seen.has(action)) continue;
    seen.add(action);
    open.push(at(l, action, 'Next'));
    const kind = at(l, action, 'S');
    if (kind === undefined || INSIDE.includes(String(kind))) continue;
    if (String(kind) !== '/JavaScript') {
      const to = addressOf(l, at(l, action, 'F') ?? at(l, action, 'URI'));
      const does = DOES[String(kind)] ?? `an action of the kind ${short(String(kind).slice(1), 40)}`;
      return to === '' ? does : `${does}: ${to}`;
    }
    const script = wordsOf(l, at(l, action, 'JS'));
    if (script === null) return 'a script that cannot be read here';
    if (isPlainScript(script)) continue;
    const call = CALLS.exec(script)?.[0];
    if (call !== undefined) return `a script with ${call.replace(/\W+$/, '')}`;
    if (HIDES.test(script)) return 'a script that may hide what it does';
  }
  return null;
}
/** Whether a place on a page is a button that does nothing but start what is behind it. */
function isPushButton(l: Library, place: PDFDict): boolean {
  let [kind, flags]: (PDFObject | undefined)[] = [];
  let d: PDFDict | undefined = place;
  for (let n = 0; d !== undefined && n < DEEPEST; n++, d = inner(l, d, 'Parent')) {
    kind ??= at(l, d, 'FT');
    flags ??= at(l, d, 'Ff');
  }
  return String(kind) === '/Btn' && flags instanceof l.PDFNumber && (flags.asNumber() & PUSH_BUTTON) !== 0;
}

/** What starts by itself in the file and leads out of it. A button and a link wait for the reader, so they do not count. */
export function waysOut(l: Library, pdf: PDFDocument): WaysOut {
  const out: WaysOut = { spare: [], needed: [] };
  const look = (to: WayOut[], dict: PDFDict, key: string): void => {
    const says = outwardOf(l, at(l, dict, key));
    if (says !== null) to.push({ dict, key, says });
  };
  const whole = new Set<PDFDict>([pdf.catalog, ...pdf.getPages().map((p) => p.node)]);
  look(out.spare, pdf.catalog, 'OpenAction');
  for (const { dict, isStream } of dictsIn(l, pdf)) {
    const isPlace = String(at(l, dict, 'Subtype')) === '/Widget';
    const isButton = isPlace && isPushButton(l, dict);
    if (isPlace && !isButton) look(out.spare, dict, 'A');
    const events = inner(l, dict, 'AA');
    for (const key of events?.keys().map((k) => String(k).slice(1)) ?? []) {
      if (events === undefined || (isButton && PRESSED.includes(key))) continue;
      look(OF_FIELD.includes(key) && !whole.has(dict) ? out.needed : out.spare, events, key);
    }
    if (isStream && dict.has(l.PDFName.of('F')))
      out.needed.push({
        dict,
        key: 'F',
        says: `a part from another file: ${addressOf(l, at(l, dict, 'F'))}`,
      });
  }
  // Scripts of the whole document run when it is opened, and those of its fields call them.
  const names = inner(l, pdf.catalog, 'Names');
  const open = [names === undefined ? undefined : inner(l, names, 'JavaScript')];
  const seen = new Set<PDFDict>();
  while (open.length > 0) {
    const node = open.pop();
    if (node === undefined || seen.has(node)) continue;
    seen.add(node);
    const [all, kids] = [at(l, node, 'Names'), at(l, node, 'Kids')];
    if (all instanceof l.PDFArray)
      for (let i = 1; i < all.size(); i += 2) {
        const says = outwardOf(l, all.lookup(i));
        if (says !== null) out.needed.push({ dict: node, key: 'Names', says });
      }
    if (kids instanceof l.PDFArray)
      for (let i = 0; i < kids.size(); i++) {
        const kid = kids.lookup(i);
        if (kid instanceof l.PDFDict) open.push(kid);
      }
  }
  return out;
}

const named = (all: readonly WayOut[]): string[] => {
  const says = [...new Set(all.map((w) => w.says))];
  const more = says.length - MOST_NAMED;
  return more > 0 ? [...says.slice(0, MOST_NAMED), `and ${more} more`] : says;
};
/** Takes out what no form needs. Gives the sentence for the owner, or nothing where there was none. */
export function takeOutWays(l: Library, pdf: PDFDocument): string[] {
  const { spare } = waysOut(l, pdf);
  for (const { dict, key } of spare) dict.delete(l.PDFName.of(key));
  return spare.length === 0
    ? []
    : [
        `Not in the copy, as it would have started by itself and led out of the file: ${named(spare).join('; ')}.`,
      ];
}
/** All that is left in a finished file. */
export async function waysLeft(bytes: Buffer): Promise<string[]> {
  const l = await library();
  const { spare, needed } = waysOut(l, await loaded(l, bytes, false));
  return named([...spare, ...needed]);
}
