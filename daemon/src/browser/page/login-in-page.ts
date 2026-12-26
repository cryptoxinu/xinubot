/**
 * What runs in a page to sign in there: one function that reads the step, looks at everything again and types. It runs in
 * a world of its own (`login.ts`), where the page cannot change what these functions are. The document and a form still
 * let an element with the right name stand before their own functions, so of those two everything is taken from the
 * prototype. Nothing that is given back holds a value or a text of the page.
 */

export type LoginField = 'username' | 'password' | 'code';
export type LoginWhy = 'wrong_page' | 'unsafe_page' | 'no_form';
export interface LoginAsk {
  origin: string;
  /** Null: the first look at a later step, whose path is its own. */
  path: string | null;
  /** Null only looks. `names`: those of the look before, which have to be the same. */
  type: { step: LoginField; names: string[]; values: Partial<Record<LoginField, string>> } | null;
}
export interface LoginRead {
  path: string;
  /** What the page asks for: a password, with or without a name, a name alone or a code. */
  step: LoginField | null;
  /** How the site calls its fields for itself: for the recorded steps, and told to nobody. */
  names: string[];
  why: LoginWhy | null;
  /** The form was sent. */
  sent: boolean;
}

interface El {
  type: string;
  value: string;
  name: string;
  id: string;
  form: El | null;
  labels: ArrayLike<El> | null;
  control?: El | null;
  disabled: boolean;
  readOnly: boolean;
  maxLength: number;
  isConnected: boolean;
  innerText: string;
  shadowRoot: Tree | null;
  parentElement: El | null;
  getRootNode(): { host?: El };
  getAttribute(name: string): string | null;
  matches(s: string): boolean;
  focus(): void;
  click(): void;
  dispatchEvent(e: unknown): boolean;
  scrollIntoView(o: object): void;
  checkVisibility(o: object): boolean;
  compareDocumentPosition(e: El): number;
  getBoundingClientRect(): { width: number; height: number; top: number; left: number };
}
interface Tree {
  querySelectorAll(s: string): ArrayLike<El>;
  elementFromPoint(x: number, y: number): El | null;
}
interface World {
  document: object;
  location: { origin: string; href: string; pathname: string };
  /** Whose document it is. `null` where a site has shut it away from itself, which its address does not show. */
  origin: string;
  innerWidth: number;
  innerHeight: number;
  Document: { prototype: object };
  Element: { prototype: object };
  Node: { prototype: object };
  HTMLFormElement: { prototype: object };
  HTMLInputElement: { prototype: object };
  Event: new (name: string, o: object) => unknown;
  getComputedStyle(e: El): { opacity: string };
  setTimeout(fn: () => void, ms: number): number;
  /** Only this world sees these two: what was typed into, and what the page complained of before that. */
  xinuTyped?: El[];
  xinuTold?: string;
}

