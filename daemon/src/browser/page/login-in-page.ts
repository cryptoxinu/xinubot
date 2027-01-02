/**
 * What runs in a page to sign in there: one function that reads the step, looks at everything again and types. It runs in
 * a world of its own (`login.ts`), where the page cannot change what these functions are. The document and a form still
 * let an element with the right name stand before their own functions, so of those two everything is taken from the
 * prototype. Nothing that is given back holds a value or a text of the page.
 */

export type LoginField = 'username' | 'password' | 'code';
export type LoginWhy = 'wrong_page' | 'unsafe_page' | 'no_form' | 'new_account';
/** What a field for a code is called. The page gets it as text, and so does the look at a page that the owner types in. */
export const CODE_WORDS =
  /\b(?:t?otp|2 ?fa|mfa|m?tan)\b|one ?time|(?:verification|security|sms|auth(?:entication|enticator)?|login|confirmation|bestätigungs|sicherheits) ?code|code de (?:vérification|sécurité)|código de (?:verificación|seguridad)/;
export interface LoginAsk {
  origin: string;
  /** Null: the first look at a later step, whose path is its own. */
  path: string | null;
  /** `CODE_WORDS`. */
  code: string;
  /** Nothing says yet that this is a form to sign in, so the page has to. */
  isFirst: boolean;
  /**
   * Null only looks. `names`: those of the look before, which have to be the same. `part`: `type` leaves the form as it is, and
   * `send` sends what was typed before it. Null does both.
   */
  type: {
    step: LoginField;
    names: string[];
    values: Partial<Record<LoginField, string>>;
    part: 'type' | 'send' | null;
  } | null;
}
export interface LoginRead {
  path: string;
  /** What the page asks for: a password, with or without a name, a name alone or a code. */
  step: LoginField | null;
  /** How the site calls its fields for itself: for the recorded steps, and told to nobody. */
  names: string[];
  why: LoginWhy | null;
  /** Which values the page has a field for that somebody can fill in. */
  fields: LoginField[];
  /** The form was sent, or nobody can say that it was not. */
  sent: boolean;
  /** It was typed, and nothing says that it was sent. */
  isTyped?: true;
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
interface Listens {
  addEventListener(name: string, fn: (e: Way) => void): void;
  removeEventListener(name: string, fn: (e: Way) => void): void;
}
interface Way {
  destination: { sameDocument: boolean };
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
  addEventListener(name: string, fn: () => void, isEarly: boolean): void;
  removeEventListener(name: string, fn: () => void, isEarly: boolean): void;
  navigation?: Listens;
  /** Only this world sees these: what was typed into, what kind each was before, and what the page complained of then. */
  xinuTyped?: El[];
  xinuWas?: WeakMap<El, string>;
  xinuTold?: string;
  xinuFilled?: Filled;
}
/** What was typed, and what the form was like then. */
interface Filled {
  step: LoginField;
  form: El | null;
  count: number;
  typed: { el: El; value: string }[];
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
  const said: LoginRead = {
    ...{ path: w.location.pathname, step: null, names: [], fields: [], why: null, sent: false },
  };
  const isTheirs = (): boolean => w.origin === ask.origin && w.location.origin === ask.origin;
  if (!isTheirs() || (ask.path !== null && w.location.pathname !== ask.path))
    // After a code was typed, a page that has gone on has taken it.
    return { ...said, why: 'wrong_page', sent: ask.type?.part === 'send' };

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
  /** `RegisterForm` is two words. */
  const apart = (s: string): string => s.replace(/([a-z])([A-Z])/g, '$1 $2');
  const wordsOf = (e: El): string =>
    [
      ...[e.name, e.id, e.getAttribute('aria-label'), e.getAttribute('placeholder')],
      ...list(e.labels ?? []).map((l) => l.innerText),
    ]
      .map((s) => apart(s ?? '').replace(/[^\p{L}\p{N}]+/gu, ' '))
      .join(' | ')
      .toLowerCase();
  /** The kind that the site gave it. A field that was typed into has another one since. */
  const kindOf = (e: El): string => (e.type === 'password' ? w.xinuWas?.get(e) : undefined) ?? e.type;
  const token = (e: El): string => (e.getAttribute('autocomplete') ?? '').toLowerCase();
  const codeWords = new RegExp(ask.code);
  const isCode = (e: El): boolean => token(e).includes('one-time-code') || codeWords.test(wordsOf(e));
  const isWho = (e: El): boolean =>
    /\b(?:username|email)\b/.test(token(e)) ||
    kindOf(e) === 'email' ||
    /user|login|mail|account|identifi|benutzer|kunden|utilisateur|usuario|correo/.test(wordsOf(e));
  const isText = (e: El): boolean => ['text', 'email', 'tel', 'number', ''].includes(kindOf(e));
  const nameOf = (e: El): string => (e.name || e.id || token(e) || kindOf(e)).slice(0, 100);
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
    // One sign of a code, whether the site hides it or not.
    const isBox = (e: El): boolean => e.maxLength === 1 && (isText(e) || kindOf(e) === 'password');
    const secrets = inputs.filter((e) => kindOf(e) === 'password' && !isCode(e) && !isBox(e));
    const shown = secrets.slice(0, 20).filter(isSafe);
    if (shown.length > 1) return none('unsafe_page');
    const [password] = shown;
    let step: LoginField;
    let fields: Found['fields'];
    if (password !== undefined) {
      // A page for a new account or a new password is the owner's own (rule 16 of L52).
      if (token(password).includes('new-password')) return none('new_account');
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
      const usable = inputs.filter((e) => (isText(e) || isCode(e) || isBox(e)) && !e.readOnly);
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
    const drawn = all('button, input[type=submit], [role=button]').filter(isDrawn);
    const buttons = drawn.filter((e) => !isOther(e));
    const isOfForm = (e: El): boolean => e.form === form && e.type === 'submit';
    const fits = buttons.filter((e) => (form === null ? goes(e) : isOfForm(e)));
    // What sends this form is another thing than to sign in. Enter would press it all the same.
    if (fits.length === 0 && form !== null && drawn.some(isOfForm)) return none('new_account');
    const button = fits.find((e) => follows(last, e)) ?? fits[0] ?? null;
    if (button === null && form === null) return none('no_form');
    if (button !== null && !isOwnTarget(button, 'formaction')) return none('no_form');

    // What a person would read around it. Of all headings before the field the last one is about it.
    const heading = all('h1, h2, h3, legend, [role=heading]')
      .filter((e) => isDrawn(e) && follows(e, last))
      .at(-1);
    const near = [heading === undefined ? '' : textOf(heading), button === null ? '' : textOf(button)];
    const ofForm = ['id', 'name', 'class', 'action', 'aria-label'].map((n) =>
      form === null ? '' : apart((own(w.Element.prototype, 'getAttribute', form, n) as string | null) ?? ''),
    );
    const title = own(w.Document.prototype, 'title', doc) as string;
    const path = apart(w.location.pathname);
    const signsIn =
      /sign[ _-]?in|log[ _-]?[io]n|\bsso\b|\b(?:sign|log)s? (?:you )?in\b|session|anmeld|einlogg|connexion|connecte|identifi|inici(?:ar|o de) sesi[oó]n|acced|acceso|\bentrar\b/i;
    const isNew =
      /\b(?:new|create|choose|set|pick|register|registration|join)\b|sign[ -]?up|registrier|erstell|\bneue[sn]?\b|wählen|festleg|cré(?:er|ez)|choisi|nouveau|inscri|\bcrea\b|crear|nuev[oa]|elig[ei]|regístr/i;
    const isList = /newsletter|subscri|abonn|suscr|mailing/i;
    // How a site calls such a page for itself. `new_user` is what many call the form to sign in.
    const namesNew =
      /(?:^|[^a-z])(?:register(?:$|[^a-z]|form)|registration|sign[ _-]?up|(?:create|new)[ _-](?:an?[ _-])?account|enrol|registrier|konto[ _-](?:anlegen|erstellen)|inscription|inscrire|creer[ _-]|registro|registrar|crear[ _-]cuenta)/i;
    const makes =
      /\b(?:register|join)\b|create|sign ?up|registrier|konto (?:anlegen|erstellen)|inscri|cré(?:er|ez)|crear|regístr/i;
    /** What stands where somebody signs in who was here before, and nowhere else. */
    const knowsThem =
      /enter (?:your |the )?password|welcome back|willkommen zurück|bon retour|bienvenid[oa] de nuevo/i;
    const forgot = /forgot|vergessen|oubli|olvid/i;
    if (step !== 'code') {
      if ([...near, ...ofForm].some((s) => isList.test(s))) return none('no_form');
      const words = [...near, ...(password === undefined ? [] : [wordsOf(password)])];
      if (words.some((s) => isNew.test(s) && !signsIn.test(s))) return none('new_account');
      // What the form calls itself is said of this form alone. A heading for both, or a hint for the browser, takes nothing from it.
      if (ofForm.some((s) => namesNew.test(s) && !signsIn.test(s))) return none('new_account');
      const isKnown = password !== undefined && token(password).includes('current-password');
      const saysIt = near.some((s) => signsIn.test(s));
      const isOfThis = (e: El): boolean =>
        form === null || e.form === form || (own(w.Node.prototype, 'contains', form, e) as boolean);
      // A button of this form that makes an account, whatever kind it is of, beside nothing that says "sign in".
      if (!isKnown && !saysIt && drawn.some((e) => isOfThis(e) && makes.test(textOf(e))))
        return none('new_account');
      const names = [...ofForm, title, path];
      if (!isKnown && !saysIt && [title, path].some((s) => namesNew.test(s) && !signsIn.test(s)))
        return none('new_account');
      // The second page of a new account asks for a password alone as well, so that one has to say what it is, too.
      const isSignIn =
        isKnown ||
        saysIt ||
        names.some((s) => signsIn.test(s)) ||
        [...near, title].some((s) => knowsThem.test(s)) ||
        all('a, button').some((e) => forgot.test(textOf(e)) && isDrawn(e));
      if (!isSignIn && ask.isFirst) return none('no_form');
      if (!isSignIn && step === 'password') return none('new_account');
    }
    return { step, fields, form, button, why: null };
  };

