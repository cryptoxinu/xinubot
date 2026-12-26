import { X509Certificate } from 'node:crypto';
import { type Parts, plain, utf8 } from '../patch/zip.ts';
import { ownerOf } from '../pdf/signatures.ts';
import type { Signed } from '../signed.ts';
import { linksFile } from './office.ts';

const OWN = /^_xmlsignatures\//i;
/**
 * The digital signatures of an Office file. What a signed line of Word or Excel shows is a picture inside the signature
 * itself, so the line stands empty as soon as that is gone. The signature of a macro speaks for the macro alone.
 */
export function digitalIn(parts: Parts): { standing: Signed[]; parts: string[] } {
  const there = (name: string): boolean => parts.names.includes(name);
  const origins = parts.links('').filter((l) => l.type === 'origin' && there(l.part));
  const signatures = new Set(
    [
      ...origins.flatMap((o) => parts.links(o.part).filter((l) => l.type === 'signature' && there(l.part))),
    ].map((l) => l.part),
  );
  const own = parts.names.filter((n) => OWN.test(n));
  for (const n of own) if (/\.xml$/i.test(n)) signatures.add(n);
  const led = [...signatures].flatMap((s) => parts.links(s).map((l) => l.part)).filter(there);
  const all = new Set([...own, ...origins.map((o) => o.part), ...signatures]);
  // A certificate may lie beside its signature. Nothing else in the file is one.
  for (const n of led) if (/\.(cer|crt|p7b)$/i.test(n)) all.add(n);
  for (const n of [...all]) if (there(linksFile(n))) all.add(linksFile(n));
  const standing = [...signatures].map((name): Signed => {
    const xml = utf8(parts.text(name));
    const said = valueIn(xml, 'SignatureText');
    const at = valueIn(xml, 'SuggestedSigner2') || valueIn(xml, 'SuggestedSigner');
    return {
      ...{ as: 'digital', part: 'signature', at, text: '', isUnsure: false },
      who: signerIn(xml) ?? (said === '' ? null : said),
      on: /<(?:[\w.-]+:)?(?:Value|SigningTime)>\s*(\d{4}-\d\d-\d\d)T/.exec(xml)?.[1] ?? null,
    };
  });
  const isUnread = standing.length === 0 && all.size > 0;
  const unread: Signed = { as: 'digital', part: 'signature', at: '', text: '', who: null, isUnsure: false };
  return { standing: isUnread ? [unread] : standing, parts: [...all] };
}

const valueIn = (xml: string, tag: string): string =>
  plain(new RegExp(`<(?:[\\w.-]+:)?${tag}>([^<]*)<`).exec(xml)?.[1] ?? '').trim();
/** Whom the certificate names. It is the signer's own word and proves nothing. */
function signerIn(xml: string): string | null {
  const all = [...xml.matchAll(/<(?:[\w.-]+:)?X509Certificate>([^<]+)</g)].flatMap(([, text = '']) => {
    try {
      return [new X509Certificate(Buffer.from(text.replaceAll(/\s/g, ''), 'base64'))];
    } catch {
      return []; // written in another way than is read here, so nobody is named
    }
  });
  return ownerOf(all);
}
