/**
 * What runs in the page of a shop to read what it asks for: every sum that a person sees there, with the words of its row.
 * One function, in a world of its own (`login.ts`), where the page cannot change what the functions of the browser are. It
 * judges nothing: `cart.ts` does, and refuses whatever is not plain.
 */

export interface BillAsk {
  /** The codes of all currencies, so that "SKU 1234" is no sum. */
  codes: string[];
}
export interface RawSum {
  /** The words of the sum alone. */
  text: string;
  /** What stands before it in its row, or in all of the row where it is the only one. */
  label: string;
  row: string;
  /** Sums of one row have one number. */
  rowId: number;
  /** The parts of the page around it, from the inside out. */
  within: number[];
  struck: boolean;
  /** It stands on a button. */
  button: boolean;
  /** Nobody sees it: it is there for a reader aloud, or it is hidden. */
  unseen: boolean;
  /** Why the eye may see another sum than this. Null: nothing says so. */
  odd: string | null;
}
export interface RawBill {
  origin: string;
  path: string;
  title: string;
  sums: RawSum[];
  /** Selected payment controls, compared in memory only. */
  method?: string;
  /** The shop is set to charge something other than the card fields, or does not say which. */
  requiresNewCard?: true;
  /** Where it goes to, as the page says it. */
  delivery: string | null;
  text: string;
  /** More stands there than was read. */
  isCut: boolean;
}

interface Box {
  top: number;
  left: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}
interface Style {
  [name: string]: string;
}
interface El {
  tagName: string;
  innerText?: string;
  textContent: string | null;
  children: ArrayLike<El>;
  childNodes: ArrayLike<{ nodeType: number; nodeValue: string | null }>;
  parentElement: El | null;
  shadowRoot: { children: ArrayLike<El> } | null;
  getRootNode(): { host?: El };
  getBoundingClientRect(): Box;
  checkVisibility(o: object): boolean;
  closest(s: string): El | null;
  contains(e: El): boolean;
  scrollIntoView(o: object): void;
}
interface World {
  document: {
    body: El | null;
    title: string;
    documentElement: { scrollWidth: number };
  };
  Document: { prototype: object };
  location: { origin: string; pathname: string; search: string; hash: string };
  origin: string;
  scrollX: number;
  scrollY: number;
  innerWidth: number;
  innerHeight: number;
  getComputedStyle(e: El, pseudo?: string): Style;
}

