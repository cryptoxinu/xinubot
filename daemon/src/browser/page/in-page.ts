import type { Dom, DomDocument, DomTree } from './dom.ts';

/**
 * What runs in a page. Each function is sent there as text, so it uses nothing from outside itself. A page can change
 * what these functions see, as it can change what a person sees. Nothing they return makes an act less strict than its
 * name and its form say, and no address or origin that a rule hangs on is taken from here (`tab.ts`).
 */

export interface RawValue {
  label: string;
  /** `null`: a secret. Then only `isFilled` is told. */
  value: string | null;
  isFilled: boolean;
  /** What goes out for it, where that is something else than what is shown. */
  sends?: string;
}
/** What a field asks for, as the page calls it. Code reads these words by its own lists (`page-words.ts`). */
export interface RawAsk {
  /** Its label or what stands in it while it is empty. */
  label: string;
  /** What the site calls it for itself. */
  own: string;
  token: string;
  type: string;
  /** Somebody wrote in it. */
  isTyped: boolean;
  /** Something stands in it, whoever put it there. */
  isFilled: boolean;
}
export interface RawForm {
  /** False for the nearest part of the page with fields, when there is no form around the control. */
  isReal: boolean;
  method: string;
  action: string;
  isSearch: boolean;
  hasTypedText: boolean;
  /** The texts that stand in its text fields and that the page did not put there. No secret is among them. */
  typed: string[];
  hasTypedSecret: boolean;
  submits: string[];
  passwordFields: number;
  fields: RawValue[];
  /** Its fields that a person sees. */
  asks: RawAsk[];
  /** The names of what goes with it and stands nowhere on the page. */
  hidden: string[];
}
export interface RawControl {
  tag: string;
  inputType: string;
  visibleText: string;
  /** What it says of itself to a reader of the screen. */
  ownLabel: string;
  /** What the page calls it for itself. */
  name: string;
  href: string;
  submits: boolean;
  opensMenu: boolean;
  isPaging: boolean;
  isTab: boolean;
  isCalendar: boolean;
  opensFileChooser: boolean;
  inNotice: boolean;
  /** That dialog or banner says of itself that it is about cookies or consent. */
  inConsent: boolean;
  isSecret: boolean;
  isFilled: boolean;
  value: string;
  /** Of a list of choices: the text of the chosen ones, of which the value is a sign for the site alone. */
  chosen: string;
  isChecked: boolean;
  /** The texts of the calendar, the list or the dialog that it stands in, and of what stands around that. */
  around: string[];
  /** The text of the panel of filters in which it stands, or in which stands what opened its list. */
  filter: string | null;
  /** The text field that opened the list of which it is an entry. */
  askedBy: RawAsk | null;
  /** Null for what takes no text and no choice of a list. */
  ask: RawAsk | null;
  /** Letters that are typed in it stand in it. */
  takesText: boolean;
  form: RawForm | null;
  /** Which form of its document it belongs to. Empty: none. */
  formPlace: string;
  /** A click on it sends a form or leads to another page, whatever its role says of it. */
  fires: boolean;
  /** What it sends is answered in another window or frame. */
  leavesTo: string;
}

