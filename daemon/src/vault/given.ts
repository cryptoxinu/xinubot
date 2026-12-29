import { GIVES } from './doubt.ts';
import { SIGNS_IN, TAKES } from './edges.ts';
import type { Found } from './kinds.ts';
import { isMadeUp, isOrdinary, isPointer, isTalk } from './ordinary.ts';
import { isSite } from './phrases.ts';
import { NAMES_A_SERVICE } from './suspect.ts';
import { type Token, bare, endsClause, isAddress, isOther, isStrong, trim, trimmed } from './text.ts';

/*
 * "Use otter-lagoon-58 for the router": a value that is given for a thing one signs in to, without a word for a secret
 * (L80b, rule 26b). Two things say so together, and neither does alone: it is made like a password, and it is handed over
 * beside a device or an account. The reader can take it back as any guess of code, and so can the owner with "Undo".
 */

/** Devices that ask for a password, beside those that `suspect` knows. */
const DEVICE =
  /(?<!\p{L})(?:computer|desktop|i?mac|macbook|pc|i?phone|tv|console|rechner|handy|fernseher|drucker|kamera|routeur|ordinateur|téléphone|imprimante|caméra|ordenador|computadora|enrutador|teléfono|móvil|impresora|cámara|telefono|stampante|telecamera)(?!\p{L})/iu;
/** Things that take versions and names of programs just as often. */
const PLACE =
  /(?<!\p{L})(?:app|site|website|portal|webseite|seite|sitio|página|sito|server|servidor|serveur)(?!\p{L})/iu;
const WIFI = /(?<!\p{L})(?:wi-?fi|wlan|hotspot|router|routeur|enrutador)(?!\p{L})/iu;

/** "WPA3-Personal", "channel-36": what a setting of such a device is called. */
const SETTING =
  /^(?:wpa|wep|ipv|tls|ssl|sha|aes|cat|usb|hdmi|dns|http|channel|kanal|canal|port|vlan|version|firmware|build)[-_]?\d/i;
/** "AX3000", "RT-AX88U", "WELCOME10": how a maker writes a model and a shop a coupon. */
const IS_A_MODEL = /^[\p{Lu}\d]+(?:-[\p{Lu}\d]+)*$/u;

/** "otter-lagoon-58", "otter_lagoon_kettle", "lagoon-58": words that somebody joined. Else such a thing is a branch or a page. */
function isJoined(s: string): boolean {
  const parts = s.split(/[-_]/);
  if (parts.length < 2 || !parts.every((p) => /^[\p{L}\d]+$/u.test(p))) return false;
  const said = parts.filter((p) => /^\p{L}+$/u.test(p));
  if (parts.length > said.length)
    return said.length > 1 ? isMadeUp(s) : /^\p{L}{4,}[-_]\d{2,}$/u.test(s) && !isOrdinary(said[0]!);
  return parts.length > 2 && said.every((p) => p.length > 2 && !isTalk(p));
}
/** Made up by somebody, as far as its form goes. */
function isMade(raw: string): boolean {
  const s = trim(raw).replace(/[!?]+$/, '');
  if (s.length < 6 || isAddress(raw) || isPointer(raw)) return false;
  if (SETTING.test(s) || IS_A_MODEL.test(s) || isSite(bare(s))) return false;
  if (isStrong(raw) || isJoined(s)) return true;
  return !isOther(s) && !s.includes('/') && (isMadeUp(s) || /^\p{L}+[!#$%^*+=~]+\p{L}+$/u.test(s));
}
/** Figures and a sign. "Postgres16" has no sign, and beside an app or a server it is the name of a program. */
const isMixed = (s: string): boolean => /\d/.test(s) && /[^\p{L}\d]/u.test(trim(s).replace(/[!?]+$/, ''));

/** Between the verb and the value: "type in …", "just use …", "try again with …". */
const BETWEEN = /^(?:in|just|now|again|still|instead|einfach|jetzt|wieder|simplement|solo|ahora)$/;
/** The value comes first: "… is for the router", "… opens the laptop". */
const FOR_IT =
  /^\W*\s(?:(?:is|works|ist|geht|es|vale|est|marche|è|funziona) )?(?:for|für|fürs|para|pour|per|voor|opens|unlocks|öffnet|entsperrt|abre|ouvre|apre)\s/iu;

/** "… as my user name", "… for the wifi name": what everybody may read. "…, the user name is admin" is of another value. */
const IS_A_NAME =
  /^\W?\s[^.,;:!?\n]{0,40}(?<!\p{L})(?:user ?name|name|ssid|nick(?:name)?|handle|benutzername|nombre|usuario|nom|nome|utente)(?!\p{L}|\s+(?:is|ist|es|est|è)\s)/iu;

function isHandedOver(text: string, list: readonly Token[], i: number, from: number): boolean {
  if (IS_A_NAME.test(text.slice(list[i]!.end))) return false;
  let lead = i - 1;
  while (lead > from && BETWEEN.test(bare(list[lead]!.text))) lead--;
  if (lead < from) return FOR_IT.test(text.slice(list[i]!.end, list[i]!.end + 40));
  const word = bare(list[lead]!.text);
  return !/[.,;]$/.test(list[lead]!.text) && (GIVES.test(word) || TAKES.test(word));
}

/** From the start of each sentence to its end, as places in the list. */
function* sentences(text: string, list: readonly Token[]): Generator<{ from: number; to: number }> {
  for (let from = 0, i = 0; i < list.length; i++) {
    const next = list[i + 1];
    if (next !== undefined && !endsClause(list[i]!) && !text.slice(list[i]!.end, next.start).includes('\n'))
      continue;
    yield { from, to: i };
    from = i + 1;
  }
}

export function given(text: string, list: readonly Token[]): Found[] {
  const found: Found[] = [];
  for (const { from, to } of sentences(text, list)) {
    for (let i = from; i <= to; i++) {
      const t = list[i]!;
      if (!isMade(t.text) || !isHandedOver(text, list, i, from)) continue;
      const around = `${text.slice(list[from]!.start, t.start)} ${text.slice(t.end, list[to]!.end)}`;
      const isThing = [NAMES_A_SERVICE, SIGNS_IN, DEVICE].some((r) => r.test(around));
      const isPlace =
        PLACE.test(around) || list.slice(from, to + 1).some((o) => o !== t && isSite(bare(o.text)));
      if (!isThing && !(isPlace && (isStrong(t.text) || isMixed(t.text)))) continue;
      const { start, end } = trimmed(t);
      found.push({ start, end, kind: WIFI.test(around) ? 'wifi' : 'login', field: 'password', by: 'word' });
    }
  }
  return found;
}