export function readBill({ codes }: BillAsk): RawBill {
  const w = globalThis as unknown as World;
  /** Of the document, what the browser made, and not a form or a picture that has the same name. */
  const own = (name: string, ...args: unknown[]): unknown => {
    const d = Object.getOwnPropertyDescriptor(w.Document.prototype, name);
    return d?.get !== undefined
      ? d.get.call(w.document)
      : (d?.value as (...a: unknown[]) => unknown).apply(w.document, args);
  };
  const body = own('body') as El | null;
  const page: RawBill = {
    ...{
      origin: w.origin === w.location.origin ? w.origin : '',
      path: w.location.pathname + w.location.search + w.location.hash,
    },
    ...{ title: String(own('title')).slice(0, 200), sums: [], delivery: null, text: '', isCut: false },
  };
  if (body === null) return page;

  // Only choice controls. Never inspect typed values or the options of a card expiry field.
  const choices = own(
    'querySelectorAll',
    'input[type=radio], [role=radio], [role=tab], [aria-pressed], select, input[type=hidden]',
  ) as ArrayLike<{
    tagName: string;
    name?: string;
    id: string;
    type?: string;
    checked?: boolean;
    selectedIndex?: number;
    labels?: ArrayLike<{ textContent: string | null }>;
    getAttribute(name: string): string | null;
    textContent: string | null;
    options?: ArrayLike<{ text: string; value: string }>;
  }>;
  const chooser =
    /pay(?:ment)?[ _-]?(?:method|option|type|source|card)|billing[ _-]?method|wallet|(?:^|\s)(?:payment|card)(?:\s|$)|(?:stored|saved)[ _-]?card/i;
  const card = /^cc$|\b(?:new|credit|debit)?card\b/i;
  const stored =
    /\b(?:ending|stored|saved|existing|on\s*file|last\s*(?:four|4))(?:card)?\b|[•●·.*]{2,}|\b\d{4}\b|^pm\s/i;
  const other = /\b(?:pay\s*pal|klarna|(?:apple|google|samsung)\s*pay|bank\s*transfer|wallet|gift\s*card)\b/i;
  const controls = Array.from(choices).flatMap((e) => {
    const spoken = e.getAttribute('aria-label')?.trim() ?? '';
    const key = [e.name ?? '', e.id, spoken].join(' ');
    const list = e.tagName === 'SELECT';
    const hidden = e.type === 'hidden';
    const method = /(?:^|\s)method(?:\s|$)/i.test(key);
    if ((list || hidden) && !chooser.test(key) && !method) return [];
    const option = e.options?.[e.selectedIndex ?? -1];
    const value = (option?.value ?? e.getAttribute('value') ?? '').trim();
    const label = list
      ? (option?.text ?? '').trim()
      : [e.textContent, ...Array.from(e.labels ?? []).map((l) => l.textContent)].join(' ').trim();
    const selected =
      list ||
      hidden ||
      e.checked ||
      ['aria-checked', 'aria-selected', 'aria-pressed'].some((a) => e.getAttribute(a) === 'true');
    // Digits alone also name a delivery time or a shipping service. Only identify
    // a group by an explicit payment name or by one of its payment options.
    const parts = [value, label, spoken].map((part) => part.replace(/[_-]+/g, ' '));
    const words = parts.join(' ');
    const payment =
      chooser.test(key) ||
      parts.some((part) => card.test(part)) ||
      /\b(?:visa|mastercard|amex)\b/i.test(words) ||
      other.test(words) ||
      /^pm_/i.test(value) ||
      (method && /\b(?:ending|stored|saved|existing)\b|[•*]{2,}/i.test(words));
    const group = e.type === 'radio' ? e.name : undefined;
    return [{ key, group, payment, selected, value, label, parts }];
  });
  const groups = new Set(controls.flatMap((c) => (c.payment && c.group ? [c.group] : [])));
  const selected = controls.flatMap(({ key, group, payment, selected, value, label, parts }) => {
    if (!selected || (!payment && (!group || !groups.has(group)))) return [];
    // IDs and logo names say nothing either way. A saved card or a different
    // payment choice contradicts even an explicit card-entry value.
    if (
      !parts.some((part) => card.test(part) || /^new$/i.test(part)) ||
      parts.some((part) => stored.test(part) || other.test(part))
    )
      page.requiresNewCard = true;
    return [[key, value, label]];
  });
  if (selected.length > 0) page.method = JSON.stringify(selected);

  const unit = `(?:(?:US|CA|AU|NZ|HK|SG|MX|S|C|A|R)?\\$|[€£¥₹₩₪₫₱฿₺₴₦]|\\b(?:${codes.join('|')})\\b|zł|Kč|\\bkr\\b\\.?|\\bCHF\\b|\\bFr\\.)`;
  const digits = `[-−–]?\\s?\\d(?:[\\d.,'’ \\u00a0\\u2009\\u202f]*\\d)?`;
  const money = new RegExp(
    `[-−–]?\\s?${unit}\\s?${digits}(?:\\s?\\b(?:${codes.join('|')})\\b)?|${digits}\\s?${unit}`,
    'gu',
  );
  const hasMoney = (s: string): boolean => s.search(money) >= 0;
  const flat = (s: string): string => s.replace(/\s+/gu, ' ').trim();
  const textOf = (e: El): string => e.innerText ?? '';
  const up = (e: El): El | null => e.parentElement ?? e.getRootNode().host ?? null;
  const inside = (e: El): El[] => [
    ...Array.from(e.children),
    ...(e.shadowRoot === null || e.shadowRoot === undefined ? [] : Array.from(e.shadowRoot.children)),
  ];
  const isDrawn = (e: El): boolean =>
    e.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true });

  const MOST = 20_000;
  const SKIPPED = new Set([
    'SCRIPT',
    'STYLE',
    'NOSCRIPT',
    'TEMPLATE',
    'OPTION',
    'SELECT',
    'TEXTAREA',
    'IFRAME',
    'SVG',
  ]);
  const leaves: El[] = [];
  let seen = 0;
  /** Whether a sum stands in it. The innermost one that holds it whole is taken. */
  const walk = (e: El): boolean => {
    seen += 1;
    if (seen > MOST) {
      page.isCut = true;
      return false;
    }
    if (SKIPPED.has(e.tagName.toUpperCase()) || !isDrawn(e)) return false;
    // A tree of its own is no part of the text of the element that it hangs on.
    const isHost = e.shadowRoot !== null && e.shadowRoot !== undefined;
    if (!isHost && !hasMoney(flat(textOf(e)))) return false;
    let found = false;
    for (const child of inside(e)) found = walk(child) || found;
    if (found) {
      // A second sum can stand beside the child that holds the first, as words of this element itself.
      const bare = Array.from(e.childNodes)
        .map((n) => (n.nodeType === 3 ? (n.nodeValue ?? '') : '\u0001'))
        .join('');
      if (bare.split('\u0001').some((part) => hasMoney(flat(part)))) leaves.push(e);
      return true;
    }
    if (isHost && !hasMoney(flat(textOf(e)))) return false;
    leaves.push(e);
    return true;
  };
  walk(body);

  const ids = new Map<El, number>();
  const idOf = (e: El): number => {
    const id = ids.get(e) ?? ids.size + 1;
    ids.set(e, id);
    return id;
  };
  const alphaOf = (color: string): number => {
    const parts =
      /rgba?\(([^)]*)\)/
        .exec(color)?.[1]
        ?.split(/[\s,/]+/)
        .filter((x) => x !== '') ?? [];
    return parts.length > 3 ? Number(parts[3]) : 1;
  };
  const isClear = (color: string): boolean => color === 'transparent' || alphaOf(color) < 0.4;
  const behind = (e: El): string | null => {
    for (let x: El | null = e; x !== null; x = up(x)) {
      const s = w.getComputedStyle(x);
      if ((s['backgroundImage'] ?? 'none') !== 'none') return null;
      if (!isClear(s['backgroundColor'] ?? 'transparent')) return s['backgroundColor'] ?? null;
    }
    return 'rgb(255, 255, 255)';
  };
  const UNSEEN = new Set(['faint', 'tiny', 'outside']);
  /** Whether what is read there could be another thing than what is seen there. */
  const oddOf = (e: El, text: string): string | null => {
    if (/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(textOf(e))) return 'direction';
    let through = 1;
    for (let x: El | null = e; x !== null; x = up(x)) {
      const s = w.getComputedStyle(x);
      through *= Number(s['opacity'] ?? 1);
      if ((s['unicodeBidi'] ?? '').includes('override') || s['direction'] === 'rtl') return 'direction';
      if ((s['transform'] ?? 'none') !== 'none' && /^matrix\(-|^matrix3d/.test(s['transform'] ?? ''))
        return 'turned';
    }
    const s = w.getComputedStyle(e);
    if (through < 0.4 || isClear(s['color'] ?? '')) return 'faint';
    if (isClear(s['webkitTextFillColor'] ?? 'rgb(0, 0, 0)')) return 'faint';
    const back = behind(e);
    if (back !== null && back === s['color']) return 'faint';
    if (parseFloat(s['fontSize'] ?? '16') < 8) return 'tiny';
    const box = e.getBoundingClientRect();
    const right = w.document.documentElement.scrollWidth;
    if (box.width < 4 || box.height < 6) return 'tiny';
    if (box.right + w.scrollX <= 0 || box.left + w.scrollX >= right || box.bottom + w.scrollY <= 0)
      return 'outside';
    // Digits in two parts: the cents can be small and high, and then nothing stands between them and the rest.
    const parts: string[] = [];
    const collect = (x: El): void => {
      for (const n of Array.from(x.childNodes) as (El & { nodeType: number; nodeValue: string | null })[]) {
        if (n.nodeType === 3) parts.push(n.nodeValue ?? '');
        else if (n.nodeType === 1) collect(n);
      }
    };
    collect(e);
    const plain = text.replace(/[^\d]/g, '');
    const said = flat(textOf(e));
    const after = said.slice(said.indexOf(text) + text.length);
    if (/^\s*[.,]?\s*\d/.test(after)) return 'in parts';
    if (plain !== '' && !parts.some((p) => p.replace(/[^\d]/g, '').includes(plain))) return 'in parts';
    // What a style writes before or behind it is in no text.
    const near = [e, ...inside(e), ...(up(e) === null ? [] : [up(e) as El])];
    for (const x of near)
      for (const pseudo of ['::before', '::after']) {
        const content = w.getComputedStyle(x, pseudo)['content'] ?? 'none';
        if (/\d|[$€£¥₹]/u.test(content.replace(/\\[0-9a-f]+/gi, '')) || content.includes('attr('))
          return 'by style';
        if (content.includes('counter')) return 'by style';
      }
    return null;
  };
  const isStruck = (e: El): boolean => {
    for (let x: El | null = e; x !== null; x = up(x)) {
      if (['DEL', 'S', 'STRIKE'].includes(x.tagName)) return true;
      if ((w.getComputedStyle(x)['textDecorationLine'] ?? '').includes('line-through')) return true;
    }
    return false;
  };
  /** Whether something else lies on it, where a person looks. */
  const isCovered = (e: El): boolean => {
    e.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    const { left, top, width, height } = e.getBoundingClientRect();
    const at = own('elementFromPoint', left + width / 2, top + height / 2) as El | null;
    if (at === null || e.contains(at)) return false;
    for (let x: El | null = e; x !== null; x = up(x)) if (x === at) return false;
    return true;
  };
  const letters = (s: string): string => s.replace(money, ' ').replace(/[^\p{L}]+/gu, '');

  const MOST_SUMS = 400;
  for (const e of leaves.slice(0, MOST_SUMS)) {
    // The row: as far out as it takes until words stand beside the sum.
    let row = e;
    while (letters(textOf(row)).length < 2) {
      const next = up(row);
      if (next === null || next === body || flat(textOf(next)).length > 600) break;
      row = next;
    }
    const whole = flat(textOf(row));
    const all = [...whole.matchAll(money)];
    const mine = [...flat(textOf(e)).matchAll(money)].map((m) => m[0]);
    const within: number[] = [];
    for (let x: El | null = up(e); x !== null; x = up(x)) within.push(idOf(x));
    const struck = isStruck(e);
    const button = e.closest('button, [role=button]') !== null;
    const before = leaves.filter((x) => x !== e && row.contains(x) && leaves.indexOf(x) < leaves.indexOf(e));
    // How many sums of this row stand before this element, by the elements that hold them.
    let at = before.flatMap((x) => [...flat(textOf(x)).matchAll(money)]).length;
    for (const text of mine) {
      const here = all[at];
      const from = at === 0 ? 0 : (all[at - 1]?.index ?? 0) + (all[at - 1]?.[0].length ?? 0);
      const to = here?.index ?? whole.length;
      const label = all.length === 1 ? whole.replace(text, ' ') : whole.slice(from, to);
      let odd = here?.[0].trim() === text.trim() ? oddOf(e, text) : 'in parts';
      const unseen = odd !== null && UNSEEN.has(odd);
      if (odd === null && !struck && /total|due|pay/i.test(label) && isCovered(e)) odd = 'covered';
      page.sums.push({
        ...{
          text: text.trim(),
          label: flat(label).slice(0, 300),
          row: whole.slice(0, 600),
          rowId: idOf(row),
        },
        ...{ within, struck, button, unseen, odd },
      });
      at += 1;
    }
  }
  if (leaves.length > MOST_SUMS) page.isCut = true;

  const text = textOf(body);
  const LONGEST = 40_000;
  if (text.length > LONGEST) page.isCut = true;
  page.text = text.slice(0, LONGEST);
  // "Ship to", and what stands in the same part of the page.
  const lines = page.text.split('\n').map(flat);
  const head =
    /^(?:ship(?:ping|s)? (?:to|address)|deliver(?:y|s|ed)? (?:to|address)|pick ?up (?:at|from|location)|collect(?:ion)? (?:at|from|point))\b:?/i;
  const i = lines.findIndex((l) => head.test(l));
  if (i >= 0) {
    const rest = lines
      .slice(i + 1, i + 8)
      .filter((l) => l !== '' && !hasMoney(l) && !/^(?:change|edit)$/i.test(l));
    const first = lines[i] ?? '';
    const isAlone = first.replace(head, '').trim() === '';
    page.delivery =
      flat((isAlone ? rest.slice(0, 4) : [first.replace(head, '')]).join(', ')).slice(0, 300) || null;
  }
  return page;
}
