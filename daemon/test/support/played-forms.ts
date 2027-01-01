import { sha256Hex } from '@xinu/proto/signing';
import { moneyLines, paymentFacts } from '../../src/browser/classify.ts';
import type {
  ActResult,
  BrowserAct,
  BrowserService,
  FormFacts,
  FormField,
  Sent,
  TabLease,
} from '../../src/browser/types.ts';
import { XinuError, withMore } from '../../src/errors.ts';

export const FORMS = 'https://forms.example.com';
/** What was sent to the form at `/lost` nobody can tell: no answer to it is seen. */
export const LOST = `${FORMS}/lost`;
/** This one sends something along that is too long for a sheet, which therefore only keeps its digest. */
export const KEEPS = `${FORMS}/keeps`;
export const KEPT = `The club knows me as Heron#Lamp, and has done so for ${'very '.repeat(8)}long`;
/** What stands in a field of that page before anybody has touched it. */
export const PRESET = 'Heron#Lamp of the club';
/** This one has the key of its own mailbox in it, as many a form has that a service takes in for a site. */
export const KEYED = `${FORMS}/keyed`;
export const MAILBOX = ['q7Rm2xT9', 'vK4pL8wZ', '3nB6'].join('');
const [NAME, WHY, SEND, CLUB] = ['e1', 'e2', 'e3', 'e4'];
const [ASKS, SAYS, THANKS] = [
  'Applying is free of charge.',
  'Request',
  'Thank you for your application. Reference number: AB-20417',
];

const FREE: FormFacts['payment'] = {
  ...{ fields: 0, frames: 0, amounts: 0, unreadable: 0, chargeWords: [] },
  freeWords: ['free of charge'],
};
const ALONG: Readonly<Record<string, [name: string, text: string][]>> = {
  [KEEPS]: [['known', KEPT]],
  [KEYED]: [['access_key', MAILBOX]],
};

/** One page of a site that a test makes up. What it leaves out is as on every other form here. */
export interface PlayedPage {
  text: string;
  cardFields?: number;
  /**
   * `type`: `file`, `number`, `email` or `password`. What is typed can stand there in another way than it was typed, and of
   * a password only that something does.
   */
  fields?: readonly {
    ref: string;
    label: string;
    type?: string;
    token?: string;
    /** How large a file its page says that it takes. */
    maxSize?: string;
    shows?: (typed: string) => string;
  }[];
  controls?: FormFacts['controls'];
  /** Which document it is, when the site begins another one in its place. */
  visit?: string;
  /** Whom it talks to through a line that stays open. */
  lines?: string[];
  /** The pieces that it is made of. */
  places?: string[] | undefined;
  /** The number of its case. Empty: it names none. */
  case?: string | undefined;
  /** A check for people beside its fields. */
  isSolved?: boolean | undefined;
  /** Nobody can read what it sends. */
  isUntold?: boolean | undefined;
  /** It wanted to send the message to another case. */
  isAstray?: boolean | undefined;
}
export interface PlayedSite {
  pages: readonly PlayedPage[];
  /**
   * Which page the press of this control leads to, and how the site answered it. Without a status nobody saw an answer.
   * `wanted`: whom the page wanted to send it to instead. It was not let, and the site got nothing. `clears`: its fields
   * are empty after it, as that of a chat is.
   */
  press(
    ref: string,
    page: number,
    typed: readonly string[],
  ): { page: number; status?: number; wanted?: readonly string[]; clears?: true };
  /** What the page does by itself between the last look and this act. What it throws has kept the act from the page. */
  moves?(act: BrowserAct): void;
  /** What becomes of each file, by how many there were before it. */
  upload?(n: number): Sent;
}
export const THANKED: PlayedPage = { text: THANKS, fields: [], controls: [] };
/** A button that sends its page to this address of the site. */
export const sends = (
  ref: string,
  name: string,
  to: string,
  adds?: [name: string, value: string],
): FormFacts['controls'][number] => ({
  ...{ ref, name, class: 'write', submits: true, to: `POST ${FORMS}${to}` },
  ...(adds === undefined ? {} : { sends: { name: adds[0], text: adds[1], digest: sha256Hex(adds[1]) } }),
});

interface Page {
  lease: TabLease;
  url: string;
  /** Of a site that a test made up: the page that is open, and the answer to the last press. */
  at: number;
  answer: 'none' | 'unseen' | number | readonly string[];
  look: number;
  typed: Map<string, string>;
  /** Whatever the button did. */
  isSent: boolean;
}
type Played = Pick<
  BrowserService,
  'lease' | 'release' | 'open' | 'form' | 'snapshot' | 'press' | 'capture' | 'pin' | 'unpin' | 'letGo'
