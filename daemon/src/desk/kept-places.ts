import type { Reader } from '../engine/rows.ts';
import { MAC_KEPT_PLACES } from '../policy/mac-items.ts';
import { findItem } from '../policy/signed-items.ts';
import { hostOf } from '../web/egress/addresses.ts';

/**
 * Mail and the pages of its accounts. macOS itself speaks to other names of icloud.com all the time, so of that only the
 * pages for a person stand here.
 */
const MAIL: readonly string[] = [
  ...['mail.google.com', 'gmail.com', 'googlemail.com', 'accounts.google.com', 'myaccount.google.com'],
  ...['outlook.com', 'outlook.live.com', 'login.live.com', 'account.live.com', 'hotmail.com'],
  ...['outlook.office.com', 'outlook.office365.com', 'outlook.cloud.microsoft'],
  ...['login.microsoftonline.com', 'login.microsoft.com', 'account.microsoft.com', 'myaccount.microsoft.com'],
  ...['www.icloud.com', 'account.apple.com', 'appleid.apple.com', 'idmsa.apple.com'],
  ...['mail.yahoo.com', 'login.yahoo.com', 'mail.aol.com', 'login.aol.com'],
  ...['proton.me', 'protonmail.com', 'fastmail.com', 'hey.com', 'tuta.com', 'tutanota.com', 'mail.com'],
  ...['gmx.com', 'gmx.net', 'gmx.de', 'gmx.at', 'gmx.ch', 'web.de', 'posteo.de', 'mailbox.org'],
  ...['email.t-online.de', 'mail.zoho.com', 'accounts.zoho.com', 'mail.zoho.eu', 'accounts.zoho.eu'],
  ...['mail.yandex.com', 'passport.yandex.com', 'mail.yandex.ru', 'passport.yandex.ru', 'mail.ru'],
  ...[
    'mail.qq.com',
    'mail.163.com',
    'mail.naver.com',
    'nid.naver.com',
    'login.xfinity.com',
    'mail.orange.fr',
    'laposte.net',
  ],
];
/** Banks, brokers and purses. Of those that also serve the checkout of other shops, only the pages of the account. */
const MONEY: readonly string[] = [
  ...['chase.com', 'jpmorgan.com', 'bankofamerica.com', 'wellsfargo.com', 'citi.com', 'citibank.com'],
  ...['usbank.com', 'capitalone.com', 'pnc.com', 'truist.com', 'td.com', 'tdbank.com', 'ally.com'],
  ...['americanexpress.com', 'discover.com', 'marcus.com', 'sofi.com', 'chime.com', 'navyfederal.org'],
  ...['usaa.com', 'citizensbank.com', 'regions.com', '53.com', 'key.com', 'huntington.com', 'mtb.com'],
  ...['synchrony.com', 'synchronybank.com', 'mercury.com', 'brex.com', 'ramp.com'],
  ...['schwab.com', 'fidelity.com', 'vanguard.com', 'etrade.com', 'interactivebrokers.com', 'robinhood.com'],
  ...[
    'paypal.com',
    'venmo.com',
    'cash.app',
    'wise.com',
    'revolut.com',
    'dashboard.stripe.com',
    'app.klarna.com',
  ],
  ...['coinbase.com', 'kraken.com', 'binance.com', 'gemini.com', 'crypto.com', 'bitstamp.net', 'okx.com'],
  ...['hsbc.com', 'hsbc.co.uk', 'barclays.co.uk', 'barclays.com', 'lloydsbank.co.uk', 'lloydsbank.com'],
  ...['halifax.co.uk', 'natwest.com', 'rbs.co.uk', 'santander.co.uk', 'santander.com', 'nationwide.co.uk'],
  ...['tsb.co.uk', 'monzo.com', 'starlingbank.com', 'firstdirect.com', 'aib.ie', 'bankofireland.com'],
  ...['deutsche-bank.de', 'commerzbank.de', 'postbank.de', 'sparkasse.de', 'dkb.de', 'ing.de', 'ing.com'],
  ...['comdirect.de', 'consorsbank.de', 'targobank.de', 'vr.de', 'n26.com', 'traderepublic.com', 'gls.de'],
  ...[
    'ubs.com',
    'postfinance.ch',
    'zkb.ch',
    'raiffeisen.ch',
    'raiffeisen.at',
    'erstebank.at',
    'bankaustria.at',
  ],
  ...[
    'bnpparibas.com',
    'mabanque.bnpparibas',
    'societegenerale.fr',
    'credit-agricole.fr',
    'labanquepostale.fr',
  ],
  ...[
    'boursorama.com',
    'caisse-epargne.fr',
    'creditmutuel.fr',
    'ing.nl',
    'rabobank.nl',
    'abnamro.nl',
    'bunq.com',
  ],
  ...['kbc.be', 'belfius.be', 'bbva.es', 'bbva.com', 'caixabank.es', 'bancosantander.es', 'unicredit.it'],
  ...[
    'intesasanpaolo.com',
    'nordea.com',
    'danskebank.dk',
    'danskebank.com',
    'swedbank.se',
    'seb.se',
    'dnb.no',
  ],
  ...['rbcroyalbank.com', 'scotiabank.com', 'bmo.com', 'cibc.com', 'tangerine.ca', 'desjardins.com'],
  ...['commbank.com.au', 'westpac.com.au', 'nab.com.au', 'anz.com', 'anz.com.au', 'asb.co.nz', 'dbs.com.sg'],
];
const SHIPPED: ReadonlySet<string> = new Set([...MAIL, ...MONEY]);

/** What the owner's own list may hold. */
export const MOST_PLACES = 200;
/** The names of such a list as they are kept, or null when it is none. */
export function placesIn(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > MOST_PLACES) return null;
  const hosts = value.map((v) => (typeof v === 'string' && /[^.]\.[^.]/.test(v) ? hostOf(v) : null));
  return hosts.every((h) => h !== null) ? hosts : null;
}

/** What the vault, the connected mail and the owner add to the shipped list, in every space: one guest is one computer. */
function ownPlaces(r: Reader): string[] {
  const rows = r
    .prepare(
      `SELECT json_extract(p.value, '$.origin') AS at FROM vault_items i, json_each(i.places) p
         WHERE i.kind = 'bank' AND i.state <> 'removed'
       UNION ALL
       SELECT origin_url FROM accounts WHERE kind = 'mail' AND state <> 'removing'`,
    )
    .all();
  const known = rows.flatMap(({ at }) => {
    const host = typeof at === 'string' ? URL.parse(at)?.hostname : undefined;
    return host === undefined || host === '' ? [] : [host.replace(/^www\./, '')];
  });
  // It only ever closes something, so what stands there counts whatever its signature is worth now.
  return [...known, ...(placesIn(findItem(r, 'thing_setting', MAC_KEPT_PLACES)?.value) ?? [])];
}

/** A bank or a mail service: the bot's own Mac never gets it, or any name below it (R-586, point 14). */
export function isKeptPlace(r: Reader, host: string): boolean {
  const parts = host.split('.');
  const names = parts.map((_, i) => parts.slice(i).join('.'));
  if (names.some((n) => SHIPPED.has(n))) return true;
  const own = new Set(ownPlaces(r));
  return names.some((n) => own.has(n));
}