export function readControl(el: Dom): RawControl {
  const tagOf = (e: Dom): string => e.tagName.toLowerCase();
  const cut = (s: unknown, n: number): string =>
    typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, n) : '';
  const list = (x: ArrayLike<Dom>): Dom[] => Array.prototype.slice.call(x) as Dom[];
  /** What the page says beside a field: its labels, and what `aria-labelledby` names. */
  const labelsOf = (e: Dom): string[] => [
    ...(e.getAttribute('aria-labelledby') ?? '')
      .split(/\s+/)
      .map((id) => (id === '' ? '' : (e.ownerDocument.getElementById(id)?.textContent ?? ''))),
    ...(e.labels == null ? [] : list(e.labels).map((l) => l.innerText ?? '')),
  ];
  const secret = (e: Dom): boolean => {
    if (!['input', 'textarea'].includes(tagOf(e))) return false;
    const type = e.type ?? '';
    if (type === 'password') return true;
    if (['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'file', 'range', 'color'].includes(type))
      return false;
    const complete = (e.getAttribute('autocomplete') ?? '').toLowerCase();
    if (
      /(?:^|\s)(?:current-password|new-password|one-time-code|cc-(?!name|given|family)[\w-]+)/.test(complete)
    )
      return true;
    // Boxes for one letter each, side by side, are for a code.
    const single = 'input[maxlength="1"]';
    if (
      e.matches(single) &&
      (e.closest('form, fieldset, [role=group], body')?.querySelectorAll(single).length ?? 0) >= 4
    )
      return true;
    // `otpCode`, `user[pass]` and `sms_code` in single words, small and without accents.
    const words = (s: string | null | undefined): string =>
      (s ?? '')
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .replace(/([a-z])(\d)/gi, '$1 $2')
        .normalize('NFD')
        .replace(/\p{M}/gu, '')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim()
        .toLowerCase();
    const own = [e.name, e.id].map(words);
    // A whole sentence beside a field speaks of more than the field.
    const seen = [e.getAttribute('aria-label'), e.getAttribute('placeholder'), ...labelsOf(e)]
      .map(words)
      .filter((w) => w.length <= 80);
    const all = [...own, ...seen];
    if (
      // A ski pass has a label with that word too, so these count only in what the site itself calls the field.
      own.some((w) =>
        /^(?:(?:user|login|account|admin|my|new|old|current) )*pass(?: \d)?$|\btoken\b|^(?:cc|ccn|pan)(?: \d)?$/.test(
          w,
        ),
      ) ||
      all.some((w) =>
        /passw|passcode|passphrase|\bpwd\b|kennwort|contrase|mot de passe|\bt?otp(?:code)?\b|one ?time|\bcvv|\bcvc|csc\b|cc ?num|\biban\b|\bpin\b|\bpuk\b|\bm?tan\b|\bmfa|\b2 ?fa\b|(?:verification|verify|security|sms|auth(?:entication)?|authenticator|login|recovery|backup|confirm(?:ation)?|einmal|wiederherstellungs) ?code|(?:sicherheits|bestatigungs|prufungs?)code|code de (?:verification|confirmation|securite|secours|recuperation)|code a usage unique|codigo de (?:verificacion|confirmacion|seguridad|recuperacion|respaldo|un solo uso)|routing ?number|\bssn\b|social security|(?:api|private|secret) ?key|client ?secret|mnemonic|(?:seed|recovery) ?phrase|pass(?:port)? ?(?:number|num|no|nr)\b|passport ?id|passnummer|reisepass|numero de (?:passeport|pasaporte)/.test(
          w,
        ),
      ) ||
      // Six boxes, one for each sign of a code.
      all.some((w) =>
        /^(?:(?:code|pin) )?(?:digit|character|ziffer|zeichen|chiffre|digito|cifra) \d(?: \w+ \d)?$/.test(w),
      )
    )
      return true;
    // A number of a customer, a contract or a discount is what a search for a price asks for (BW-10). Only a whole word
    // right beside "code" or "number" says so: "confirm" holds "firm", and "generated" holds "rate" (T-1).
    const names = (what: string): boolean => {
      const more = '(?:(?:more|plus|club|bonus|rewards?|program|programme|programm|or|and) )*';
      const tail =
        '(?:codes?|numbers?|num|no|nr|ids?|accounts?|cards?|nummer|karte|kontonummer|kartennummer|konto)';
      const head =
        '(?:codes?|codigo|numero|carte|tarjeta|compte|cuenta|id)(?: (?:de|du|des|del|d|la|le|l|el))*';
      const is = new RegExp(
        `^(?:${what})(?: (?:club|program|programme|programm|optional))*$|\\b(?:${what})(?:s? |s?)${more}${tail}\\b|\\b${head} (?:${what})\\b`,
      );
      return all.some((w) => is.test(w));
    };
    // A code that somebody was sent or that a program made is a secret, whatever else stands beside the field.
    const isProof = all.some((w) =>
      /\b(?:confirm|verif|generat|generier|authent|bestatig|erzeugt|genere|envoy)|\b(?:app|sms|sent|send|texted|received|gesendet|geschickt|erhalten|recu|enviado|enviamos|recibido)\b/.test(
        w,
      ),
    );
    const isOfLoyalty = (): boolean =>
      !isProof &&
      names(
        'loyalty|member|membership|frequent|flyer|miles|discount|mitglied|kunden|vielflieger|meilen|bonus|vorteil|rabatt|fidelite|membre|reduction|fidelidad|socio|descuento',
      );
    const isOfCustomer = (): boolean =>
      !isProof &&
      names(
        'company|corporate|corporation|business|employer|loyalty|member|membership|frequent|flyer|miles|contract|discount|promo|promotion|promotional|coupon|voucher|offer|rates?|customer|agency|partner|gift|referral|invite|invitation|firm|firma|firmen|firmenkunden|unternehmen|mitglied|kunden|vielflieger|meilen|vertrag|rabatt|gutschein|aktion|entreprise|societe|fidelite|membre|client|contrat|remise|reduction|empresa|fidelidad|socio|cliente|contrato|descuento|cupon',
      );
    const about = all.join(' | ');
    const card = all.some((w) =>
      /(?:card|creditcard) ?(?:number|num|no|nr)\b|^credit ?card$|kartennummer|numero de (?:la )?(?:carte|tarjeta)/.test(
        w,
      ),
    );
    if (card)
      return /credit|debit|kredit|bank|bancaire|bancari|visa|mastercard|amex/.test(about) || !isOfLoyalty();
    if (/\b(?:bank|checking|savings|bankkonto)\b/.test(about) && /account|konto/.test(about)) return true;
    if (all.some((w) => /account ?(?:number|num|no)\b|kontonummer|numero de (?:compte|cuenta)/.test(w)))
      return !isOfCustomer();
    const isOfPlace = (): boolean =>
      !isProof &&
      names(
        'post|postal|zip|plz|country|area|dial|dialing|dialling|region|state|city|airport|station|iata|currency|language|booking|reservation|product|item|article|course|class|track|tracking|land|lander|landes|vorwahl|flughafen|wahrung|sprache|buchung|artikel|pays|indicatif|aeroport|devise|langue|produit|pais|prefijo|aeropuerto|moneda|idioma|reserva|producto',
      );
    return own.some((w) => /^code(?: \d)?$/.test(w)) && !isOfCustomer() && !isOfPlace();
  };
  const TEXT =
    'textarea, [contenteditable=""], [contenteditable="true"], input:not([type]), input[type=text], input[type=search], input[type=email], input[type=tel], input[type=url], input[type=number], input[type=password], input[type=date], input[type=time], input[type=month], input[type=datetime-local]';
  /** The value of an entry of a list is a number, and says nothing. */
  const valueOf = (e: Dom): string => {
    if (e.isContentEditable === true) return cut(e.innerText, 10_000);
    const value: unknown = e.value;
    return typeof value === 'string' ? value.slice(0, 10_000) : '';
  };
  const labelOf = (e: Dom): string => {
    const said = labelsOf(e).join(' ');
    for (const x of [e.getAttribute('aria-label'), said, e.getAttribute('placeholder'), e.name, e.id])
      if (cut(x, 200) !== '') return cut(x, 200);
    return tagOf(e);
  };
  const nameOf = (e: Dom): string =>
    cut(e.getAttribute('aria-label') ?? '', 200) ||
    cut(e.innerText, 200) ||
    cut(
      ['submit', 'image', 'button'].includes(e.type ?? '') ? (e.value ?? e.getAttribute('alt')) : '',
      200,
    ) ||
    cut(e.getAttribute('title'), 200);
  const sends = (e: Dom): boolean =>
    (tagOf(e) === 'button' && (e.type ?? 'submit') === 'submit') ||
    (tagOf(e) === 'input' && ['submit', 'image'].includes(e.type ?? ''));

  /** The form that it belongs to, also over the edge of a part of the page with a tree of its own. */
  const formOf = (x: Dom): Dom | null => {
    for (let at: Dom | null = x; at !== null; at = at.getRootNode().host ?? null) {
      const found = at.form ?? at.closest('form');
      if (found !== null) return found;
    }
    return null;
  };
  /** Which form of the document it is. Empty: none. */
  const placeOf = (x: Dom | null): string => {
    let place = '';
    for (let at = x; at !== null; at = at.getRootNode().host ?? null) {
      const same = at.getRootNode().querySelectorAll?.(at === x ? 'form' : '*') ?? [];
      place = `/${(Array.prototype.slice.call(same) as Dom[]).indexOf(at)}${place}`;
    }
    return place;
  };
  const isSeen = (e: Dom): boolean =>
    e.getBoundingClientRect().width > 1 &&
    e.getBoundingClientRect().height > 1 &&
    e.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const typeOf = (e: Dom): string =>
    e.isContentEditable === true ? 'textarea' : tagOf(e) === 'input' ? (e.type ?? '') : tagOf(e);
  const askOf = (e: Dom): RawAsk => ({
    ...{ label: labelOf(e), own: cut(`${e.name ?? ''} ${e.id}`, 200) },
    ...{ token: cut(e.getAttribute('autocomplete'), 80), type: typeOf(e) },
    isTyped: e.matches(TEXT) && valueOf(e) !== '' && valueOf(e) !== (e.defaultValue ?? ''),
    isFilled: e.matches(TEXT) && valueOf(e) !== '',
  });

  // What a press on something inside a button or a link really presses.
  const pressed = el.closest('button, a[href], area[href], input, select, textarea, summary, label') ?? el;
  const link = el.closest('a[href], area[href]');
  /** Also over the edge of a part of the page that has a tree of its own. */
  const around = (from: Dom, selector: string): Dom | null => {
    for (let at: Dom | null = from; at !== null; at = at.getRootNode().host ?? null) {
      const found = at.closest(selector);
      if (found !== null) return found;
    }
    return null;
  };
  // A list of places or of classes often stands apart from the form, and what opened it names it.
  const isEntry = ['option', 'menuitemradio', 'menuitemcheckbox'].includes(el.getAttribute('role') ?? '');
  const box = isEntry ? around(el, '[role=listbox], [role=menu]') : null;
  const opens = (e: Dom, id: string): boolean =>
    ['aria-controls', 'aria-owns'].some((a) => (e.getAttribute(a) ?? '').split(/\s+/).includes(id));
  const rooms: { querySelectorAll?: (selector: string) => ArrayLike<Dom> }[] =
    box === null || box.id === '' ? [] : [box.getRootNode(), el.ownerDocument];
  const asker =
    rooms
      .flatMap((r) => list(r.querySelectorAll?.('[aria-controls], [aria-owns]') ?? []))
      .find((e) => opens(e, box?.id ?? '')) ?? null;
  const ownForm = pressed.form ?? pressed.closest('form');
  const real = ownForm ?? asker?.form ?? asker?.closest('form') ?? null;
  const near = (): Dom | null => {
    for (let at = el.parentElement; at !== null; at = at.parentElement)
      if (list(at.querySelectorAll(TEXT)).some((f) => f !== el)) return at;
    return null;
  };
  const holder = real ?? near();
  let form: RawForm | null = null;
  if (holder !== null) {
    const elements = real === null ? null : (real.elements ?? null);
    const within = list(elements ?? holder.querySelectorAll('input, textarea, select, button'));
    const editable = list(holder.querySelectorAll('[contenteditable=""], [contenteditable="true"]'));
    const all = [...within, ...editable];
    const texts = all.filter((e) => e.matches(TEXT));
    const typed = texts.filter((e) => valueOf(e) !== '' && valueOf(e) !== (e.defaultValue ?? ''));
    const buttons = all.filter(sends);
    const own = sends(pressed) && pressed.hasAttribute('formaction') ? pressed.formAction : undefined;
    const action = own ?? (typeof real?.action === 'string' ? real.action : real?.getAttribute('action'));
    const named = texts.filter((e) => /^(?:q|s|query|search|suche|recherche|buscar?)$/i.test(e.name ?? ''));
    const shown = all.filter((e) => !sends(e) && !['hidden', 'button', 'reset'].includes(e.type ?? ''));
    form = {
      isReal: real !== null,
      method: (pressed.getAttribute('formmethod') ?? real?.getAttribute('method') ?? 'get').toLowerCase(),
      action: action ?? el.ownerDocument.location.href,
      // Without a form the fields around it say nothing: a page with a search box is no search as a whole.
      isSearch:
        (asker ?? el).closest('[role=search], search') !== null ||
        (real !== null &&
          (texts.some((e) => e.type === 'search') || (texts.length === 1 && named.length === 1))),
      hasTypedText: typed.length > 0,
      typed: typed.filter((e) => !secret(e)).map(valueOf),
      hasTypedSecret: typed.some(secret),
      submits: buttons.map(nameOf),
      passwordFields: all.filter((e) => e.type === 'password').length,
      hidden: all.filter((e) => e.type === 'hidden').map((e) => cut(e.name, 60)),
      fields: shown.slice(0, 100).map((e) => {
        const isChoice = ['checkbox', 'radio'].includes(e.type ?? '');
        const chosen = e.options === undefined ? null : list(e.options);
        const value = isChoice
          ? e.checked === true
            ? 'on'
            : 'off'
          : chosen === null
            ? valueOf(e)
            : chosen
                .map((x) => x as Dom & { text: string; selected: boolean })
                .filter((x) => x.selected)
                .map((x) => cut(x.text, 200))
                .join(', ');
        const sent = isChoice ? (e.checked === true ? (e.value ?? '') : '') : (e.value ?? '');
        return {
          ...{ label: labelOf(e), value: secret(e) ? null : value.slice(0, 2000), isFilled: value !== '' },
          ...(secret(e) || sent === '' || sent === value ? {} : { sends: sent.slice(0, 2000) }),
        };
      }),
      asks: shown.filter(isSeen).slice(0, 100).map(askOf),
    };
  }

  const isInput = tagOf(el) === 'input';
  const PRESSED =
    'button, a, summary, label, select, [role=button], [role=link], [role=menuitem], [role=checkbox], [role=radio], [role=switch], [role=option], [role=tab]';
  const takesText =
    tagOf(el) === 'textarea' ||
    (isInput &&
      ['text', 'search', 'email', 'tel', 'url', 'number', 'password', 'date', 'time', 'month', 'week']
        .concat('datetime-local', 'color', 'range')
        .includes((el.type ?? '') || 'text')) ||
    (!isInput && el.isContentEditable === true && el.closest(PRESSED) === null);
  const popup = pressed.getAttribute('aria-haspopup') ?? el.getAttribute('aria-haspopup');
  const role = el.getAttribute('role') ?? pressed.getAttribute('role') ?? '';
  const paging = el.closest(
    'nav[aria-label*="pag" i], [role=navigation][aria-label*="pag" i], nav[class*="pagination" i], ul[class*="pagination" i]',
  );
  const notice = el.closest(
    'dialog, [role=dialog], [role=alertdialog], [aria-modal=true], [id*=cookie i], [class*=cookie i], [id*=consent i], [class*=consent i], [class*=gdpr i]',
  );
  const consent = el.closest(
    '[id*=cookie i], [class*=cookie i], [id*=consent i], [class*=consent i], [class*=gdpr i]',
  );
  /** From the inside to the outside. A day in a calendar says what it is by itself. */
  const picker =
    '[role=dialog], [role=alertdialog], [aria-modal=true], dialog, [role=listbox], [role=menu], [class*=calendar i], [class*=datepicker i], [class*=passenger i], [class*=traveler i], [class*=traveller i], [class*=guests i]';
  const stands: string[] = [];
  let at = role === 'gridcell' ? null : around(el, picker);
  while (at !== null && stands.length < 6) {
    stands.push(`${cut(at.getAttribute('aria-label'), 200)}\n${(at.innerText ?? '').slice(0, 8000)}`);
    const outside: Dom | null = at.parentElement ?? at.getRootNode().host ?? null;
    at = outside === null ? null : around(outside, picker);
  }
  // A mark on the whole page says nothing of one tick on it.
  const panel = (asker ?? el).closest(
    '[class*=filter i]:not(html, body, main), [id*=filter i]:not(html, body, main), [aria-label*=filter i]:not(html, body, main), [class*=facet i]:not(html, body, main)',
  );
  const label = pressed.matches('label') ? pressed : null;
  const file = (e: Dom | null): boolean => e?.type === 'file';
  const filled = pressed.type === 'checkbox' || pressed.type === 'radio' ? '' : valueOf(pressed);
  const mine = formOf(pressed);
  const FIRES = 'button, input[type=submit], input[type=image], a[href], area[href]';
  const fires = ((): boolean => {
    for (let at = around(el, FIRES); at !== null; at = at.parentElement && around(at.parentElement, FIRES))
      if (!['BUTTON', 'INPUT'].includes(at.tagName) || (sends(at) && formOf(at) !== null)) return true;
    return false;
  })();
  const goesTo =
    pressed.getAttribute('formtarget') ??
    mine?.getAttribute('target') ??
    list(el.ownerDocument.querySelectorAll('base[target]'))[0]?.getAttribute('target') ??
    '';
  return {
    tag: tagOf(pressed),
    inputType: tagOf(pressed) === 'input' ? (pressed.type ?? '') : '',
    visibleText:
      cut(pressed.innerText, 200) ||
      (['submit', 'button'].includes(pressed.type ?? '') ? cut(filled, 200) : ''),
    ownLabel: cut(el.getAttribute('aria-label'), 200),
    href: typeof link?.href === 'string' ? link.href : (link?.getAttribute('href') ?? ''),
    submits: ownForm !== null && sends(pressed),
    opensMenu:
      (popup !== null && popup !== 'false') ||
      el.hasAttribute('aria-expanded') ||
      tagOf(pressed) === 'summary',
    isPaging:
      real === null && (paging !== null || ['next', 'prev'].includes(link?.getAttribute('rel') ?? '')),
    isTab: role === 'tab',
    isCalendar:
      !sends(pressed) &&
      el.closest('[role=grid], [role=gridcell], table[class*=calendar i], [class*=datepicker i]') !== null &&
      /^(?:\d{1,2}\b|next|prev|weiter|zuruck|zurück|suivant|siguiente|anterior|précédent|.*\b20\d\d\b)/i.test(
        cut(el.getAttribute('aria-label'), 80) || cut(el.innerText, 80),
      ),
    opensFileChooser:
      file(pressed) ||
      (label !== null && list(label.querySelectorAll('input')).some(file)) ||
      file(label === null ? null : label.ownerDocument.getElementById(label.getAttribute('for') ?? '')),
    inNotice: notice !== null,
    inConsent: consent !== null && /cookie/i.test(consent.innerText ?? consent.textContent ?? ''),
    isSecret: secret(pressed),
    isFilled: filled !== '',
    value: secret(pressed) ? '' : filled.slice(0, 2000),
    chosen:
      pressed.options === undefined
        ? ''
        : list(pressed.options)
            .map((x) => x as Dom & { text: string; selected: boolean })
            .filter((x) => x.selected)
            .map((x) => cut(x.text, 200))
            .join(', '),
    name: pressed.name ?? '',
    isChecked: pressed.checked === true || el.getAttribute('aria-checked') === 'true',
    around: stands,
    filter: panel === null ? null : (panel.innerText ?? '').slice(0, 8000),
    askedBy: asker?.matches(TEXT) === true ? askOf(asker) : null,
    ask: pressed.matches(TEXT) || tagOf(pressed) === 'select' ? askOf(pressed) : null,
    takesText,
    form,
    ...{ formPlace: placeOf(mine), fires },
    leavesTo: sends(pressed) && !/^(?:|_self|_top|_parent)$/i.test(goesTo) ? goesTo.slice(0, 100) : '',
  };
}

/** What an arrow key would change in this document now. `frame`: the focus is further inside. */
export function readFocus(): 'choice' | 'frame' | 'other' {
  type Holder = { activeElement?: Dom | null } | null;
  let at = document.activeElement;
  for (let next = at; next != null; next = (next.shadowRoot as Holder)?.activeElement ?? null) at = next;
  if (at === null) return 'other';
  if (at.matches('iframe, frame')) return 'frame';
  const choice =
    'select, input[type=radio], input[type=range], input[type=number], [role=slider], [role=radio], [role=radiogroup], [role=spinbutton], [role=option], [role=listbox], [role=menuitemradio]';
  // Nobody can look into a part of a page that is closed.
  return at.matches(choice) || at.tagName.includes('-') ? 'choice' : 'other';
}

/** Holds this document to a policy from now on, beside its own, and says of which origin it is. */
export function keepIn(policy: string): string {
  const meta = document.createElement('meta');
  meta.setAttribute('http-equiv', 'Content-Security-Policy');
  meta.setAttribute('content', policy);
  (document.head ?? document.documentElement).prepend(meta);
  // Of a part that is shut off from its own site `location` would still name that site.
  return (globalThis as unknown as { origin: string }).origin;
}

/** Hides what stands in a field, and gives the style that it had. */
export function cover(el: unknown): string {
  const { style } = el as Dom;
  const before = style.cssText;
  const how = {
    transition: 'none',
    '-webkit-text-security': 'disc',
    '-webkit-text-fill-color': 'transparent',
  };
  for (const [name, value] of Object.entries(how)) style.setProperty(name, value, 'important');
  return before;
}
/** The same for a part of the page that nobody can read: all of it is left out. */
export function coverWhole(this: unknown): string {
  const { style } = this as Dom;
  const before = style.cssText;
  for (const [name, value] of Object.entries({ transition: 'none', opacity: '0', visibility: 'hidden' }))
    style.setProperty(name, value, 'important');
  return before;
}
export function uncover(el: unknown, before: string): void {
  (el as Dom).style.cssText = before;
}

/** Elements that take up room, hold nothing that can be read and could have a closed part. The first forty of them. */
export function maybeClosed(): Dom[] {
  const tags =
    'article aside blockquote body div footer h1 h2 h3 h4 h5 h6 header main nav p section span'.split(' ');
  const found: Dom[] = [];
  for (const e of Array.prototype.slice.call(document.querySelectorAll('body *')) as Dom[]) {
    const tag = e.tagName.toLowerCase();
    if (e.shadowRoot !== null || !(tag.includes('-') || tags.includes(tag))) continue;
    if (!tag.includes('-') && (e.childElementCount > 0 || (e.textContent ?? '').trim() !== '')) continue;
    const box = e.getBoundingClientRect();
    if (box.width < 20 || box.height < 8) continue;
    if (found.push(e) === 40) break;
  }
  return found;
}

/** Whether this document wants somebody to sign in, as a person would see it. */
export function readSignIn(codeWords: string): 'form' | 'link' | null {
  const list = (s: string): Dom[] => Array.prototype.slice.call(document.querySelectorAll(s)) as Dom[];
  const isSeen = (e: Dom): boolean =>
    e.getBoundingClientRect().width > 1 &&
    e.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const says = (e: Dom): boolean =>
    /^(?:sign ?in|log ?in|log ?on|anmelden|einloggen|se connecter|connexion|s.identifier|iniciar sesi[oó]n|acceder|entrar)(?: now| jetzt)?$/i.test(
      (e.innerText || e.value || e.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim(),
    );
  const code =
    'input[type=password], input[autocomplete~=one-time-code], input[autocomplete~=current-password]';
  if (list(code).some(isSeen)) return 'form';
  // A field for a code that says so by its name alone.
  const isCode = (e: Dom): boolean => {
    const named = ['name', 'id', 'aria-label', 'placeholder'].map((n) => e.getAttribute(n) ?? '');
    const labels = (Array.prototype.slice.call(e.labels ?? []) as Dom[]).map((l) => l.innerText);
    const words = [...named, ...labels].map((s = '') =>
      s.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[^\p{L}\p{N}]+/gu, ' '),
    );
    return new RegExp(codeWords).test(words.join(' | ').toLowerCase());
  };
  const texts = 'input[type=text], input[type=tel], input[type=number], input:not([type])';
  if (list(texts).some((e) => isSeen(e) && isCode(e))) return 'form';
  const buttons = list('button, input[type=submit], a[href], [role=button]').filter(
    (e) => isSeen(e) && says(e),
  );
  const asks =
    'input[type=text], input[type=email], input[type=tel], input:not([type]), input[autocomplete~=username]';
  // The first of two steps: a field for who it is, alone, and a button that goes on.
  const whoIs = 'input[type=email], input[autocomplete~=username], input[autocomplete~=email]';
  const goesOn = (e: Dom): boolean =>
    /^(?:next|continue|weiter|fortfahren|suivant|continuer|siguiente|continuar)$/i.test(
      (e.innerText || e.value || e.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim(),
    );
  const isFirstStep = list('button, input[type=submit], [role=button]').some((b) => {
    if (!isSeen(b) || !goesOn(b)) return false;
    const around = b.closest('form') ?? document.body;
    const fields = (Array.prototype.slice.call(around?.querySelectorAll(asks) ?? []) as Dom[]).filter(isSeen);
    return fields.length === 1 && fields[0]?.matches(whoIs) === true;
  });
  if (isFirstStep) return 'form';
  const inForm = buttons.some((b) => {
    const form = b.closest('form');
    return form !== null && (Array.prototype.slice.call(form.querySelectorAll(asks)) as Dom[]).some(isSeen);
  });
  return inForm ? 'form' : buttons.length > 0 ? 'link' : null;
}

/** What a person meets at this place of the window; without a place, what the keyboard writes into. */
export function controlAt(at: { x: number; y: number } | null): Dom | null {
  const el = at === null ? document.activeElement : document.elementFromPoint(at.x, at.y);
  return el?.closest('button, a[href], input, select, textarea, summary, [role], [contenteditable]') ?? el;
}

/** Whether a click so far from its upper left corner meets it, or something inside it. */
export function isMet(el: unknown, at: { x: number; y: number }): boolean {
  const own = el as Dom;
  const tree = own.getRootNode() as { elementFromPoint?: (x: number, y: number) => Dom | null };
  const { left, top } = own.getBoundingClientRect();
  const hit = tree.elementFromPoint?.(left + at.x, top + at.y) ?? null;
  return hit !== null && (hit === own || own.contains(hit));
}

/**
 * While fields are filled in no form of this document is sent, whoever wants it: a box that is a button, a list that sends
 * by itself, or a script. What this gives back tells how often that was tried, and takes the stop away again.
 */
export function stopSending(): { tried: () => number; end: () => void } {
  let count = 0;
  const stop = (e: { preventDefault(): void; stopImmediatePropagation(): void }): void => {
    count += 1;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  addEventListener('submit', stop, true);
  return {
    tried: () => {
      const was = count;
      count = 0;
      return was;
    },
    end: () => {
      removeEventListener('submit', stop, true);
    },
  };
}

/**
 * While somebody writes in a chat no document of it opens a line that stays open: nobody could hold back what goes through
 * it. What this gives back tells how often that was tried, and gives the page its lines back.
 */
export function stopLines(): { tried: () => number; end: () => void } {
  let count = 0;
  const all = globalThis as unknown as Record<string, unknown>;
  const names = ['WebSocket', 'WebTransport', 'RTCPeerConnection', 'webkitRTCPeerConnection'];
  const was = names.filter((n) => typeof all[n] === 'function').map((n) => [n, all[n]] as const);
  const none = function (): never {
    count += 1;
    throw new Error('no line can be opened now');
  };
  for (const [n] of was) all[n] = none;
  return {
    tried: () => count,
    end: () => {
      for (const [n, own] of was) all[n] = own;
    },
  };
}

/** One piece of what a window is made of. `n`: which one it is. Another one with the same words has another number. */
export interface RawPlace {
  /** `3/1`: the third one, whose text was written anew once. */
  n: string;
  /** What it says. Empty for a field, and for what the page calls the window. */
  text: string;
  /** Such a name, of the very part of the page in which somebody writes: its address, or an element around the field. */
  holds?: true;
}
/**
 * Tells the pieces of a window apart by what they are and not by what they say: a chat that is replaced by another one
 * greets with the same words, and those are other pieces of the page then. With them goes by what name the page calls it, as
 * in its address or beside an element. Nothing at all: there are too many of them to tell.
 */
export function watchPlaces(): { now: () => RawPlace[] } {
  const list = <T>(x: ArrayLike<T>): T[] => Array.prototype.slice.call(x) as T[];
  const known = new WeakMap<object, { no: number; anew: number }>();
  let last = 0;
  const numberOf = (x: object): string => {
    const it = known.get(x) ?? { no: ++last, anew: 0 };
    known.set(x, it);
    return `${it.no}/${it.anew}`;
  };
  const note = (all: ArrayLike<{ target: object }>): void => {
    for (const { target } of list(all)) {
      const it = known.get(target);
      if (it !== undefined) it.anew += 1;
    }
  };
  const observer = new MutationObserver(note);
  const watched = new WeakSet<object>();
  const names = /session|case|ticket|thread|conversation|chat|uuid|(?:^|[-_])(?:id|key)$/i;
  /** It changes with what somebody does there, and says nothing of which one it is. */
  const changes =
    /(?:state|status|count|unread|open|size|width|height|index|time|[-_]at|version|focus(?:ed)?)$/i;
  const most = 4000;
  return {
    now: () => {
      note(observer.takeRecords());
      const trees: (DomDocument | DomTree)[] = [document];
      const found: RawPlace[] = [];
      const named: { e: Dom; n: string }[] = [];
      const fields: Dom[] = [];
      for (let i = 0; i < trees.length && i < 2000; i++) {
        const tree = trees[i];
        if (tree === undefined) break;
        if (!watched.has(tree)) observer.observe(tree, { characterData: true, subtree: true });
        watched.add(tree);
        for (const e of list(tree.querySelectorAll('*'))) {
          if (e.shadowRoot !== null) trees.push(e.shadowRoot);
          if (found.length + named.length > most) return [];
          for (const { name, value } of list(e.attributes)) {
            // Its own name says something only when it speaks of a chat: many a page makes up new ones all the time.
            const isName = name === 'id' ? /\d/.test(value) && names.test(value) : names.test(name);
            if (isName && !changes.test(name) && !/^(?:|true|false|open|closed)$/.test(value))
              named.push({ e, n: `@ ${name} ${value.slice(0, 300)}` });
          }
          if (e.tagName === 'INPUT' && e.type === 'hidden') {
            const { name = '', value = '' } = e;
            if (names.test(name)) named.push({ e, n: `@ ${name} ${value.slice(0, 300)}` });
            continue;
          }
          if (/^(?:SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(e.tagName)) continue;
          if (!e.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
          const isField = e.matches('input, textarea, [contenteditable]');
          if (isField) found.push({ n: numberOf(e), text: '' });
          if (isField && e.type !== 'file') fields.push(e);
          // What somebody writes in a field is no part of the window.
          if (isField || e.isContentEditable === true) continue;
          for (const x of list(e.childNodes)) {
            const text = x.nodeType === 3 ? (x.data ?? '').replace(/\s+/g, ' ').trim() : '';
            if (text !== '') found.push({ n: numberOf(x), text: text.slice(0, 200) });
          }
        }
      }
      const around = new Set<Dom>();
      for (const f of fields)
        for (let e: Dom | null = f; e !== null; e = e.parentElement ?? e.getRootNode().host ?? null)
          // What stands at the whole page is said of the visit, and not of the chat in it.
          if (!/^(?:HTML|BODY)$/.test(e.tagName)) around.add(e);
      const holds = (e: Dom): boolean =>
        around.has(e) || (e.type === 'hidden' && e.form != null && fields.some((f) => f.form === e.form));
      const nameOf = (n: string, isIts: boolean): RawPlace =>
        isIts ? { n, text: '', holds: true } : { n, text: '' };
      return [
        nameOf(`@ ${document.location.href}`, fields.length > 0),
        ...named.map(({ e, n }) => nameOf(n, holds(e))),
        ...found,
      ];
    },
  };
}

/** Whether a person could see this frame. */
export function isSeenByAnyone(el: unknown): boolean {
  const own = el as Dom;
  const { width, height } = own.getBoundingClientRect();
  return own.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && width > 0 && height > 0;
}

/**
 * Hears whether a person does anything in this document: with a pointer, with the keyboard, or by what is put into a field.
 * What a script of the page makes up is no hand. What this gives back tells it at any time.
 */
export function noteHands(): { isTouched: () => boolean } {
  let isTouched = false;
  const touch = (e: { isTrusted: boolean }): void => {
    isTouched ||= e.isTrusted;
  };
  const hands = ['pointerdown', 'mousedown', 'touchstart', 'click', 'keydown', 'input', 'paste', 'drop'];
  for (const name of hands) addEventListener(name, touch, true);
  return { isTouched: () => isTouched };
}

export interface RawField {
  label: string;
  help: string;
  tag: string;
  inputType: string;
  token: string;
  required: boolean;
  visible: boolean;
  options: { value: string; text: string }[] | null;
  maxLength: number;
  pattern: string;
  accept: string;
  /** How large a file may be, as the page declares it for its own script. */
  maxSize: string;
  /** Its name or its place in the form, by which it is found again on the next visit. */
  key: string;
  /** Of a round button: the group that it is one of, what that is called, and what the button stands for. */
  group: string;
  legend: string;
  choice: string;
  /** What the page says is wrong with it. */
  error: string;
  /** Where its label leads: the terms, beside a box that agrees to them. */
  link: string;
  /** Nothing can be put into it now. */
  isOff: boolean;
  /** All that stands in it, when it was asked for. Of several choices or files each on a line. */
  value: string;
  /** Some of its words, its choices or its value are longer than what is read here. */
  isCut: boolean;
  /** Several of its choices can go out at once. */
  takesSeveral: boolean;
  /** Why Chrome itself would not let the form go with what stands in it. */
  invalid: string;
  /** Which form of its document it belongs to. Empty: none. */
  formPlace: string;
}
/** What a person who fills it in can see of one field. Its value is told only when `keeps` is true. */
export function readField(el: Dom, keeps?: boolean): RawField {
  let isCut = false;
  const cut = (s: unknown, n: number): string =>
    typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, n) : '';
  /** What the owner reads and what is compared: when it does not fit, that is said. */
  const whole = (s: unknown, n: number): string => {
    if (typeof s === 'string' && s.replace(/\s+/g, ' ').trim().length > n) isCut = true;
    return cut(s, n);
  };
  const list = (x: ArrayLike<Dom>): Dom[] => Array.prototype.slice.call(x) as Dom[];
  const by = (name: string): string =>
    (el.getAttribute(name) ?? '')
      .split(/\s+/)
      .map((id) => (id === '' ? '' : (el.ownerDocument.getElementById(id)?.innerText ?? '')))
      .join(' ');
  const isPlain = ['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName) || el.isContentEditable === true;
  /** A box or a round button that the page draws itself says what it is by its role. */
  const role = isPlain ? '' : (el.getAttribute('role') ?? '');
  const drawn = role === 'switch' ? 'checkbox' : ['checkbox', 'radio'].includes(role) ? role : '';
  const type = drawn !== '' ? drawn : el.tagName === 'INPUT' ? (el.type ?? '') : '';
  const own = el.labels == null ? [] : list(el.labels);
  /** Its words without those of the field itself: a list inside its label would add every choice. */
  const wordsOf = (l: Dom): string => {
    if (!['SELECT', 'TEXTAREA'].includes(el.tagName) || !l.contains(el)) return l.innerText ?? '';
    const copy = l.cloneNode(true);
    list(copy.querySelectorAll('select, textarea')).forEach((x) => x.remove());
    return copy.textContent ?? '';
  };
  const labels = own.map(wordsOf);
  const circle = drawn === 'radio' ? el.closest('[role=radiogroup]') : null;
  const group = type === 'radio' ? (el.closest('fieldset')?.querySelectorAll('legend')[0] ?? null) : null;
  const names = [
    ...[el.getAttribute('aria-label'), by('aria-labelledby'), labels.join(' ')],
    drawn === '' ? '' : (el.innerText ?? ''),
  ];
  const label = whole(
    [...names, el.getAttribute('placeholder'), el.name].find((x) => cut(x, 200) !== ''),
    2000,
  );
  /** The form that it belongs to, also over the edge of a part of the page with a tree of its own. */
  const formOf = (x: Dom): Dom | null => {
    for (let at: Dom | null = x; at !== null; at = at.getRootNode().host ?? null) {
      const found = at.form ?? at.closest('form');
      if (found !== null) return found;
    }
    return null;
  };
  /** Which form of the document it is. Empty: none. */
  const placeOf = (x: Dom | null): string => {
    let place = '';
    for (let at = x; at !== null; at = at.getRootNode().host ?? null) {
      const same = at.getRootNode().querySelectorAll?.(at === x ? 'form' : '*') ?? [];
      place = `/${(Array.prototype.slice.call(same) as Dom[]).indexOf(at)}${place}`;
    }
    return place;
  };
  /** As good as not to be seen through is not to be seen: nobody would find it there. */
  const isClear = (x: Dom): boolean => {
    let left = 1;
    for (let at: Dom | null = x; at !== null; at = at.parentElement ?? at.getRootNode().host ?? null)
      left *= Number(getComputedStyle(at).opacity);
    return left < 0.1;
  };
  /** A trap for programs is as small as nothing, beside the page or not to be seen through. */
  const isSeen = (x: Dom): boolean => {
    const box = x.getBoundingClientRect();
    const [right, bottom] = [box.left + box.width + scrollX, box.top + box.height + scrollY];
    const isThere = box.width > 1 && box.height > 1 && right > 0 && bottom > 0;
    return isThere && x.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && !isClear(x);
  };
  const every =
    'input, select, textarea, [contenteditable], [role=checkbox], [role=switch], [role=radio], [role=radiogroup]';
  const all = list(el.getRootNode().querySelectorAll?.(every) ?? []);
  /** Its place among those of the same name, so that a question which comes up beside it does not make it another one. */
  const nameOf = (x: Dom): string => `${x.form?.id ?? ''}/${x.name ?? ''}/${x.id}`;
  const place = all.filter((x) => nameOf(x) === nameOf(el)).indexOf(el);
  const legend =
    circle === null
      ? whole(group?.innerText, 1000)
      : whole(circle.getAttribute('aria-label') ?? group?.innerText, 1000);
  const isWrong = el.getAttribute('aria-invalid') === 'true';
  const says = [by('aria-errormessage'), by('aria-describedby')]
    .map((x) => cut(x, 300))
    .find((x) => x !== '');
  const link = own.flatMap((l) => list(l.querySelectorAll('a[href]')))[0]?.href;
  const entries = el.options === undefined ? null : list(el.options);
  const chosen = (entries ?? []) as (Dom & { text: string; selected: boolean })[];
  if (chosen.length > 1000) isCut = true;
  const options =
    entries === null
      ? null
      : chosen.slice(0, 1000).map((x) => ({
          value: whole(x.value, 500),
          // A list shows the label of a choice where it has one, and else its text.
          text: whole(cut(x.getAttribute('label'), 1) === '' ? x.text : x.getAttribute('label'), 500),
        }));
  const valueOf = (): string => {
    if (drawn !== '') return '';
    if (el.isContentEditable === true) return el.innerText ?? '';
    if (entries !== null)
      return chosen
        .filter((x) => x.selected)
        .map((x) => x.value ?? '')
        .join('\n');
    if (el.files != null)
      return (Array.prototype.slice.call(el.files) as { name: string }[]).map((f) => f.name).join('\n');
    return isPlain ? (el.value ?? '') : (el.getAttribute('aria-valuetext') ?? el.innerText ?? '').trim();
  };
  const value = keeps === true ? valueOf() : '';
  if (value.length > 100_000) isCut = true;
  const form = el.form ?? null;
  return {
    label: legend === '' ? label : `${legend}: ${label}`,
    help: cut(by('aria-describedby'), 500),
    tag: el.tagName.toLowerCase(),
    inputType: type,
    token: cut(el.getAttribute('autocomplete'), 80),
    required: el.required === true || el.getAttribute('aria-required') === 'true',
    // A box or a button that the site draws itself shows by its label.
    visible: isSeen(el) || own.some(isSeen),
    options,
    maxLength: el.maxLength ?? -1,
    pattern: el.pattern ?? '',
    accept: el.accept ?? '',
    maxSize:
      el.type === 'file'
        ? cut(
            ['data-max-size', 'data-max-file-size', 'data-maxsize', 'data-max-filesize', 'data-maxfilesize']
              .map((name) => el.getAttribute(name) ?? '')
              .find((x) => x !== ''),
            40,
          )
        : '',
    key: `${nameOf(el)}/${place}`,
    group:
      type !== 'radio'
        ? ''
        : drawn === ''
          ? `${el.form?.id ?? ''}/${el.name ?? ''}`
          : `drawn/${all.filter((x) => x.getAttribute('role') === 'radiogroup').indexOf(circle ?? el)}`,
    legend,
    choice:
      drawn === 'radio'
        ? cut(label, 200)
        : ['radio', 'checkbox'].includes(type)
          ? whole(el.value ?? '', 500)
          : '',
    error: isWrong ? (says ?? 'it does not take this') : '',
    link: typeof link === 'string' ? link.slice(0, 2000) : '',
    // What only says that it is off goes out all the same.
    isOff: isPlain ? el.matches(':disabled') : el.getAttribute('aria-disabled') === 'true',
    value: value.slice(0, 100_000),
    isCut,
    takesSeveral: el.tagName === 'SELECT' && el.multiple === true,
    invalid:
      isPlain && form?.noValidate !== true && el.matches(':invalid')
        ? cut(el.validationMessage, 300) || 'it does not take this'
        : '',
    formPlace: placeOf(formOf(el)),
  };
}

/** One thing that would go out with a form as it stands. */
export interface RawCarried {
  /** As in `RawField`, by which it is known whether somebody has looked at it already. */
  key: string;
  name: string;
  /** Its kind is `hidden`: the page sends it along, and nobody was ever to see it. */
  isKept: boolean;
  /** Something stands in it, or it is ticked. */
  isFilled: boolean;
  required: boolean;
  /** Only of one whose kind is `hidden`. */
  value: string;
}
/** One form of a document with everything that it would send, or what stands outside of any. */
export interface RawWhole {
  /** Which form it is. Empty: what stands outside of any. */
  place: string;
  /** How many questions a person sees in it. */
  shown: number;
  /** The one field at the top of many sites, by which they are searched. */
  isSearch: boolean;
  /** A person sees a button in it that sends it. */
  hasButton: boolean;
  /** Choices and fields that the page has made itself and that do not say what they send. */
  unread: number;
  carries: RawCarried[];
}
/**
 * Every form of this document with all that it sends, whatever the outline holds of it. Read by the document alone, so that
 * a field which came a moment ago is there as well.
 */
export function readForms(): RawWhole[] {
  const list = (x: ArrayLike<Dom>): Dom[] => Array.prototype.slice.call(x) as Dom[];
  /** The form that it belongs to, also over the edge of a part of the page with a tree of its own. */
  const formOf = (x: Dom): Dom | null => {
    for (let at: Dom | null = x; at !== null; at = at.getRootNode().host ?? null) {
      const found = at.form ?? at.closest('form');
      if (found !== null) return found;
    }
    return null;
  };
  /** Which form of the document it is. Empty: none. */
  const placeOf = (x: Dom | null): string => {
    let place = '';
    for (let at = x; at !== null; at = at.getRootNode().host ?? null) {
      const same = at.getRootNode().querySelectorAll?.(at === x ? 'form' : '*') ?? [];
      place = `/${(Array.prototype.slice.call(same) as Dom[]).indexOf(at)}${place}`;
    }
    return place;
  };
  const trees: (DomDocument | DomTree)[] = [document];
  for (let i = 0; i < trees.length && i < 2000; i++)
    for (const e of list(trees[i]?.querySelectorAll('*') ?? []))
      if (e.shadowRoot !== null) trees.push(e.shadowRoot);
  const NATIVE = ['INPUT', 'SELECT', 'TEXTAREA'];
  const every =
    'input, select, textarea, [contenteditable], [role=checkbox], [role=switch], [role=radio], [role=radiogroup]';
  const isDrawn = (e: Dom): boolean => !NATIVE.includes(e.tagName) && e.isContentEditable !== true;
  const isSeen = (e: Dom): boolean =>
    e.getBoundingClientRect().width > 1 &&
    e.getBoundingClientRect().height > 1 &&
    e.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const ofCheck = /^(?:cf-turnstile-response|g-recaptcha-response.*|h-captcha-response|fc-token)$/;
  const all = trees.flatMap((t) => {
    const count = new Map<string, number>();
    return list(t.querySelectorAll(every)).map((e) => {
      const name = `${e.form?.id ?? ''}/${e.name ?? ''}/${e.id}`;
      const place = count.get(name) ?? 0;
      count.set(name, place + 1);
      return { e, key: `${name}/${place}` };
    });
  });
  const BUTTONS = ['submit', 'button', 'image', 'reset'];
  const sends = all.filter(
    ({ e }) =>
      !BUTTONS.includes(isDrawn(e) ? '' : (e.type ?? '')) &&
      e.getAttribute('role') !== 'radiogroup' &&
      (!isDrawn(e) || ['checkbox', 'switch', 'radio'].includes(e.getAttribute('role') ?? '')) &&
      !ofCheck.test(e.name ?? '') &&
      !e.matches(':disabled'),
  );
  // A button that keeps its place when it is pressed is a choice, and a field of the page's own making can send anything.
  const isOwn = (e: Dom): boolean =>
    customElements.get(e.tagName.toLowerCase())?.formAssociated === true &&
    list(e.shadowRoot?.children ?? []).every(
      (x) => !NATIVE.includes(x.tagName) && x.querySelectorAll('input, select, textarea').length === 0,
    );
  const strange = trees
    .flatMap((t) => list(t.querySelectorAll('*')))
    .filter((e) => (e.tagName.includes('-') ? isOwn(e) : e.hasAttribute('aria-pressed')))
    .filter((e) => {
      const isInForm = formOf(e) !== null;
      // A field of the page's own making goes along with its form also where nobody sees it.
      if (isInForm && e.tagName.includes('-')) return true;
      return isSeen(e) && (isInForm || e.closest('fieldset, [role=group]') !== null);
    });
  const buttons = trees
    .flatMap((t) => list(t.querySelectorAll('button, input[type=submit], input[type=image]')))
    .filter((e) => (e.type ?? 'submit') !== 'button' && e.type !== 'reset' && isSeen(e));
  const forms = [null, ...trees.flatMap((t) => list(t.querySelectorAll('form')))];
  return forms.flatMap((form): RawWhole[] => {
    const own = sends.filter(({ e }) => formOf(e) === form);
    const seen = own.map(({ e }) => e).filter((e) => e.type !== 'hidden' && isSeen(e));
    // The round buttons of one group are one question.
    const asks = new Set(seen.map((e) => (e.type === 'radio' ? `radio ${e.name ?? ''}` : e)));
    const hasButton = buttons.some((e) => formOf(e) === form);
    const unread = strange.filter((e) => formOf(e) === form).length;
    if (form === null ? asks.size + unread === 0 : asks.size + unread === 0 && !hasButton) return [];
    const [only] = seen;
    return [
      {
        ...{ place: placeOf(form), shown: asks.size, hasButton, unread },
        isSearch:
          asks.size === 1 &&
          (only?.type === 'search' || (form ?? only)?.closest('[role=search], search') != null),
        carries: own.flatMap(({ e, key }): RawCarried[] => {
          const isKept = e.tagName === 'INPUT' && e.type === 'hidden';
          const name = (e.name ?? '') === '' ? e.id : (e.name ?? '');
          // Chrome sends none that has no name.
          if (isKept && (e.name ?? '') === '') return [];
          const isTick = isDrawn(e) || ['checkbox', 'radio'].includes(e.type ?? '');
          const isTicked = e.checked === true || (isDrawn(e) && e.getAttribute('aria-checked') === 'true');
          const text = e.isContentEditable === true ? (e.innerText ?? '').trim() : (e.value ?? '');
          return [
            {
              ...{ key, name: name.slice(0, 200), isKept, isFilled: isTick ? isTicked : text !== '' },
              required: e.required === true || e.getAttribute('aria-required') === 'true',
              value: isKept ? text : '',
            },
          ];
        }),
      },
    ];
  });
}
/** Which form of its document this element stands in, named as `readForms` names it. Empty: none. */
export function formAround(el: unknown): string {
  let form: Dom | null = null;
  for (let at: Dom | null = el as Dom; at !== null && form === null; at = at.getRootNode().host ?? null)
    form = at.closest('form');
  let place = '';
  for (let at = form; at !== null; at = at.getRootNode().host ?? null) {
    const same = at.getRootNode().querySelectorAll?.(at === form ? 'form' : '*') ?? [];
    place = `/${(Array.prototype.slice.call(same) as Dom[]).indexOf(at)}${place}`;
  }
  return place;
}
/** The step that a form of several pages says it is at, and what else runs in its document. */
export function readAround(): {
  step: string;
  scripts: string[];
  /** Where the other steps lead that stand beside that one. */
  steps: string[];
} {
  const list = (s: string): Dom[] => Array.prototype.slice.call(document.querySelectorAll(s)) as Dom[];
  const step = list('[aria-current=step], [class*=step i][class*=active i], [role=progressbar]')[0];
  const text = step?.innerText ?? step?.getAttribute('aria-valuetext') ?? '';
  const own = document.location.origin;
  const beside = Array.prototype.slice.call(
    step?.closest('ol, ul, nav, [role=list], [role=tablist]')?.querySelectorAll('a[href]') ?? [],
  ) as Dom[];
  const from = list('script[src]').map((x) => /^https?:\/\/[^/]+/.exec(x.src ?? '')?.[0] ?? '');
  return {
    step: text.replace(/\s+/g, ' ').trim().slice(0, 200),
    scripts: from.filter((o, i) => o !== '' && o !== own && from.indexOf(o) === i),
    steps: beside.map((a) => (typeof a.href === 'string' ? a.href : '')).filter((h) => h !== ''),
  };
}

export interface RawMoney {
  origin: string;
  text: string;
  /** Fields for a card or a bank account. */
  fields: number;
  /** The addresses of the frames that a person sees in this document. */
  frames: string[];
  /** Answers to a challenge that are in the page: what its frame puts there when it is solved. */
  solved: number;
  /** Fields for such an answer, filled or not. */
  answers: number;
  /** Text fields that are none of a challenge. */
  textFields: number;
  /** Every field that a person sees, at most three hundred. */
  asks: RawAsk[];
  hasMoreAsks: boolean;
}
/** What a document says of money, of challenges and of what it asks for, as one text and some counts. */
export function readMoney(): RawMoney {
  const doc: DomDocument = document;
  const list = (x: ArrayLike<Dom>): Dom[] => Array.prototype.slice.call(x) as Dom[];
  /** The document, and every part of it with an open tree of its own. */
  const trees: (DomDocument | DomTree)[] = [doc];
  for (let i = 0; i < trees.length && i < 2000; i++)
    for (const e of list(trees[i]?.querySelectorAll('*') ?? []))
      if (e.shadowRoot !== null) trees.push(e.shadowRoot);
  const all = (s: string): Dom[] => trees.flatMap((t) => list(t.querySelectorAll(s)));
  const text = trees.flatMap((t) =>
    'body' in t
      ? [t.body?.innerText ?? '']
      : list(t.children)
          // What is not drawn gives its source as its text.
          .filter((e) => e.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
          .map((e) => e.innerText ?? ''),
  );
  const card =
    /(?:^|\b|_)(?:cc-?(?:num|number|csc|exp)|card.?(?:number|num|no|holder)|cvv|cvc|iban|account.?number|sort.?code)/i;
  const inputs = all('input, select');
  const answers = all(
    '[name="cf-turnstile-response"], [name="g-recaptcha-response"], [name="h-captcha-response"], [name="fc-token"]',
  );
  const isSeen = (e: Dom): boolean =>
    e.getBoundingClientRect().width > 1 &&
    e.getBoundingClientRect().height > 1 &&
    e.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const cut = (s: string | null | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const valueOf = (e: Dom): string => (e.isContentEditable === true ? cut(e.innerText) : (e.value ?? ''));
  const askOf = (e: Dom): RawAsk => {
    const by = (e.getAttribute('aria-labelledby') ?? '')
      .split(/\s+/)
      .map((id) => (id === '' ? '' : (e.ownerDocument.getElementById(id)?.textContent ?? '')))
      .join(' ');
    const own = list(e.labels ?? []).map((l) => l.innerText ?? '');
    const tag = e.tagName.toLowerCase();
    const type = e.isContentEditable === true ? 'textarea' : tag === 'input' ? (e.type ?? '') : tag;
    const names = [e.getAttribute('aria-label'), by, own.join(' '), e.getAttribute('placeholder')].map(cut);
    return {
      ...{ label: names.find((n) => n !== '') ?? '', own: cut(`${e.name ?? ''} ${e.id}`) },
      ...{ token: cut(e.getAttribute('autocomplete')), type },
      isTyped: tag !== 'select' && valueOf(e) !== '' && valueOf(e) !== (e.defaultValue ?? ''),
      isFilled: tag !== 'select' && valueOf(e) !== '',
    };
  };
  const asks = all('input, textarea, select, [contenteditable=""], [contenteditable="true"]').filter(
    (e) =>
      !['hidden', 'submit', 'button', 'image', 'reset', 'checkbox', 'radio'].includes(e.type ?? '') &&
      !answers.includes(e) &&
      isSeen(e),
  );
  return {
    origin: doc.location.origin,
    text: text.join('\n').slice(0, 300_000),
    fields: inputs.filter((e) =>
      card.test([e.name, e.id, e.getAttribute('autocomplete'), e.getAttribute('aria-label')].join(' ')),
    ).length,
    frames: all('iframe')
      .filter(isSeen)
      .map((f) => f.src ?? ''),
    solved: answers.filter((e) => (e.value ?? '') !== '').length,
    answers: answers.length,
    textFields: all('input:not([type=hidden]), textarea, select').filter((e) => !answers.includes(e)).length,
    asks: asks.slice(0, 300).map(askOf),
    hasMoreAsks: asks.length > 300,
  };
}