>;
export interface PlayedForms {
  /** What the site got, one entry for each time that the form was sent. */
  sent: { url: string; values: string[]; ref: string }[];
  /** Each file that was given to it, by its field. */
  files: { ref: string; sha256: string }[];
  /** The tabs that were let go. */
  unpinned: string[];
  /** The site shows this page now, with this answer to the last press, wherever its address is open. */
  shows(url: string, page: number, status: number): void;
  /** The part of the browser that the forms use, for a machine without Chrome. */
  browser: Played;
}

/** One form of two questions at every address of an invented site, as the browser would tell of it. */
export function playedForms(sites: Readonly<Record<string, PlayedSite>> = {}): PlayedForms {
  const pages = new Map<string, Page>();
  const [sent, files, unpinned]: [PlayedForms['sent'], PlayedForms['files'], string[]] = [[], [], []];
  const at = ({ id }: TabLease): Page => {
    const page = pages.get(id);
    if (page === undefined) throw new XinuError('not_found', 'this tab is closed');
    return page;
  };
  const field = (ref: string, name: string, label: string, value: string): FormField => ({
    ...{ ref, key: `${FORMS}//${name}//0`, frameOrigin: FORMS, label, tag: 'input', inputType: 'text' },
    ...{ required: true, visible: true, value },
  });
  const pressedIn = ({ answer }: Page): Pick<FormFacts, 'pressed' | 'lastRequest' | 'strayed' | 'wanted'> =>
    answer === 'none'
      ? { pressed: 'nothing' }
      : answer === 'unseen'
        ? { pressed: 'unsure' }
        : typeof answer !== 'number'
          ? { pressed: 'held', strayed: URL.parse(answer[0] ?? '')?.host ?? '', wanted: [...answer] }
          : { pressed: 'seen', lastRequest: { status: answer, method: 'POST' } };
  const madeUp = (p: Page, site: PlayedSite): FormFacts => {
    const page: PlayedPage = site.pages[p.at] ?? { text: '' };
    const { text } = page;
    const controls = page.controls ?? [sends(SEND, 'Send application', '/sent')];
    const fields = (
      page.fields ?? [
        { ref: NAME, label: 'Full name' },
        { ref: WHY, label: 'Why do you write?' },
      ]
    ).map(({ ref, label, type = 'text', token, maxSize, shows = (x: string) => x }) => {
      const now = shows(p.typed.get(ref) ?? '');
      const isSecret = type === 'password';
      return {
        ...{ ...field(ref, label, label, isSecret ? '' : now), inputType: type },
        ...(token === undefined ? {} : { token }),
        ...(maxSize === undefined ? {} : { maxSize }),
        ...(isSecret && now !== '' ? { isFilled: true as const } : {}),
      };
    });
    const to = controls.map((c) => URL.parse(c.to?.replace('POST ', '') ?? '')?.origin ?? FORMS);
    return {
      ...{ snapshotId: `snp_${p.lease.id}_${p.look}`, url: p.url, origin: FORMS, fields, controls },
      ...{
        sendsTo: [...new Set([FORMS, ...to])].sort(),
        sendsAt: controls.flatMap((c) => c.to ?? []),
        documents: [FORMS],
        scripts: [],
      },
      ...{ along: [], loose: [], unread: 0, count: fields.length, text, said: [{ origin: FORMS, text }] },
      payment: paymentFacts({ texts: [text], fields: page.cardFields ?? 0, frames: 0, unreadable: 0 }),
      ...{ money: moneyLines([text]), ...pressedIn(p) },
      visit: page.visit ?? p.lease.id,
      places: [
        { n: `@ data-case ${page.case ?? '20417'}`, text: '', holds: true as const },
        ...(page.places ?? ['1.1/0']).map((n) => ({ n, text: '' })),
      ].slice(page.places?.length === 0 ? 1 : 0),
      ...(page.lines === undefined ? {} : { lines: [...page.lines] }),
      ...(page.isSolved === undefined
        ? {}
        : { challenge: { kind: 'embedded' as const, solved: page.isSolved } }),
      ...(page.isUntold === true ? { isUntold: true as const } : {}),
      ...(page.isAstray === true ? { isAstray: true as const } : {}),
    };
  };
  const factsOf = (p: Page): FormFacts => {
    p.look += 1;
    const site = sites[p.url];
    if (site !== undefined) return madeUp(p, site);
    const isLost = p.isSent && p.url === LOST;
    const text = p.isSent ? (isLost ? '' : THANKS) : `${SAYS}\n${ASKS}`;
    const fields = p.isSent
      ? []
      : [
          field(NAME, 'who', 'Full name', p.typed.get(NAME) ?? ''),
          field(WHY, 'why', 'Why do you write?', p.typed.get(WHY) ?? ''),
          ...(p.url === KEEPS ? [field(CLUB, 'club', 'Known as', p.typed.get(CLUB) ?? PRESET)] : []),
        ];
    return {
      ...{ snapshotId: `snp_${p.lease.id}_${p.look}`, url: p.url, origin: FORMS, fields },
      ...{ sendsTo: [FORMS], sendsAt: [`POST ${p.url}/sent`], documents: [FORMS], scripts: [] },
      along: (ALONG[p.url] ?? []).map(([name, text]) => ({ name, text, digest: sha256Hex(text) })),
      ...{ loose: [], unread: 0, count: fields.length, text, said: [{ origin: FORMS, text }] },
      controls: p.isSent ? [] : [{ ...sends(SEND, 'Send application', ''), to: `POST ${p.url}/sent` }],
      payment: FREE,
      money: moneyLines([text]),
      ...(!p.isSent
        ? { pressed: 'nothing' as const }
        : isLost
          ? { pressed: 'unsure' as const }
          : { pressed: 'seen' as const, lastRequest: { status: 200, method: 'POST' } }),
    };
  };
  const does = (
    p: Page,
    act: BrowserAct,
    { names, makesAccount }: { names: readonly string[]; makesAccount: boolean },
  ): { sent?: Sent } => {
    const site = sites[p.url];
    if (act.kind === 'type') {
      const isSecret = site?.pages[p.at]?.fields?.find((f) => f.ref === act.ref)?.type === 'password';
      // As the real one, which types a secret for nobody else.
      if (isSecret && !makesAccount) throw new XinuError('policy_blocked', 'this field is for a secret');
      p.typed.set(act.ref, act.text);
    } else if (act.kind === 'upload') {
      p.typed.set(act.ref, names[0] ?? '');
      files.push({ ref: act.ref, sha256: act.files[0] ?? '' });
      return { sent: site?.upload?.(files.length - 1) ?? { is: 'nothing' } };
    } else if (act.kind === 'click' && (act.ref === SEND || site !== undefined)) {
      const led = site?.press(act.ref, p.at, [...p.typed.values()]);
      if (led?.wanted === undefined) sent.push({ url: p.url, values: [...p.typed.values()], ref: act.ref });
      if (led === undefined) p.isSent = true;
      else {
        if (led.page !== p.at || led.clears === true) p.typed = new Map();
        Object.assign(p, { at: led.page, answer: led.wanted ?? led.status ?? 'unseen' });
      }
    } else throw new Error(`nobody plays ${act.kind}`);
    return {};
  };
  let n = 0;
  return {
    ...{ sent, files, unpinned },
    shows(url, page, status) {
      for (const p of pages.values()) if (p.url === url) Object.assign(p, { at: page, answer: status });
    },
    browser: {
      lease(runId, as, o = {}) {
        n += 1;
        const lease: TabLease = {
          ...{ id: `tab_${n}`, runId, space: o.space ?? 'personal', as, url: '', title: '' },
          ...{ pinned: false, expiresAt: Date.now() + 3_600_000 },
        };
        pages.set(lease.id, {
          ...{ lease, url: '', look: 0, typed: new Map(), isSent: false, at: 0, answer: 'none' },
        });
        return Promise.resolve(lease);
      },
      release: ({ length }: string) => Promise.resolve(void length),
      open(l, url) {
        Object.assign(at(l), { url, typed: new Map(), isSent: false, at: 0, answer: 'none' });
        return Promise.resolve({} as Awaited<ReturnType<Played['open']>>);
      },
      form: (l) => Promise.resolve(factsOf(at(l))),
      snapshot(l) {
        // After a gesture the browser reports any open list. These pages have none.
        const { snapshotId, url } = factsOf(at(l));
        return Promise.resolve({ snapshotId, url, tab: l.id, title: l.title, outline: '', truncated: false });
      },
      async press(l, _snapshotId, act, o) {
        const p = at(l);
        // As the real one: before the act, and when the pointer is there. A no proves that the page was given nothing.
        try {
          for (let i = 0; i < 2; i++) {
            if (i === 1) sites[p.url]?.moves?.(act);
            const controls = sites[p.url]?.pages[p.at]?.controls;
            const kind = act.kind === 'click' ? controls?.find((c) => c.ref === act.ref)?.class : undefined;
            if ((kind === 'order' || kind === 'sign') && o.orders !== true)
              throw new XinuError('policy_blocked', 'the owner has not allowed this press');
            await o.check({ class: kind ?? 'write', form: () => Promise.resolve(factsOf(p)) });
          }
        } catch (e) {
          throw e instanceof XinuError ? withMore(e, { applied: false }) : e;
        }
        const names = o.files?.map((f) => f.name) ?? [];
        return does(p, act, { names, makesAccount: o.makesAccount === true }) as ActResult;
      },
      capture: () => Promise.reject(new XinuError('unsupported', 'nobody takes a picture here')),
      pin: () => undefined,
      unpin: (id) => void unpinned.push(id),
      letGo: () => Promise.resolve(),
    },
  };
}