export async function loginStep(ask: LoginAsk): Promise<LoginRead> {
  const w = globalThis as unknown as World;
  const doc = w.document;
  /** A function or a value of the document or of a form, as the browser made it. */
  const own = (proto: object, name: string, self: unknown, ...args: unknown[]): unknown => {
    const d = Object.getOwnPropertyDescriptor(proto, name);
    if (d?.get !== undefined) return d.get.call(self);
    return (d?.value as (...a: unknown[]) => unknown).apply(self, args);
  };
  const list = (x: unknown): El[] => Array.prototype.slice.call(x) as El[];
  const inDoc = (s: string): El[] => list(own(w.Document.prototype, 'querySelectorAll', doc, s));
  const said: LoginRead = { path: w.location.pathname, step: null, names: [], why: null, sent: false };
  const isTheirs = (): boolean => w.origin === ask.origin && w.location.origin === ask.origin;
  if (!isTheirs() || (ask.path !== null && w.location.pathname !== ask.path))
    return { ...said, why: 'wrong_page' };

  /** The document and every part of it with an open tree of its own. */
  const all = (s: string): El[] => {
    const trees: Tree[] = [];
    const found = [...inDoc(s)];
    const roots = (of: El[]): void => {
      for (const e of of) if (e.shadowRoot != null && trees.length < 500) trees.push(e.shadowRoot);
    };
    roots(inDoc('*'));
    for (let i = 0; i < trees.length; i++) {
      found.push(...list(trees[i]?.querySelectorAll(s) ?? []));
      roots(list(trees[i]?.querySelectorAll('*') ?? []));
    }
    return found;
  };
  const isDrawn = (e: El): boolean => {
    const box = e.getBoundingClientRect();
    if (box.width < 10 || box.height < 10) return false;
    if (!e.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    let through = 1;
    for (let x: El | null = e; x !== null; x = x.parentElement ?? x.getRootNode().host ?? null)
      through *= Number(w.getComputedStyle(x).opacity);
    return through >= 0.5;
  };
  /** A person sees it and would hit it: it is drawn, inside the window, and nothing lies above it. */
  const isSafe = (e: El): boolean => {
    if (e.disabled || !isDrawn(e)) return false;
    e.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    const { top, left, width, height } = e.getBoundingClientRect();
    if (top < 0 || left < 0 || top + height > w.innerHeight || left + width > w.innerWidth) return false;
    return [0.25, 0.5].every((part) => {
      const [x, y] = [left + width * part, top + height / 2];
      let at = own(w.Document.prototype, 'elementFromPoint', doc, x, y) as El | null;
      for (let n = 0; n < 50 && at?.shadowRoot != null; n++) {
        const inner = at.shadowRoot.elementFromPoint(x, y);
        if (inner === null || inner === at) break;
        at = inner;
      }
      // The words of its label lie in the field of many sites until somebody types.
      return at === e || (at !== null && at.control === e);
    });
  };
  const wordsOf = (e: El): string =>
    [
      ...[e.name, e.id, e.getAttribute('aria-label'), e.getAttribute('placeholder')],
      ...list(e.labels ?? []).map((l) => l.innerText),
    ]
      .map((s) => (s ?? '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[^\p{L}\p{N}]+/gu, ' '))
      .join(' | ')
      .toLowerCase();
  const token = (e: El): string => (e.getAttribute('autocomplete') ?? '').toLowerCase();
  const isCode = (e: El): boolean =>
    token(e).includes('one-time-code') ||
    /\b(?:t?otp|2 ?fa|mfa|m?tan)\b|one ?time|(?:verification|security|sms|auth(?:entication|enticator)?|login|confirmation|bestätigungs|sicherheits) ?code|code de (?:vérification|sécurité)|código de (?:verificación|seguridad)/.test(
      wordsOf(e),
    );
  const isWho = (e: El): boolean =>
    /\b(?:username|email)\b/.test(token(e)) ||
    e.type === 'email' ||
    /user|login|mail|account|identifi|benutzer|kunden|utilisateur|usuario|correo/.test(wordsOf(e));
  const isText = (e: El): boolean => ['text', 'email', 'tel', 'number', ''].includes(e.type);
  const nameOf = (e: El): string => (e.name || e.id || token(e) || e.type).slice(0, 100);
  const follows = (a: El, b: El): boolean => (a.compareDocumentPosition(b) & 4) !== 0;
  /** An address in the page sends to this very origin, whatever `<base>` says. */
  const isOwnTarget = (e: El, name: string): boolean => {
    const given = own(w.Element.prototype, 'getAttribute', e, name) as string | null;
    if (given === null || given.trim() === '') return true;
    try {
      return new URL(given, own(w.Node.prototype, 'baseURI', doc) as string).origin === ask.origin;
    } catch {
      return false;
    }
  };

  interface Found {
    step: LoginField | null;
    fields: { is: LoginField; el: El }[];
    form: El | null;
    button: El | null;
    why: LoginWhy | null;
  }
  const look = (): Found => {
    const none = (why: LoginWhy | null): Found => ({ step: null, fields: [], form: null, button: null, why });
    const inputs = all('input');
    const secrets = inputs.filter((e) => e.type === 'password' && !isCode(e));
    const shown = secrets.slice(0, 20).filter(isSafe);
    if (shown.length > 1) return none('unsafe_page');
    const [password] = shown;
    let step: LoginField;
    let fields: Found['fields'];
    if (password !== undefined) {
      // A page for a new account or a new password is the owner's own (rule 16 of L52).
      if (token(password).includes('new-password')) return none('no_form');
      step = 'password';
      const before = inputs
        .filter((e) => isText(e) && e.form === password.form && follows(e, password) && !isCode(e))
        .filter((e) => e.form !== null || isWho(e))
        .toReversed();
      const who = before.find((e) => isWho(e) && isSafe(e)) ?? before.find(isSafe);
      fields = [
        ...(who === undefined || who.readOnly ? [] : [{ is: 'username' as const, el: who }]),
        { is: 'password', el: password },
      ];
    } else {
      const usable = inputs.filter((e) => (isText(e) || isCode(e)) && !e.readOnly);
      const single = usable.filter((e) => e.maxLength === 1 && isSafe(e));
      const codes = usable.filter((e) => isCode(e) && e.maxLength !== 1 && isSafe(e));
      if (single.length >= 4 && single.length <= 8) {
        step = 'code';
        fields = single.map((el) => ({ is: 'code', el }));
      } else if (codes.length === 1) {
        step = 'code';
        fields = codes.map((el) => ({ is: 'code', el }));
      } else {
        const who = usable.filter((e) => isText(e) && isWho(e) && isSafe(e));
        // A field for a password that nobody can see is a trap, unless the page asks for the name first.
        if (who.length !== 1) return none(secrets.length > 0 ? 'unsafe_page' : 'no_form');
        step = 'username';
        fields = who.map((el) => ({ is: 'username', el }));
      }
    }
    const last = fields.at(-1)?.el;
    if (last === undefined) return none('no_form');
    const { form } = last;
    if (form !== null && !isOwnTarget(form, 'action')) return none('no_form');
    const textOf = (e: El): string =>
      (e.innerText || e.value || e.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
    const isOther = (e: El): boolean =>
      /google|apple|facebook|microsoft|github|passkey|sso|forgot|vergessen|oubli|olvid|register|registrier|create|sign ?up|show|hide/i.test(
        textOf(e),
      );
    const goes = (e: El): boolean =>
      /^(?:sign ?in|log ?in|log ?on|next|continue|submit|verify|confirm|anmelden|einloggen|weiter|bestätigen|se connecter|connexion|suivant|continuer|valider|iniciar sesi[oó]n|acceder|entrar|siguiente|continuar|verificar)\b/i.test(
        textOf(e),
      );
    const buttons = all('button, input[type=submit], [role=button]').filter((e) => isDrawn(e) && !isOther(e));
    const fits = buttons.filter((e) => (form === null ? goes(e) : e.form === form && e.type === 'submit'));
    const button = fits.find((e) => follows(last, e)) ?? fits[0] ?? null;
    if (button === null && form === null) return none('no_form');
    if (button !== null && !isOwnTarget(button, 'formaction')) return none('no_form');
    return { step, fields, form, button, why: null };
  };

  const found = look();
  Object.assign(said, { step: found.step, names: found.fields.map((f) => nameOf(f.el)), why: found.why });
  const { type } = ask;
  if (type === null || found.why !== null) return said;
  if (type.step !== found.step || JSON.stringify(type.names) !== JSON.stringify(said.names))
    return { ...said, why: 'unsafe_page' };

  const setter = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value')?.set;
  const put = (e: El, value: string): void => {
    setter?.call(e, value);
    for (const name of ['input', 'change'])
      e.dispatchEvent(new w.Event(name, { bubbles: true, composed: true }));
  };
  const typed: { el: El; value: string }[] = [];
  const boxes = found.fields.filter((f) => f.is === 'code');
  for (const { is, el } of found.fields) {
    const whole = type.values[is];
    if (whole === undefined) continue;
    typed.push({ el, value: boxes.length > 1 ? (whole[typed.length] ?? '') : whole });
  }
  w.xinuTyped = typed.map((t) => t.el);
  const stop = (why: LoginWhy): LoginRead => {
    for (const { el } of typed) put(el, '');
    return { ...said, why };
  };
  if (!typed.some(({ el }) => el === found.fields.at(-1)?.el)) return stop('no_form');
  for (const { el, value } of typed) {
    el.focus();
    put(el, value);
  }
  // The page has heard of it and may have changed. Nothing is sent before all of it was looked at once more.
  for (let n = 0; ; n++) {
    const now = look();
    const isSame =
      now.why === null &&
      now.step === found.step &&
      now.form === found.form &&
      now.fields.length === found.fields.length &&
      now.fields.every((f, i) => f.el === found.fields[i]?.el) &&
      isTheirs() &&
      (ask.path === null || w.location.pathname === ask.path) &&
      typed.every(({ el, value }) => el.type !== 'password' || el.value === value);
    if (!isSame) return stop('unsafe_page');
    if (now.button === null) {
      own(w.HTMLFormElement.prototype, 'requestSubmit', now.form);
      return { ...said, sent: true };
    }
    if (!now.button.disabled && now.button.getAttribute('aria-disabled') !== 'true') {
      now.button.click();
      return { ...said, sent: true };
    }
    // Many sites allow the button only a moment after somebody has typed.
    if (n === 20) return stop('no_form');
    await new Promise<void>((ok) => w.setTimeout(ok, 50));
  }
}

export interface LoginAfter {
  /** A field that was typed into still stands there. */
  isThere: boolean;
  /** The site says in plain words that the login is wrong, and not that it wants to be left alone. */
  isRefused: boolean;
}
/** How the document stands after the form was sent. `isBefore`: what it complains of already is no answer to the form. */
export function loginAfter({ isBefore }: { isBefore: boolean }): LoginAfter {
  const w = globalThis as unknown as World;
  const list = (s: string): El[] => {
    const find = Object.getOwnPropertyDescriptor(w.Document.prototype, 'querySelectorAll')?.value as (
      s: string,
    ) => ArrayLike<El>;
    return Array.prototype.slice.call(find.call(w.document, s)) as El[];
  };
  const isSeen = (e: El): boolean =>
    e.getBoundingClientRect().width > 1 &&
    e.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const text = list(
    '[role=alert], [aria-live=assertive], [class*=error i], [class*=alert i], [class*=invalid i], [id*=error i]',
  )
    .filter(isSeen)
    .map((e) => e.innerText.slice(0, 400))
    .join('\n');
  if (isBefore) w.xinuTold = text;
  const isWrong =
    /incorrect|invalid|\bwrong\b|(?:doesn|didn|don|does not|did not|do not).{0,3} ?(?:t )?match|not recogni[sz]ed|falsch|ungültig|stimm(?:t|en) nicht|erroné|invalide|inválid|no coincide|incorrect[oa]/i;
  const isBusy =
    /too many|try again later|locked|gesperrt|zu viele|später|trop de|bloqué|demasiados|bloquead|captcha|robot/i;
  return {
    isThere: (w.xinuTyped ?? []).some((e) => e.isConnected && isSeen(e)),
    isRefused: text !== w.xinuTold && isWrong.test(text) && !isBusy.test(text),
  };
}

/** Empties what was typed. True: no field for a password holds anything, and none that was typed into. */
export function clearLogin(): boolean {
  const w = globalThis as unknown as World;
  const find = Object.getOwnPropertyDescriptor(w.Document.prototype, 'querySelectorAll')?.value as (
    s: string,
  ) => ArrayLike<El>;
  const setter = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value')?.set;
  const all = [
    ...(w.xinuTyped ?? []),
    ...(Array.prototype.slice.call(find.call(w.document, 'input[type=password]')) as El[]),
  ];
  for (const e of all.filter((x) => x.value !== '')) {
    setter?.call(e, '');
    for (const name of ['input', 'change'])
      e.dispatchEvent(new w.Event(name, { bubbles: true, composed: true }));
  }
  return all.every((e) => e.value === '');
}

/** Whether one of these stands anywhere on the page where somebody could read it. */
export function showsAny(secrets: readonly string[]): boolean {
  const w = globalThis as unknown as World;
  const find = Object.getOwnPropertyDescriptor(w.Document.prototype, 'querySelectorAll')?.value as (
    s: string,
  ) => ArrayLike<El>;
  const list = (s: string): El[] => Array.prototype.slice.call(find.call(w.document, s)) as El[];
  const told = [
    w.location.href,
    ...list('html, title').map((e) => (e as unknown as { textContent: string }).textContent),
    ...list('body').map((e) => e.innerText),
    ...list('input, textarea').map((e) => e.value),
    ...list('[title], [alt], [aria-label], [placeholder]').flatMap((e) =>
      ['title', 'alt', 'aria-label', 'placeholder'].map((n) => e.getAttribute(n) ?? ''),
    ),
  ].join('\n');
  return secrets.some((s) => told.includes(s) || told.includes(encodeURIComponent(s)));
}