  const { type } = ask;
  const setter = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value');
  const put = (e: El, value: string): void => {
    setter?.set?.call(e, value);
    for (const name of ['input', 'change'])
      e.dispatchEvent(new w.Event(name, { bubbles: true, composed: true }));
  };
  const wait = (ms: number): Promise<void> => new Promise((ok) => void w.setTimeout(ok, ms));
  const sent = (): LoginRead => ({ ...said, sent: true });
  const stop = (why: LoginWhy): LoginRead => {
    for (const { el } of w.xinuFilled?.typed ?? []) put(el, '');
    return { ...said, why };
  };
  /** Sends the form. All of it is looked at once more, for the page has heard of what was typed and may have changed. Null: not yet. */
  const send = ({ step, form, count, typed }: Filled): LoginRead | null => {
    let now: Found;
    try {
      now = look();
    } catch {
      return stop('unsafe_page');
    }
    const isSame =
      now.why === null &&
      now.step === step &&
      now.form === form &&
      now.fields.length === count &&
      typed.every(({ el }) => now.fields.some((f) => f.el === el)) &&
      isTheirs() &&
      (ask.path === null || w.location.pathname === ask.path) &&
      typed.every(({ el, value }) => kindOf(el) !== 'password' || el.value === value);
    // A page of scripts takes the last digit and puts something else in the place of its field.
    if (!isSame && step === 'code' && !typed.some(({ el }) => el.isConnected && isDrawn(el))) return sent();
    if (!isSame) return stop('unsafe_page');
    if (now.button === null) {
      own(w.HTMLFormElement.prototype, 'requestSubmit', now.form);
      return sent();
    }
    if (now.button.disabled || now.button.getAttribute('aria-disabled') === 'true') return null;
    now.button.click();
    return sent();
  };
  if (type?.part === 'send') {
    if (w.xinuFilled === undefined) return { ...said, why: 'unsafe_page' };
    return send(w.xinuFilled) ?? { ...said, isTyped: true };
  }

