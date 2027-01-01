import type { Redactor } from '../../ports.ts';

export interface Masked {
  text: string;
  /** Sign-in codes that were taken out. */
  codes: number;
  /** Links that reset a password or sign somebody in. */
  links: number;
  /** Everything that was taken out, those two included. */
  all: number;
}
export type MaskSecrets = (text: string) => Masked;

export const RESET_HIDDEN = '[reset link hidden]';
export const SIGN_IN_HIDDEN = '[sign-in link hidden]';

const LINK = /https?:\/\/[^\s<>"'`{}|\\^]+/gi;
/** So many characters around a link say what it is for. */
const NEAR = 240;

const RESET =
  /(?:reset|forgot(?:ten)?|recover|change|new|set|choose|create|zur(?:ü|ue)cksetzen|r[ée]initialis\w*|restablecer|reimposta\w*|redefinir)[\s_-]{0,3}(?:(?:your|the|my|a|ihr|dein|votre|tu|su|la|il|de|du|le|mot|sua|senha)[\s_-]{1,3}){0,3}(?:password|passwd|passwort|kennwort|pwd|mot de passe|contrase[ñn]a|passe|pass|senha)|(?:password|passwd|passwort|kennwort|pwd)[\s_-]{0,3}(?:reset|recovery|change|zur(?:ü|ue)cksetzen)/iu;
const SIGN_IN =
  /sign(?:ing)?[\s_-]{0,2}(?:you[\s_-])?in(?![a-z])|log(?:ging)?[\s_-]{0,2}(?:you[\s_-])?in(?![a-z])|magic[\s_-]{0,2}link|(?:verif\w{1,8}|confirm\w{0,5}|activat\w{1,3}|validat\w{1,3})[\s_-]{0,3}(?:(?:that|it|is|you|your|the|this|new)[\s_-]{1,3}){0,4}(?:e-?mail|address|account|identity|device|sign|log|you(?![a-z]))|one[\s_-]time[\s_-]link|passwordless|anmelde[\s_-]?link|einloggen|se connecter|connexion|iniciar sesi[óo]n|(?<![a-z])(?:sso|otp|oauth|2fa|mfa)(?![a-z])/iu;
/** Names under which an address carries something that only its reader may have. */
const KEYS =
  /[?&#;/](?:[a-z_-]{0,20}(?:token|code|key|sig(?:nature)?|hash|otp|nonce|secret|ticket|auth|jwt|session|magic|oob_?code)|t|k|c|h|u|id|upn|data|p)=[^&#]{6,}/i;
/** A piece of a path that nobody has typed: long, and not a row of words. */
const isOpaque = (piece: string): boolean =>
  (piece.length >= 16 &&
    /\d/.test(piece) &&
    /[a-z]/i.test(piece) &&
    !/^[a-z]+(?:[-_][a-z0-9]{1,12})+$/i.test(piece)) ||
  /^[A-Za-z0-9_-]{32,}$/.test(piece);
function hasSecret(url: string): boolean {
  const path = url.replace(/^https?:\/\/[^/?#]*/i, '');
  return KEYS.test(path) || path.split(/[/?#&=.]/).some(isOpaque);
}
/** The words of an address, without its host: `my-login-shop.example` signs nobody in. */
const wordsOf = (url: string): string => {
  const path = url.replace(/^https?:\/\/[^/?#]*/i, '');
  try {
    return decodeURIComponent(path.replaceAll('+', ' '));
  } catch {
    return path;
  }
};

/** What a link is replaced by, or null when it may stay. In doubt it goes. */
function hiddenAs(url: string, around: string): string | null {
  const own = wordsOf(url);
  // The page on which a password is reset is no secret by itself, but nobody needs it from a mail that was not asked for.
  if (RESET.test(own)) return RESET_HIDDEN;
  if (!hasSecret(url)) return null;
  if (RESET.test(around)) return RESET_HIDDEN;
  return SIGN_IN.test(own) || SIGN_IN.test(around) ? SIGN_IN_HIDDEN : null;
}

/** Without the links that let somebody in, and how many those were. */
export function withoutLinks(text: string): { text: string; links: number } {
  let links = 0;
  const without = text.replaceAll(LINK, (url: string, at: number) => {
    const around = `${text.slice(Math.max(0, at - NEAR), at)} ${text.slice(at + url.length, at + url.length + NEAR)}`;
    // Of the links beside it only their words count, and not what stands in their addresses.
    const hidden = hiddenAs(url, around.replaceAll(LINK, ' '));
    if (hidden === null) return url;
    links += 1;
    const end = /[.,;:!?)\]]*$/.exec(url)?.[0] ?? '';
    return `${hidden}${end}`;
  });
  return { text: without, links };
}

/**
 * Takes out of a text from outside whatever lets somebody in (rule 16). Codes, passwords, tokens and keys are found by the
 * redactor that everything else goes through, so there is one set of patterns for them; here only the two kinds of link
 * are added, which are secrets for as long as nobody has opened them.
 */
export const masker =
  (redactor: Pick<Redactor, 'redact'>): MaskSecrets =>
  (text) => {
    const { text: without, links } = withoutLinks(text);
    // A mail is of no conversation. What a tool brings of one is cleaned as its result, with the talk that asked.
    const { text: clean, hits } = redactor.redact(without, 'store', { thread: null });
    const count = (of: typeof hits): number => of.reduce((n, h) => n + h.count, 0);
    const codes = count(hits.filter((h) => h.kind === 'one_time_code'));
    return { text: clean, codes, links, all: links + count(hits) };
  };
