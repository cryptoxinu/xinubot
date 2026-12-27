import { sha256Hex } from '@xinu/proto/signing';
import { moneyLines } from '../../src/browser/classify.ts';
import type {
  ActResult,
  BrowserAct,
  BrowserService,
  FormFacts,
  FormField,
  TabLease,
} from '../../src/browser/types.ts';
import { XinuError } from '../../src/errors.ts';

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

const ALONG: Readonly<Record<string, [name: string, text: string][]>> = {
  [KEEPS]: [['known', KEPT]],
  [KEYED]: [['access_key', MAILBOX]],
};

interface Page {
  lease: TabLease;
  url: string;
  look: number;
  typed: Map<string, string>;
  /** Whatever the button did. */
  isSent: boolean;
}
type Played = Pick<
  BrowserService,
  'lease' | 'release' | 'open' | 'form' | 'press' | 'capture' | 'pin' | 'unpin' | 'letGo'
>;
export interface PlayedForms {
  /** What the site got, one entry for each time that the form was sent. */
  sent: { url: string; values: string[] }[];
  /** The part of the browser that the forms use, for a machine without Chrome. */
  browser: Played;
}

/** One form of two questions at every address of an invented site, as the browser would tell of it. */
export function playedForms(): PlayedForms {
  const pages = new Map<string, Page>();
  const sent: PlayedForms['sent'] = [];
  const at = ({ id }: TabLease): Page => {
    const page = pages.get(id);
    if (page === undefined) throw new XinuError('not_found', 'this tab is closed');
    return page;
  };
  const field = (ref: string, name: string, label: string, value: string): FormField => ({
    ...{ ref, key: `${FORMS}//${name}//0`, frameOrigin: FORMS, label, tag: 'input', inputType: 'text' },
    ...{ required: true, visible: true, value },
  });
  const factsOf = (p: Page): FormFacts => {
    p.look += 1;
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
      controls: p.isSent ? [] : [{ ref: SEND, name: 'Send application', class: 'write', submits: true }],
      payment: {
        ...{ fields: 0, frames: 0, amounts: 0, unreadable: 0, chargeWords: [] },
        freeWords: ['free of charge'],
      },
      money: moneyLines([text]),
      ...(!p.isSent
        ? { pressed: 'nothing' as const }
        : isLost
          ? { pressed: 'unsure' as const }
          : { pressed: 'seen' as const, lastRequest: { status: 200, method: 'POST' } }),
    };
  };
  const does = (p: Page, act: BrowserAct): void => {
    if (act.kind === 'type') p.typed.set(act.ref, act.text);
    else if (act.kind === 'click' && act.ref === SEND) {
      p.isSent = true;
      sent.push({ url: p.url, values: [...p.typed.values()] });
    } else throw new Error(`nobody plays ${act.kind}`);
  };
  let n = 0;
  return {
    sent,
    browser: {
      lease(runId, as, o = {}) {
        n += 1;
        const lease: TabLease = {
          ...{ id: `tab_${n}`, runId, space: o.space ?? 'personal', as, url: '', title: '' },
          ...{ pinned: false, expiresAt: Date.now() + 3_600_000 },
        };
        pages.set(lease.id, { lease, url: '', look: 0, typed: new Map(), isSent: false });
        return Promise.resolve(lease);
      },
      release: ({ length }: string) => Promise.resolve(void length),
      open(l, url) {
        Object.assign(at(l), { url, typed: new Map(), isSent: false });
        return Promise.resolve({} as Awaited<ReturnType<Played['open']>>);
      },
      form: (l) => Promise.resolve(factsOf(at(l))),
      async press(l, _snapshotId, act, o) {
        const p = at(l);
        // As the real one: before the act, and when the pointer is there.
        for (let i = 0; i < 2; i++)
          await o.check({ class: 'write', form: () => Promise.resolve(factsOf(p)) });
        does(p, act);
        return {} as ActResult;
      },
      capture: () => Promise.reject(new XinuError('unsupported', 'nobody takes a picture here')),
      pin: () => undefined,
      unpin: () => undefined,
      letGo: () => Promise.resolve(),
    },
  };
}
