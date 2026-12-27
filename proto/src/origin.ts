/*
 * One rule for the address of a site or a service, for the daemon, Xinu Host and the apps. `Origin.swift` has the same,
 * and both are held to `vectors/origins-v1.json`. What a browser compares with is written in one way only: lower case,
 * foreign letters as `xn--`, no usual port, nothing behind the host.
 */

/** Names and addresses that only a home network gives out. Nobody else can answer for them, so `http` is taken there. */
const HOME = /\.(?:local|lan|home\.arpa)$|^10\.|^192\.168\.|^172\.(?:1[6-9]|2\d|3[01])\./;
const LABEL = /^(?!-)[a-z\d_-]{1,63}(?<!-)$/;
const FOUR = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?!$)|$)){4}$/;

/** Why something typed is no address that can be kept: it is none, or it is an open one on the internet. */
export type NoOrigin = 'no_site' | 'not_protected';

function hostFits(host: string): boolean {
  const labels = host.split('.');
  if (labels.length < 2 || host.length > 253 || !labels.every((l) => LABEL.test(l))) return false;
  // What ends in a number is an address of four numbers or nothing.
  return !/^\d+$/.test(labels.at(-1) ?? '') || FOUR.test(host);
}

/** Null when `origin` is written as every part here writes one. */
export function faultOf(origin: string): NoOrigin | null {
  const parts = /^(https?):\/\/([^/:?#@]+)(?::([1-9]\d{0,4}))?$/.exec(origin);
  const [, scheme, host = '', port] = parts ?? [];
  if (parts === null || !hostFits(host)) return 'no_site';
  if (port !== undefined && (Number(port) > 65_535 || port === (scheme === 'https' ? '443' : '80')))
    return 'no_site';
  // Without a home there is nobody on the way who could read it.
  return scheme === 'http' && (!HOME.test(host) || (/^\d/.test(host) && !FOUR.test(host)))
    ? 'not_protected'
    : null;
}

/** The address as the owner types it, in the one way it is kept: `Shop.example/basket` is `https://shop.example`. */
export function originOf(typed: string): { origin: string } | { fault: NoOrigin } {
  const text = typed.trim();
  const url = URL.parse(/^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  if (url === null || url.username !== '' || url.password !== '' || /[\s\\]/.test(text))
    return { fault: 'no_site' };
  // `1.2.3` would come out as `1.2.0.3`, which nobody typed.
  if (FOUR.test(url.hostname) && !text.includes(url.hostname)) return { fault: 'no_site' };
  const fault = faultOf(url.origin);
  return fault === null ? { origin: url.origin } : { fault };
}