  const found = look();
  Object.assign(said, {
    ...{ step: found.step, names: found.fields.map((f) => nameOf(f.el)), why: found.why },
    fields: found.fields.map((f) => f.is).filter((f, i, of) => of.indexOf(f) === i),
  });
  if (type === null || found.why !== null || found.step === null) return said;
  if (type.step !== found.step || JSON.stringify(type.names) !== JSON.stringify(said.names))
    return { ...said, why: 'unsafe_page' };

  const typed: Filled['typed'] = [];
  const boxes = found.fields.filter((f) => f.is === 'code');
  for (const { is, el } of found.fields) {
    const whole = type.values[is];
    if (whole === undefined) continue;
    typed.push({ el, value: boxes.length > 1 ? (whole[typed.length] ?? '') : whole });
  }
  w.xinuTyped = typed.map((t) => t.el);
  const filled: Filled = { step: found.step, form: found.form, count: found.fields.length, typed };
  w.xinuFilled = filled;
  if (!typed.some(({ el }) => el === found.fields.at(-1)?.el)) return stop('no_form');
  /**
   * Chrome writes what stands in a field, and what a form has sent, into the file of its session, but not what a field for a
   * password holds. So a name and a code go as one, from before there is anything in it: many a page sends its form by
   * itself with the last character.
   */
  const keepOutOfFiles = (e: El): void => {
    if (e.type === 'password') return;
    w.xinuWas ??= new WeakMap();
    w.xinuWas.set(e, e.type);
    Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'type')?.set?.call(e, 'password');
  };
  const form = { isOut: false };
  const submits = (): void => void (form.isOut = true);
  const leaves = (e: Way): void => void (form.isOut ||= !e.destination.sameDocument);
  w.addEventListener('submit', submits, true);
  w.navigation?.addEventListener('navigate', leaves);
  // Whatever breaks before the form is sent is no form that was sent. A part of the page can throw in our own calls.
  try {
    for (const { el, value } of typed) {
      keepOutOfFiles(el);
      el.focus();
      put(el, value);
    }
    // Did the page send its form by itself, nothing is sent a second time.
    await wait(found.step === 'code' ? 300 : 50);
  } catch {
    return form.isOut ? sent() : stop('unsafe_page');
  } finally {
    w.removeEventListener('submit', submits, true);
    w.navigation?.removeEventListener('navigate', leaves);
  }
  if (form.isOut) return sent();
  // Whether a request has left the page is seen from outside of it alone.
  if (type.part === 'type') return { ...said, isTyped: true };
  // Many sites allow the button only a moment after somebody has typed.
  for (let n = 0; n < 20; n++) {
    const done = send(filled);
    if (done !== null) return done;
    await wait(50);
  }
  return stop('no_form');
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
  const setter = Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value');
  const all = [
    ...(w.xinuTyped ?? []),
    ...(Array.prototype.slice.call(find.call(w.document, 'input[type=password]')) as El[]),
  ];
  for (const e of all.filter((x) => x.value !== '')) {
    setter?.set?.call(e, '');
    for (const name of ['input', 'change'])
      e.dispatchEvent(new w.Event(name, { bubbles: true, composed: true }));
  }
  return all.every((e) => e.value === '');
}
