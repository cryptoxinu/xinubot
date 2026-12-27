import { othersFirst } from '../../clock.ts';
import { XinuError } from '../../errors.ts';
import { LIMITS } from '../../documents/limits.ts';
import { type Attributes, readXml } from '../../documents/xml.ts';

/** One element of an answer, its name without the prefix that the server chose. */
export interface Element {
  name: string;
  attributes: Attributes;
  text: string;
  children: Element[];
}
/** Elements of one answer. A calendar of ten years has fewer. */
const MOST_ELEMENTS = 1_000_000;
/** So much of an answer is read at a stretch, for a calendar can be 30 MB long. */
const AT_A_TIME = 256 * 1024;

/** What nobody here reads is told in one sentence, whichever way it is broken. */
const unreadable = (): XinuError =>
  new XinuError('provider_error', 'the server gave an answer that nobody can read');

async function treeOf(body: Buffer): Promise<Element> {
  const top: Element = { name: '', attributes: {}, text: '', children: [] };
  const path = [top];
  let n = 0;
  const only = async function* (): AsyncGenerator<Buffer> {
    for (let at = 0; at === 0 || at < body.length; at += AT_A_TIME) {
      if (at > 0) await othersFirst();
      yield body.subarray(at, at + AT_A_TIME);
    }
  };
  try {
    await readXml('the answer', only(), {
      open(name, attributes) {
        n += 1;
        if (n > MOST_ELEMENTS) throw unreadable();
        const made: Element = { name, attributes, text: '', children: [] };
        path.at(-1)?.children.push(made);
        path.push(made);
      },
      text(text) {
        const at = path.at(-1);
        if (at === undefined) return;
        at.text += text;
        if (at.text.length > LIMITS.text) throw unreadable();
      },
      close: () => void path.pop(),
    });
  } catch {
    throw unreadable();
  }
  const [root] = top.children;
  if (root === undefined) throw unreadable();
  return root;
}

export const childIn = (e: Element | undefined, name: string): Element | undefined =>
  e?.children.find((x) => x.name === name);
export const childrenIn = (e: Element | undefined, name: string): Element[] =>
  e?.children.filter((x) => x.name === name) ?? [];
export const hrefsIn = (e: Element | undefined): string[] =>
  childrenIn(e, 'href')
    .map((x) => x.text.trim())
    .filter((x) => x !== '');

/** What a server says of one thing. `props`: only those that it has and shows. */
export interface Said {
  href: string;
  /** Of the thing itself, where the server names one: 404 for what is gone. */
  status: number;
  props: ReadonlyMap<string, Element>;
}
const statusIn = (e: Element | undefined): number =>
  Number(/^\s*HTTP\/[\d.]+\s+(\d{3})/i.exec(childIn(e, 'status')?.text ?? '')?.[1] ?? 200);

/** Reads a `multistatus` (RFC 4918, section 13). */
export async function saidIn(body: Buffer): Promise<Said[]> {
  const root = await treeOf(body);
  if (root.name !== 'multistatus') throw unreadable();
  return childrenIn(root, 'response').map((r) => ({
    ...{ href: hrefsIn(r)[0] ?? '', status: statusIn(r) },
    props: propsIn(
      childrenIn(r, 'propstat')
        .filter((p) => statusIn(p) === 200)
        .flatMap((p) => childIn(p, 'prop')?.children ?? []),
    ),
  }));
}
/** Two servers' ways to say one thing can have the same name, and an empty one must not hide what the other one says. */
function propsIn(all: readonly Element[]): ReadonlyMap<string, Element> {
  const props = new Map<string, Element>();
  for (const p of all) {
    const there = props.get(p.name);
    props.set(
      p.name,
      there === undefined
        ? p
        : {
            ...{ name: p.name, attributes: { ...there.attributes, ...p.attributes } },
            ...{ text: there.text.trim() || p.text, children: [...there.children, ...p.children] },
          },
    );
  }
  return props;
}

/** Text as it goes into a question. */
export const xmlText = (s: string): string =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

const NAMES = [
  ...[
    'xmlns:d="DAV:"',
    'xmlns:c="urn:ietf:params:xml:ns:caldav"',
    'xmlns:a="urn:ietf:params:xml:ns:carddav"',
  ],
  ...['xmlns:s="http://calendarserver.org/ns/"', 'xmlns:o="http://owncloud.org/ns"'],
].join(' ');
/** A question. `d` is DAV itself, `c` calendars, `a` address books, `s` and `o` what two servers added to them. */
export const question = (name: string, inner: string): string =>
  `<?xml version="1.0" encoding="utf-8"?>\n<${name} ${NAMES}>${inner}</${name}>`;
/** Asks for these properties. */
export const propfind = (names: readonly string[]): string =>
  question('d:propfind', `<d:prop>${names.map((n) => `<${n}/>`).join('')}</d:prop>`);
