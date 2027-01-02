import { execFileSync } from 'node:child_process';
import { X509Certificate, createPrivateKey, createPublicKey, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** The one of macOS: what it packs, the `security` of macOS can read. */
const OPENSSL = '/usr/bin/openssl';
const run = (args: readonly string[], input = ''): Buffer =>
  execFileSync(OPENSSL, args, { input, stdio: ['pipe', 'pipe', 'pipe'] });

/** A key that never leaves this folder but in the packed file for GitHub, and the request that Apple signs. */
export interface Request {
  keyFile: string;
  requestFile: string;
}

/**
 * Makes both, or takes those that an earlier try has left. The request has a folder of its own, for a person drags it out of
 * the window that shows it, and a private key must not lie beside it.
 */
export function requestIn(folder: string, name: string): Request {
  const keyFile = join(folder, `${name}.key`);
  const forApple = join(folder, `for Apple, ${name}`);
  const requestFile = join(forApple, `${name}.certSigningRequest`);
  if (!existsSync(keyFile) || !existsSync(requestFile)) {
    mkdirSync(forApple, { recursive: true, mode: 0o700 });
    const args = ['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-subj', `/CN=Xinu Bot ${name}`];
    run([...args, '-keyout', `${keyFile}.new`, '-out', requestFile]);
    // The key comes last under its name, so that half a pair is never taken for one.
    renameSync(`${keyFile}.new`, keyFile);
  }
  return { keyFile, requestFile };
}

const spki = { type: 'spki', format: 'der' } as const;
export function belongsTo(certificate: X509Certificate, r: Request): boolean {
  const own = createPublicKey(createPrivateKey(readFileSync(r.keyFile))).export(spki);
  return certificate.publicKey.export(spki).equals(own);
}

const DAY = 24 * 60 * 60_000;
/** Apple's certificates of today hold for one year, so a new one has nearly all of it left. */
const LEFT_MS = 300 * DAY;
/** `authority`: the maker has to be this one, where Apple still offers an older one beside it. */
export interface Wanted {
  kind: string;
  authority?: string;
}
/**
 * What is wrong with a certificate that was made from our own request. The person chooses its kind from a long list of
 * Apple's, so it is read from the certificate itself. Undefined: it is the right one.
 */
export function faultOf(c: X509Certificate, wanted: Wanted, now = Date.now()): string | undefined {
  const name = /^CN=(.*)$/m.exec(c.subject)?.[1] ?? '';
  if (!name.startsWith(`${wanted.kind}: `))
    return `is a "${name.replace(/:.*$/, '')}" and no "${wanted.kind}"`;
  if (wanted.authority !== undefined && !c.issuer.split('\n').includes(`OU=${wanted.authority}`))
    return `is from the older authority and not from the "${wanted.authority} Sub-CA"`;
  const until = Date.parse(c.validTo);
  if (!(until - now >= LEFT_MS)) return `ends too soon, on ${c.validTo}`;
  return undefined;
}

export const teamOf = (c: X509Certificate): string => /^OU=([A-Z0-9]{10})$/m.exec(c.subject)?.[1] ?? '';

/** The certificate with its key, as the workflows take it: base64 of a .p12 file, and its password. */
export function packed(folder: string, c: X509Certificate, r: Request): { file: string; password: string } {
  const [pem, out] = [join(folder, 'certificate.pem'), join(folder, 'packed.p12')];
  const password = randomBytes(24).toString('hex');
  try {
    writeFileSync(pem, c.toString(), { mode: 0o600 });
    run(['pkcs12', '-export', '-inkey', r.keyFile, '-in', pem, '-out', out, '-passout', 'stdin'], password);
    // GitHub never shows it again, and the key beside it goes: so it is opened once, as the release will do.
    const inside = run(['pkcs12', '-in', out, '-nodes', '-passin', 'stdin'], password).toString('utf8');
    const again = new X509Certificate(
      /-----BEGIN CERTIFICATE[^]*?END CERTIFICATE-----/.exec(inside)?.[0] ?? '',
    );
    const key = /-----BEGIN [A-Z ]*PRIVATE KEY[^]*?PRIVATE KEY-----/.exec(inside)?.[0] ?? '';
    if (!again.raw.equals(c.raw) || !c.checkPrivateKey(createPrivateKey(key)))
      throw new Error('The packed certificate does not open with its password');
    return { file: readFileSync(out).toString('base64'), password };
  } finally {
    rmSync(pem, { force: true });
    rmSync(out, { force: true });
  }
}
