import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { Parts } from '../../../src/documents/patch/zip.ts';
import { type Change, type Done, carryOut } from '../../../src/documents/work.ts';
import { sha256 } from '../../../src/tools/files/hash.ts';
import { TODAY } from './books.ts';
import { tempRoot } from '../../support/temp-store.ts';
import { writeZip } from '../../fixtures/workbooks/zip.ts';

const TYPES = 'application/vnd.openxmlformats-package.digital-signature';
const LINKS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const links = (inner: string): string => `<Relationships xmlns="${LINKS}">${inner}</Relationships>`;
/** A certificate whose key lives as long as the test, as text. */
export function certificate(t: TestContext, name = 'Ana Example'): string {
  const folder = tempRoot(t);
  mkdirSync(folder, { recursive: true });
  const [key, cert] = [join(folder, 'key.pem'), join(folder, 'cert.der')];
  const args = ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '30', '-subj', `/CN=${name}`];
  execFileSync('openssl', [...args, '-keyout', key, '-out', cert, '-outform', 'DER'], { stdio: 'pipe' });
  return execFileSync('openssl', ['x509', '-inform', 'DER', '-in', cert, '-outform', 'DER']).toString(
    'base64',
  );
}

export const partsOf = (bytes: Buffer): Map<string, string> => {
  const parts = new Parts(bytes);
  return new Map(parts.names.map((n) => [n, parts.text(n)]));
};
export const textOf = (parts: ReadonlyMap<string, string>): string =>
  [...parts].map(([n, x]) => `${n}\n${x}`).join('\n');
const packed = (parts: ReadonlyMap<string, string>): Buffer =>
  writeZip([...parts].map(([n, x]) => [n, Buffer.from(x, 'latin1')]));

/** More parts for a file, with their relations from another part and their kinds. */
export function withParts(
  bytes: Buffer,
  from: string,
  more: readonly { id: string; type: string; part: string; content: string }[],
): Buffer {
  const parts = partsOf(bytes);
  const file = from.replace(/([^/]*)$/, '_rels/$1.rels');
  const own = parts.get(file) ?? links('');
  const said = more.map(
    (m) =>
      `<Relationship Id="${m.id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${m.type}" Target="/${m.part}"/>`,
  );
  parts.set(file, own.replace('</Relationships>', `${said.join('')}</Relationships>`));
  for (const m of more) parts.set(m.part, m.content);
  return packed(parts);
}

export function withPart(bytes: Buffer, name: string, content: string): Buffer {
  return packed(partsOf(bytes).set(name, content));
}
export function withoutPart(bytes: Buffer, name: string): Buffer {
  const parts = partsOf(bytes);
  parts.delete(name);
  return packed(parts);
}

/** Signs a file as Word and Excel do it: in parts of its own, beside all that was there. */
export function signedBy(bytes: Buffer, cert: string, o: { on?: string; line?: string } = {}): Buffer {
  const parts = partsOf(bytes);
  const root = parts.get('_rels/.rels') ?? links('');
  const link = (id: string, type: string, target: string): string =>
    `<Relationship Id="${id}" Type="${LINKS}/digital-signature/${type}" Target="${target}"/>`;
  parts.set(
    '_rels/.rels',
    root.replace(
      '</Relationships>',
      `${link('sig', 'origin', '_xmlsignatures/origin.sigs')}</Relationships>`,
    ),
  );
  const known =
    parts.get('[Content_Types].xml') ??
    '<Types xmlns="x"><Default Extension="xml" ContentType="application/xml"/></Types>';
  parts.set(
    '[Content_Types].xml',
    known.replace(
      '</Types>',
      `<Default Extension="sigs" ContentType="${TYPES}-origin"/><Override PartName="/_xmlsignatures/sig1.xml" ContentType="${TYPES}-xmlsignature+xml"/></Types>`,
    ),
  );
  parts.set('_xmlsignatures/origin.sigs', '');
  parts.set('_xmlsignatures/_rels/origin.sigs.rels', links(link('s1', 'signature', 'sig1.xml')));
  const line =
    o.line === undefined
      ? ''
      : `<SetupID>{1}</SetupID><SignatureText>${o.line}</SignatureText><SignatureImage>iVBOR</SignatureImage>`;
  parts.set(
    '_xmlsignatures/sig1.xml',
    `<Signature xmlns="http://www.w3.org/2000/09/xmldsig#"><KeyInfo><X509Data><X509Certificate>${cert}</X509Certificate></X509Data></KeyInfo><Object><SignatureProperties><SignatureProperty><mdssi:SignatureTime xmlns:mdssi="m"><mdssi:Format>YYYY-MM-DDThh:mm:ssTZD</mdssi:Format><mdssi:Value>${o.on ?? '2026-03-04'}T09:10:11Z</mdssi:Value></mdssi:SignatureTime></SignatureProperty></SignatureProperties></Object><Object><SignatureInfoV1>${line}</SignatureInfoV1></Object></Signature>`,
  );
  return packed(parts);
}

/** Has the writer change a file and the checker look at it, as the two processes of the daemon do. */
export async function changed(
  bytes: Buffer,
  change: Change,
  spoil: (made: Buffer) => Buffer = (made) => made,
): Promise<{ made: Buffer; answer: JsonObject }> {
  const given = (b: Buffer): { name: string; tag: string } => ({ name: 'a', tag: sha256(b) });
  const input = Buffer.from(bytes);
  const done: Done = await carryOut(
    { today: TODAY, work: { is: 'write', change }, files: { input: given(input) } },
    () => input,
  );
  const made = spoil(done.made ?? Buffer.alloc(0));
  const checked = await carryOut(
    {
      ...{ today: TODAY, work: { is: 'check', change }, files: { input: given(input), next: given(made) } },
      ...(done.stated === undefined ? {} : { stated: done.stated }),
    },
    (name) => (name === 'next' ? made : input),
  );
  // Nothing has written into the old bytes.
  if (!input.equals(bytes)) throw new Error('the original was changed');
  return { made, answer: { ...done.answer, ...checked.answer } };
}
